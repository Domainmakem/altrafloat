'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  before,
  beforeEach,
  after,
  test,
} = require('node:test');
const assert = require('node:assert/strict');

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');

const {
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  serverTimestamp,
  Timestamp,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat';

const AGENT_UID = 'agent-availability-test';
const LO_UID = 'lo-availability-test';
const OTHER_LO_UID = 'other-lo-availability-test';
const UNAPPROVED_LO_UID = 'unapproved-lo-availability-test';
const NEW_LO_UID = 'new-lo-availability-test';

let testEnv;

function availabilityData(uid, options = {}) {
  return {
    uid,
    role: 'Liquidity Officer',
    name: options.name || 'Test Officer',
    id: options.id || 'S0123456',
    idValid: options.idValid ?? true,
    available: options.available ?? false,
    authorized: options.authorized ?? true,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };
}

function authenticatedDb(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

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
      username: 'Test Agent',
      role: 'Agent',
      id: 'A12345678',
      authorized: false,
    });

    await setDoc(doc(db, 'registrationIds', 'A12345678'), {
      uid: AGENT_UID,
      role: 'Agent',
    });

    const officers = [
      {
        uid: LO_UID,
        id: 'S0123456',
        name: 'Test Officer',
        authorized: true,
      },
      {
        uid: OTHER_LO_UID,
        id: 'S0123457',
        name: 'Other Officer',
        authorized: true,
      },
      {
        uid: UNAPPROVED_LO_UID,
        id: 'S0123458',
        name: 'Unapproved Officer',
        authorized: false,
      },
      {
        uid: NEW_LO_UID,
        id: 'S0123459',
        name: 'New Officer',
        authorized: true,
      },
    ];

    for (const officer of officers) {
      await setDoc(doc(db, 'users', officer.uid), {
        uid: officer.uid,
        username: officer.name,
        role: 'Liquidity Officer',
        id: officer.id,
        authorized: officer.authorized,
      });

      await setDoc(doc(db, 'registrationIds', officer.id), {
        uid: officer.uid,
        role: 'Liquidity Officer',
      });
    }

    await setDoc(
      doc(db, 'loAvailability', LO_UID),
      availabilityData(LO_UID, { available: true }),
    );

    await setDoc(
      doc(db, 'loAvailability', OTHER_LO_UID),
      availabilityData(OTHER_LO_UID, {
        id: 'S0123457',
        name: 'Other Officer',
        available: false,
      }),
    );

    await setDoc(
      doc(db, 'loAvailability', UNAPPROVED_LO_UID),
      availabilityData(UNAPPROVED_LO_UID, {
        id: 'S0123458',
        name: 'Unapproved Officer',
        authorized: false,
        available: true,
      }),
    );
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

test('Approved LO can read their own availability record', async () => {
  await assertSucceeds(
    getDoc(doc(authenticatedDb(LO_UID), 'loAvailability', LO_UID)),
  );
});

test('Approved LO can read their own record while unavailable', async () => {
  await assertSucceeds(
    getDoc(doc(authenticatedDb(OTHER_LO_UID), 'loAvailability', OTHER_LO_UID)),
  );
});

test('Unapproved LO cannot read their own availability record', async () => {
  await assertFails(
    getDoc(
      doc(
        authenticatedDb(UNAPPROVED_LO_UID),
        'loAvailability',
        UNAPPROVED_LO_UID,
      ),
    ),
  );
});

test('Agent can read an available authorized LO projection', async () => {
  await assertSucceeds(
    getDoc(doc(authenticatedDb(AGENT_UID), 'loAvailability', LO_UID)),
  );
});

test('Agent cannot read an unavailable LO projection', async () => {
  await assertFails(
    getDoc(
      doc(authenticatedDb(AGENT_UID), 'loAvailability', OTHER_LO_UID),
    ),
  );
});

test('Agent cannot read an unapproved LO projection', async () => {
  await assertFails(
    getDoc(
      doc(
        authenticatedDb(AGENT_UID),
        'loAvailability',
        UNAPPROVED_LO_UID,
      ),
    ),
  );
});

test('Agent can query available records with all required projection filters', async () => {
  const db = authenticatedDb(AGENT_UID);

  const availableQuery = query(
    collection(db, 'loAvailability'),
    where('available', '==', true),
    where('role', '==', 'Liquidity Officer'),
    where('authorized', '==', true),
    where('idValid', '==', true),
  );

  const snapshot = await assertSucceeds(getDocs(availableQuery));

  assert.equal(snapshot.size, 1);
  assert.equal(snapshot.docs[0].id, LO_UID);
});

test('Agent cannot run a broad availability query without all rule filters', async () => {
  const db = authenticatedDb(AGENT_UID);

  await assertFails(
    getDocs(
      query(
        collection(db, 'loAvailability'),
        where('available', '==', true),
      ),
    ),
  );
});

test('One LO cannot read another LO availability record', async () => {
  await assertFails(
    getDoc(
      doc(authenticatedDb(OTHER_LO_UID), 'loAvailability', LO_UID),
    ),
  );
});

test('Approved LO can update their own availability', async () => {
  await assertSucceeds(
    updateDoc(
      doc(authenticatedDb(LO_UID), 'loAvailability', LO_UID),
      {
        available: false,
        updatedAt: serverTimestamp(),
      },
    ),
  );
});

test('LO cannot change protected authorization fields in availability', async () => {
  await assertFails(
    updateDoc(
      doc(authenticatedDb(LO_UID), 'loAvailability', LO_UID),
      {
        authorized: false,
        updatedAt: serverTimestamp(),
      },
    ),
  );
});

test('Agent cannot update an LO availability record', async () => {
  await assertFails(
    updateDoc(
      doc(authenticatedDb(AGENT_UID), 'loAvailability', LO_UID),
      {
        available: false,
        updatedAt: serverTimestamp(),
      },
    ),
  );
});

test('Agent cannot create an LO availability record', async () => {
  await assertFails(
    setDoc(
      doc(authenticatedDb(AGENT_UID), 'loAvailability', AGENT_UID),
      availabilityData(AGENT_UID),
    ),
  );
});

test('Approved LO can create their initial unavailable record', async () => {
  await assertSucceeds(
    setDoc(
      doc(authenticatedDb(NEW_LO_UID), 'loAvailability', NEW_LO_UID),
      availabilityData(NEW_LO_UID, {
        id: 'S0123459',
        name: 'New Officer',
        available: false,
      }),
    ),
  );
});

test('Unapproved LO cannot create an availability record', async () => {
  await assertFails(
    setDoc(
      doc(
        authenticatedDb(UNAPPROVED_LO_UID),
        'loAvailability',
        UNAPPROVED_LO_UID,
      ),
      availabilityData(UNAPPROVED_LO_UID, {
        id: 'S0123458',
        name: 'Unapproved Officer',
      }),
    ),
  );
});
