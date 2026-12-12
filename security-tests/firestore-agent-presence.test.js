'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  before,
  beforeEach,
  after,
  test,
} = require('node:test');
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const {
  doc,
  setDoc,
  getDocs,
  collection,
  serverTimestamp,
  deleteDoc,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat';
const AGENT_UID = 'presence-agent-001';
const OTHER_AGENT_UID = 'presence-agent-002';
const LO_UID = 'presence-lo-001';

let testEnv;

before(async () => {
  const rules = fs.readFileSync(
    path.join(__dirname, '..', 'firestore.rules'),
    'utf8',
  );

  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await setDoc(doc(db, 'users', AGENT_UID), {
      uid: AGENT_UID,
      role: 'Agent',
      id: 'A12345678',
      authorized: true,
    });

    await setDoc(doc(db, 'registrationIds', 'A12345678'), {
      uid: AGENT_UID,
      role: 'Agent',
    });

    await setDoc(doc(db, 'users', OTHER_AGENT_UID), {
      uid: OTHER_AGENT_UID,
      role: 'Agent',
      id: 'B12345678',
      authorized: true,
    });

    await setDoc(doc(db, 'registrationIds', 'B12345678'), {
      uid: OTHER_AGENT_UID,
      role: 'Agent',
    });

    await setDoc(doc(db, 'users', LO_UID), {
      uid: LO_UID,
      role: 'Liquidity Officer',
      id: 'S0123456',
      authorized: true,
    });

    await setDoc(doc(db, 'registrationIds', 'S0123456'), {
      uid: LO_UID,
      role: 'Liquidity Officer',
    });
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

function agentDb() {
  return testEnv.authenticatedContext(AGENT_UID).firestore();
}

function presenceData(uid = AGENT_UID) {
  return {
    uid,
    role: 'Agent',
    online: true,
    lastSeen: serverTimestamp(),
  };
}

test('An approved Agent can create their own presence', async () => {
  await assertSucceeds(
    setDoc(
      doc(agentDb(), 'agentPresence', AGENT_UID),
      presenceData(),
    ),
  );
});

test('An approved Agent can update their own presence', async () => {
  const db = agentDb();

  await assertSucceeds(
    setDoc(
      doc(db, 'agentPresence', AGENT_UID),
      presenceData(),
    ),
  );

  await assertSucceeds(
    setDoc(
      doc(db, 'agentPresence', AGENT_UID),
      { ...presenceData(), online: false },
      { merge: true },
    ),
  );
});

test('A pending Agent cannot create presence', async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(context.firestore(), 'users', AGENT_UID),
      {
        uid: AGENT_UID,
        role: 'Agent',
        id: 'A12345678',
        authorized: false,
      },
    );
  });

  await assertFails(
    setDoc(
      doc(agentDb(), 'agentPresence', AGENT_UID),
      presenceData(),
    ),
  );
});

test('A Liquidity Officer cannot create Agent presence', async () => {
  const db = testEnv.authenticatedContext(LO_UID).firestore();

  await assertFails(
    setDoc(
      doc(db, 'agentPresence', LO_UID),
      presenceData(LO_UID),
    ),
  );
});

test('An Agent cannot write another Agent presence document', async () => {
  await assertFails(
    setDoc(
      doc(agentDb(), 'agentPresence', OTHER_AGENT_UID),
      presenceData(OTHER_AGENT_UID),
    ),
  );
});

test('An Agent cannot add extra fields to presence', async () => {
  await assertFails(
    setDoc(
      doc(agentDb(), 'agentPresence', AGENT_UID),
      {
        ...presenceData(),
        admin: true,
      },
    ),
  );
});

test('An Agent cannot delete their presence document', async () => {
  const db = agentDb();

  await assertSucceeds(
    setDoc(
      doc(db, 'agentPresence', AGENT_UID),
      presenceData(),
    ),
  );

  await assertFails(
    deleteDoc(doc(db, 'agentPresence', AGENT_UID)),
  );
});

test('An Admin can list Agent presence documents', async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(context.firestore(), 'agentPresence', AGENT_UID),
      {
        uid: AGENT_UID,
        role: 'Agent',
        online: true,
        lastSeen: new Date(),
      },
    );
  });

  const adminDb = testEnv.authenticatedContext(
    'presence-admin-001',
    { admin: true },
  ).firestore();

  await assertSucceeds(
    getDocs(collection(adminDb, 'agentPresence')),
  );
});
