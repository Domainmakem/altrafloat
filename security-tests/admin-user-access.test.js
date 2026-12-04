'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { before, beforeEach, after, test } = require('node:test');
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const {
  doc,
  collection,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat-admin-users';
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
  if (testEnv) await testEnv.cleanup();
});

function userDb(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

function adminDb(uid = 'admin-user') {
  return testEnv.authenticatedContext(uid, { admin: true }).firestore();
}

async function seedUsers() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await setDoc(doc(db, 'users', 'agent-one'), {
      username: 'Agent One',
      role: 'Agent',
    });

    await setDoc(doc(db, 'users', 'officer-one'), {
      username: 'Officer One',
      role: 'Liquidity Officer',
    });
  });
}

test('Admin can read an individual user profile', async () => {
  await seedUsers();

  const db = adminDb();

  await assertSucceeds(
    getDoc(doc(db, 'users', 'agent-one')),
  );
});

test('Admin can list user profiles', async () => {
  await seedUsers();

  const db = adminDb();

  const snapshot = await assertSucceeds(
    getDocs(collection(db, 'users')),
  );

  if (snapshot.size !== 2) {
    throw new Error(`Expected 2 user profiles, received ${snapshot.size}`);
  }
});

test('Ordinary user cannot read another user profile', async () => {
  await seedUsers();

  const db = userDb('ordinary-user');

  await assertFails(
    getDoc(doc(db, 'users', 'agent-one')),
  );
});

test('Ordinary user cannot list user profiles', async () => {
  await seedUsers();

  const db = userDb('ordinary-user');

  await assertFails(
    getDocs(collection(db, 'users')),
  );
});

test('User can still read their own profile', async () => {
  await seedUsers();

  const db = userDb('agent-one');

  await assertSucceeds(
    getDoc(doc(db, 'users', 'agent-one')),
  );
});

test('Admin cannot create user profiles', async () => {
  const db = adminDb();

  await assertFails(
    setDoc(doc(db, 'users', 'new-user'), {
      username: 'New User',
      role: 'Agent',
    }),
  );
});

test('Admin cannot update another user profile', async () => {
  await seedUsers();

  const db = adminDb();

  await assertFails(
    updateDoc(doc(db, 'users', 'agent-one'), {
      username: 'Changed Name',
    }),
  );
});

test('Admin cannot delete another user profile', async () => {
  await seedUsers();

  const db = adminDb();

  await assertFails(
    deleteDoc(doc(db, 'users', 'agent-one')),
  );
});
