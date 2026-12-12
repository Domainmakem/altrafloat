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
  serverTimestamp,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat-admin-controls';
let testEnv;

const featureDefaults = {
  agentHome: true,
  agentRequests: true,
  agentChat: true,
  agentMore: true,
  loHome: true,
  loRequests: true,
  loHistory: true,
  loChat: true,
  loMore: true,
};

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

function adminDb() {
  return testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
}

function ordinaryDb() {
  return testEnv.authenticatedContext('ordinary-user').firestore();
}

async function seedUser(uid, role, authorized) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'users', uid), {
      uid,
      username: uid,
      email: uid + '@example.test',
      role,
      id: role === 'Agent' ? 'A12345678' : 'S01234567',
      category: 'Test',
      authorized,
    });
  });
}

async function seedDashboard() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(context.firestore(), 'platformConfig', 'dashboardControls'),
      {
        noticeEnabled: true,
        noticeText: 'Test notice',
        features: { ...featureDefaults },
        updatedAt: new Date(),
      },
    );
  });
}

test('Admin can read dashboard controls', async () => {
  await seedDashboard();
  await assertSucceeds(
    getDoc(doc(adminDb(), 'platformConfig', 'dashboardControls')),
  );
});

test('Non-admin cannot read dashboard controls', async () => {
  await seedDashboard();
  await assertFails(
    getDoc(doc(ordinaryDb(), 'platformConfig', 'dashboardControls')),
  );
});

test('Admin cannot list platform configuration documents', async () => {
  await seedDashboard();
  await assertFails(getDocs(collection(adminDb(), 'platformConfig')));
});

test('Admin can create dashboard controls with valid settings', async () => {
  await assertSucceeds(
    setDoc(doc(adminDb(), 'platformConfig', 'dashboardControls'), {
      noticeEnabled: true,
      noticeText: 'Service notice',
      features: { ...featureDefaults },
      updatedAt: serverTimestamp(),
    }),
  );
});

test('Admin can update dashboard controls', async () => {
  await seedDashboard();
  await assertSucceeds(
    setDoc(
      doc(adminDb(), 'platformConfig', 'dashboardControls'),
      {
        noticeEnabled: false,
        noticeText: 'Updated notice',
        features: { ...featureDefaults, agentChat: false },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    ),
  );
});

test('Non-admin cannot write dashboard controls', async () => {
  await assertFails(
    setDoc(doc(ordinaryDb(), 'platformConfig', 'dashboardControls'), {
      noticeEnabled: true,
      noticeText: '',
      features: { ...featureDefaults },
      updatedAt: serverTimestamp(),
    }),
  );
});

test('Admin cannot save dashboard controls with invalid feature fields', async () => {
  await assertFails(
    setDoc(doc(adminDb(), 'platformConfig', 'dashboardControls'), {
      noticeEnabled: true,
      noticeText: 'Notice',
      features: { ...featureDefaults, unexpectedFeature: true },
      updatedAt: serverTimestamp(),
    }),
  );
});

test('Admin can approve a pending Agent account', async () => {
  await seedUser('agent-one', 'Agent', false);
  await assertSucceeds(
    updateDoc(doc(adminDb(), 'users', 'agent-one'), { authorized: true }),
  );
  const saved = await getDoc(doc(adminDb(), 'users', 'agent-one'));
  if (saved.data().authorized !== true) {
    throw new Error('Agent approval was not saved.');
  }
});

test('Admin can revoke an approved Agent account without changing its ID', async () => {
  await seedUser('agent-one', 'Agent', true);
  await assertSucceeds(
    updateDoc(doc(adminDb(), 'users', 'agent-one'), { authorized: false }),
  );
  const saved = await getDoc(doc(adminDb(), 'users', 'agent-one'));
  if (saved.data().authorized !== false || saved.data().id !== 'A12345678') {
    throw new Error('Revocation changed more than authorization.');
  }
});

test('Admin can approve a pending Liquidity Officer account', async () => {
  await seedUser('officer-one', 'Liquidity Officer', false);
  await assertSucceeds(
    updateDoc(doc(adminDb(), 'users', 'officer-one'), { authorized: true }),
  );
});

test('Admin can revoke a Liquidity Officer without changing its registration ID', async () => {
  await seedUser('officer-one', 'Liquidity Officer', true);
  await assertSucceeds(
    updateDoc(doc(adminDb(), 'users', 'officer-one'), { authorized: false }),
  );
  const saved = await getDoc(doc(adminDb(), 'users', 'officer-one'));
  if (saved.data().authorized !== false || saved.data().id !== 'S01234567') {
    throw new Error('Liquidity Officer revocation changed more than authorization.');
  }
});

test('Non-admin cannot approve or revoke an account', async () => {
  await seedUser('agent-one', 'Agent', false);
  await assertFails(
    updateDoc(doc(ordinaryDb(), 'users', 'agent-one'), { authorized: true }),
  );
});

test('Admin cannot change a user role or registration ID', async () => {
  await seedUser('agent-one', 'Agent', false);
  await assertFails(
    updateDoc(doc(adminDb(), 'users', 'agent-one'), { role: 'Liquidity Officer' }),
  );
  await assertFails(
    updateDoc(doc(adminDb(), 'users', 'agent-one'), { id: 'A99999999' }),
  );
});

test('Unauthenticated user cannot read dashboard controls', async () => {
  await seedDashboard();
  const db = testEnv.unauthenticatedContext().firestore();
  await assertFails(
    getDoc(doc(db, 'platformConfig', 'dashboardControls')),
  );
});
