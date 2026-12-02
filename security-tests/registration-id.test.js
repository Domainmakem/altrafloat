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
  updateDoc,
  deleteDoc,
  writeBatch,
  serverTimestamp,
} = require('firebase/firestore');

// A separate demo project prevents interference with the chat tests.
const PROJECT_ID = 'demo-altrafloat-registration';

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
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

function authenticatedDb(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

function profileData(uid, role, id) {
  return {
    uid,
    username: 'Test User',
    email: `${uid}@example.com`,
    role,
    id,
    category: role === 'Agent' ? 'Test' : 'Liquidity Officer',
    authorized: false,
  };
}

async function registerId(uid, role, id) {
  const db = authenticatedDb(uid);
  const batch = writeBatch(db);

  batch.set(doc(db, 'users', uid), profileData(uid, role, id));

  batch.set(doc(db, 'registrationIds', id), {
    uid,
    role,
    createdAt: serverTimestamp(),
  });

  await batch.commit();
}

async function seedExistingAgent(uid, id) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await setDoc(doc(db, 'users', uid), profileData(uid, 'Agent', id));
    await setDoc(doc(db, 'registrationIds', id), {
      uid,
      role: 'Agent',
    });
  });
}

test('Every letter A-Z can be chosen for an Agent ID', async () => {
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    await assertSucceeds(
      registerId(`agent-${letter}`, 'Agent', `${letter}1234`),
    );
  }
});

test('Agent IDs accept the minimum and maximum digit lengths', async () => {
  await assertSucceeds(registerId('agent-min', 'Agent', 'M1'));
  await assertSucceeds(
    registerId('agent-max', 'Agent', 'Z12345678'),
  );
});

test('Invalid Agent ID formats are rejected', async () => {
  const invalidIds = [
    '123456',
    'AA1234',
    'A123456789',
    'A123B',
    'A',
    ' A123',
    'a123',
  ];

  for (let i = 0; i < invalidIds.length; i++) {
    await assertFails(
      registerId(`invalid-agent-${i}`, 'Agent', invalidIds[i]),
    );
  }
});

test('An Agent cannot claim an ID already owned by another Agent', async () => {
  await seedExistingAgent('original-agent', 'J123456');

  await assertFails(
    registerId('second-agent', 'Agent', 'J123456'),
  );
});

test('An existing Agent registration claim cannot be updated', async () => {
  await seedExistingAgent('original-agent', 'R123456');

  const db = authenticatedDb('original-agent');

  await assertFails(
    updateDoc(doc(db, 'registrationIds', 'R123456'), {
      uid: 'another-agent',
    }),
  );
});

test('An existing Agent registration claim cannot be deleted', async () => {
  await seedExistingAgent('original-agent', 'T123456');

  const db = authenticatedDb('original-agent');

  await assertFails(
    deleteDoc(doc(db, 'registrationIds', 'T123456')),
  );
});

test('An Agent cannot change their registered ID through a profile update', async () => {
  await seedExistingAgent('original-agent', 'G123456');

  const db = authenticatedDb('original-agent');

  await assertFails(
    updateDoc(doc(db, 'users', 'original-agent'), {
      id: 'H654321',
    }),
  );
});

test('Liquidity Officer S0 and C0 formats remain valid', async () => {
  await assertSucceeds(
    registerId('officer-s', 'Liquidity Officer', 'S0123456'),
  );

  await assertSucceeds(
    registerId('officer-c', 'Liquidity Officer', 'C01234567'),
  );
});

test('Invalid Liquidity Officer ID formats remain rejected', async () => {
  await assertFails(
    registerId('officer-short', 'Liquidity Officer', 'S012345'),
  );

  await assertFails(
    registerId('officer-agent-format', 'Liquidity Officer', 'A123456'),
  );

  await assertFails(
    registerId('officer-wrong-prefix', 'Liquidity Officer', 'LO123456'),
  );
});
