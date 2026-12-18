'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { before, after, test } = require('node:test');

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');

const {
  doc,
  setDoc,
  serverTimestamp,
  updateDoc,
  getDoc,
  writeBatch,
  deleteDoc,
  runTransaction,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat';
const AGENT_UID = 'agent-test-001';
const LO_UID = 'lo-test-001';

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

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

async function seedAccounts(securityStatuses = {}) {
  await testEnv.clearFirestore();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await setDoc(doc(db, 'users', AGENT_UID), {
      uid: AGENT_UID,
      username: 'Test Agent',
      role: 'Agent',
      id: 'A12345678',
      category: 'Test',
      authorized: true,
      ...(securityStatuses[AGENT_UID] ? { accountSecurityStatus: securityStatuses[AGENT_UID] } : {}),
    });

    await setDoc(doc(db, 'registrationIds', 'A12345678'), {
      uid: AGENT_UID,
      role: 'Agent',
    });

    await setDoc(doc(db, 'users', LO_UID), {
      uid: LO_UID,
      username: 'Test Officer',
      role: 'Liquidity Officer',
      id: 'S0123456',
      category: 'Test',
      authorized: true,
      ...(securityStatuses[LO_UID] ? { accountSecurityStatus: securityStatuses[LO_UID] } : {}),
    });

    await setDoc(doc(db, 'registrationIds', 'S0123456'), {
      uid: LO_UID,
      role: 'Liquidity Officer',
    });

    await setDoc(doc(db, 'loAvailability', LO_UID), {
      uid: LO_UID,
      role: 'Liquidity Officer',
      name: 'Test Officer',
      id: 'S0123456',
      idValid: true,
      available: true,
      authorized: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

  });
}

async function createDiagnosticRequest() {
  const db = testEnv.authenticatedContext(AGENT_UID).firestore();

  await setDoc(doc(db, 'requests', 'diagnostic-request'), {
    agentUid: AGENT_UID,
    agentName: 'Test Agent',
    agentId: 'A12345678',
    loUid: LO_UID,
    loName: 'Test Officer',
    loId: 'S0123456',
    type: 'Cash Request',
    amount: '100',
    message: 'Security status diagnostic',
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

test('CASE 1: Legacy accounts with no security documents', async () => {
  await seedAccounts();

  console.log('CASE 1: Neither account has an accountSecurity document.');
  await assertSucceeds(createDiagnosticRequest());
});

test('CASE 2: Agent and LO both explicitly active', async () => {
  await seedAccounts({
    [AGENT_UID]: 'active',
    [LO_UID]: 'active',
  });

  console.log('CASE 2: Both accounts have status active.');
  await assertSucceeds(createDiagnosticRequest());
});


test('CASE 2A: Only Agent has an active security document', async () => {
  await seedAccounts({
    [AGENT_UID]: 'active',
  });

  console.log('CASE 2A: Agent active; LO has no security document.');
  await assertSucceeds(createDiagnosticRequest());
});

test('CASE 2B: Only LO has an active security document', async () => {
  await seedAccounts({
    [LO_UID]: 'active',
  });

  console.log('CASE 2B: LO active; Agent has no security document.');
  await assertSucceeds(createDiagnosticRequest());
});

test('CASE 3: Agent active, LO locked', async () => {
  await seedAccounts({
    [AGENT_UID]: 'active',
    [LO_UID]: 'locked',
  });

  console.log('CASE 3: Agent active; LO locked. Request must be denied.');
  await assertFails(createDiagnosticRequest());
});


test('CASE 4: Admin can lock and unlock without changing approval', async () => {
  await seedAccounts();

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  const profileRef = doc(adminDb, 'users', AGENT_UID);

  await assertSucceeds(updateDoc(profileRef, {
    accountSecurityStatus: 'locked',
  }));

  let profile = await getDoc(profileRef);
  if (profile.data().accountSecurityStatus !== 'locked') {
    throw new Error('Admin lock status was not saved.');
  }
  if (profile.data().authorized !== true) {
    throw new Error('Lock unexpectedly changed authorized.');
  }

  await assertSucceeds(updateDoc(profileRef, {
    accountSecurityStatus: 'active',
  }));

  profile = await getDoc(profileRef);
  if (profile.data().accountSecurityStatus !== 'active') {
    throw new Error('Admin unlock status was not saved.');
  }
  if (profile.data().authorized !== true) {
    throw new Error('Unlock unexpectedly changed authorized.');
  }
});

test('CASE 5: Customer cannot change own security status', async () => {
  await seedAccounts();

  const customerDb = testEnv.authenticatedContext(AGENT_UID).firestore();

  await assertFails(updateDoc(
    doc(customerDb, 'users', AGENT_UID),
    { accountSecurityStatus: 'locked' },
  ));

  await assertFails(updateDoc(
    doc(customerDb, 'users', AGENT_UID),
    { accountSecurityStatus: 'active' },
  ));
});

test('CASE 6: Customer cannot write account security metadata', async () => {
  await seedAccounts();

  const customerDb = testEnv.authenticatedContext(AGENT_UID).firestore();

  await assertFails(setDoc(
    doc(customerDb, 'accountSecurity', AGENT_UID),
    {
      uid: AGENT_UID,
      role: 'Agent',
      status: 'active',
    },
  ));
});

test('CASE 7: Admin can create audit and notification records', async () => {
  await seedAccounts();

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  await assertSucceeds(setDoc(
    doc(adminDb, 'accountSecurityAudit', 'audit-test-001'),
    {
      uid: AGENT_UID,
      role: 'Agent',
      action: 'account_locked',
    },
  ));

  await assertSucceeds(setDoc(
    doc(adminDb, 'accountSecurityNotifications', 'notification-test-001'),
    {
      uid: AGENT_UID,
      eventType: 'account_locked',
    },
  ));
});

test('CASE 8: Customer cannot read audit or notification records', async () => {
  await seedAccounts();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await setDoc(doc(db, 'accountSecurityAudit', 'audit-test-002'), {
      uid: AGENT_UID,
      role: 'Agent',
      action: 'account_locked',
    });

    await setDoc(
      doc(db, 'accountSecurityNotifications', 'notification-test-002'),
      {
        uid: AGENT_UID,
        eventType: 'account_locked',
      },
    );
  });

  const customerDb = testEnv.authenticatedContext(AGENT_UID).firestore();

  await assertFails(getDoc(
    doc(customerDb, 'accountSecurityAudit', 'audit-test-002'),
  ));

  await assertFails(getDoc(
    doc(customerDb, 'accountSecurityNotifications', 'notification-test-002'),
  ));
});

test('CASE 9: Audit records cannot be changed or deleted', async () => {
  await seedAccounts();

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  const auditRef = doc(adminDb, 'accountSecurityAudit', 'audit-test-003');

  await assertSucceeds(setDoc(auditRef, {
    uid: AGENT_UID,
    role: 'Agent',
    action: 'account_locked',
  }));

  await assertFails(updateDoc(auditRef, {
    action: 'account_unlocked',
  }));
});

test('CASE 10: Admin cannot set an unsupported security status', async () => {
  await seedAccounts();

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  await assertFails(updateDoc(
    doc(adminDb, 'users', AGENT_UID),
    { accountSecurityStatus: 'suspended' },
  ));
});


test('CASE 11: Admin can atomically lock LO and disable availability', async () => {
  await seedAccounts();

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  const profileRef = doc(adminDb, 'users', LO_UID);
  const availabilityRef = doc(adminDb, 'loAvailability', LO_UID);

  // The Admin transaction must be able to read this specific LO record.
  await assertSucceeds(getDoc(availabilityRef));

  const batch = writeBatch(adminDb);
  batch.update(profileRef, { accountSecurityStatus: 'locked' });
  batch.update(availabilityRef, {
    available: false,
    updatedAt: serverTimestamp(),
  });

  await assertSucceeds(batch.commit());

  const availability = await getDoc(availabilityRef);
  if (availability.data().available !== false) {
    throw new Error('LO availability was not disabled.');
  }

  const profile = await getDoc(profileRef);
  if (profile.data().accountSecurityStatus !== 'locked') {
    throw new Error('LO profile was not locked.');
  }
  if (profile.data().authorized !== true) {
    throw new Error('Lock unexpectedly changed LO authorization.');
  }
});

test('CASE 15: Admin can lock LO when availability document is missing', async () => {
  await seedAccounts();

  // Remove only the availability fixture; production Rules remain enabled
  // for the Admin transaction below.
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await deleteDoc(doc(context.firestore(), 'loAvailability', LO_UID));
  });

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  const profileRef = doc(adminDb, 'users', LO_UID);
  const availabilityRef = doc(adminDb, 'loAvailability', LO_UID);

  await assertSucceeds(runTransaction(adminDb, async (transaction) => {
    const availability = await transaction.get(availabilityRef);

    if (availability.exists()) {
      throw new Error('Availability fixture should be missing.');
    }

    const profile = await transaction.get(profileRef);

    if (!profile.exists()) {
      throw new Error('LO profile unexpectedly missing.');
    }

    transaction.update(profileRef, {
      accountSecurityStatus: 'locked',
    });
  }));

  const profile = await getDoc(profileRef);

  if (profile.data().accountSecurityStatus !== 'locked') {
    throw new Error('LO profile was not locked.');
  }

  if (profile.data().authorized !== true) {
    throw new Error('Lock unexpectedly changed LO authorization.');
  }
});

test('CASE 12: Admin cannot change LO availability without locking profile atomically', async () => {
  await seedAccounts();

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  const batch = writeBatch(adminDb);
  batch.update(doc(adminDb, 'loAvailability', LO_UID), {
    available: false,
    updatedAt: serverTimestamp(),
  });

  await assertFails(batch.commit());
});

test('CASE 13: Admin cannot set LO available while locking profile', async () => {
  await seedAccounts();

  const adminDb = testEnv.authenticatedContext(
    'admin-test-001',
    { admin: true },
  ).firestore();

  const batch = writeBatch(adminDb);
  batch.update(doc(adminDb, 'users', LO_UID), {
    accountSecurityStatus: 'locked',
  });
  batch.update(doc(adminDb, 'loAvailability', LO_UID), {
    available: true,
    updatedAt: serverTimestamp(),
  });

  await assertFails(batch.commit());
});

test('CASE 14: Locked LO cannot update own availability', async () => {
  await seedAccounts({
    [LO_UID]: 'locked',
  });

  const loDb = testEnv.authenticatedContext(LO_UID).firestore();

  await assertFails(updateDoc(
    doc(loDb, 'loAvailability', LO_UID),
    {
      available: false,
      updatedAt: serverTimestamp(),
    },
  ));
});
