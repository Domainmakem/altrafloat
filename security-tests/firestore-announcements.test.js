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
  query,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat-announcements';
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

function adminDb() {
  return testEnv.authenticatedContext('admin-user', {
    admin: true,
  }).firestore();
}

function announcementQuery(db, role) {
  return query(
    collection(db, 'announcements'),
    where('isActive', '==', true),
    where('audience', 'in', ['All', role]),
  );
}

async function seedData() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await db.doc('users/agent-one').set({
      uid: 'agent-one',
      username: 'Test Agent',
      email: 'agent@example.com',
      role: 'Agent',
      id: 'A1234',
      category: 'Test',
      authorized: false,
    });

    await db.doc('registrationIds/A1234').set({
      uid: 'agent-one',
      role: 'Agent',
    });

    await db.doc('users/officer-one').set({
      uid: 'officer-one',
      username: 'Test Officer',
      email: 'officer@example.com',
      role: 'Liquidity Officer',
      id: 'S0123456',
      category: 'Liquidity Officer',
      authorized: true,
    });

    await db.doc('registrationIds/S0123456').set({
      uid: 'officer-one',
      role: 'Liquidity Officer',
    });

    await db.doc('users/unregistered-agent').set({
      uid: 'unregistered-agent',
      username: 'Unregistered Agent',
      role: 'Agent',
      id: 'B1234',
      authorized: false,
    });

    const announcements = [
      ['all-active', 'All', true],
      ['agent-active', 'Agent', true],
      ['officer-active', 'Liquidity Officer', true],
      ['all-inactive', 'All', false],
      ['agent-inactive', 'Agent', false],
      ['officer-inactive', 'Liquidity Officer', false],
    ];

    for (const [id, audience, isActive] of announcements) {
      await db.doc('announcements/' + id).set({
        title: id,
        body: 'Test announcement',
        audience,
        isActive,
      });
    }
  });
}

test('Admin can list active and inactive announcements for every audience', async () => {
  await seedData();

  const snapshot = await assertSucceeds(
    getDocs(collection(adminDb(), 'announcements')),
  );

  if (snapshot.size !== 6) {
    throw new Error('Expected 6 announcements, received ' + snapshot.size);
  }
});

test('Authorized Agent can query active All and Agent announcements only', async () => {
  await seedData();

  const db = userDb('agent-one');
  const snapshot = await assertSucceeds(
    getDocs(announcementQuery(db, 'Agent')),
  );

  const ids = snapshot.docs.map((item) => item.id).sort();
  const expected = ['agent-active', 'all-active'];

  if (JSON.stringify(ids) !== JSON.stringify(expected)) {
    throw new Error('Unexpected Agent announcements: ' + ids.join(', '));
  }

  await assertFails(
    getDoc(doc(db, 'announcements/officer-active')),
  );

  await assertFails(
    getDoc(doc(db, 'announcements/agent-inactive')),
  );

  await assertFails(
    getDoc(doc(db, 'announcements/all-inactive')),
  );
});

test('Authorized Liquidity Officer can query active All and Officer announcements only', async () => {
  await seedData();

  const db = userDb('officer-one');
  const snapshot = await assertSucceeds(
    getDocs(announcementQuery(db, 'Liquidity Officer')),
  );

  const ids = snapshot.docs.map((item) => item.id).sort();
  const expected = ['all-active', 'officer-active'];

  if (JSON.stringify(ids) !== JSON.stringify(expected)) {
    throw new Error('Unexpected Officer announcements: ' + ids.join(', '));
  }

  await assertFails(
    getDoc(doc(db, 'announcements/agent-active')),
  );

  await assertFails(
    getDoc(doc(db, 'announcements/officer-inactive')),
  );

  await assertFails(
    getDoc(doc(db, 'announcements/all-inactive')),
  );
});

test('Unregistered Agent cannot read or query announcements', async () => {
  await seedData();

  const db = userDb('unregistered-agent');

  await assertFails(
    getDoc(doc(db, 'announcements/all-active')),
  );

  await assertFails(
    getDocs(announcementQuery(db, 'Agent')),
  );
});

test('Unauthenticated user cannot read or query announcements', async () => {
  await seedData();

  const db = testEnv.unauthenticatedContext().firestore();

  await assertFails(
    getDoc(doc(db, 'announcements/all-active')),
  );

  await assertFails(
    getDocs(collection(db, 'announcements')),
  );
});


function validAnnouncementData(uid, isActive = false) {
  const data = {
    title: 'Service update',
    body: 'Please review this announcement.',
    audience: 'All',
    isActive,
    createdAt: serverTimestamp(),
    createdBy: uid,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };

  if (isActive) data.publishedAt = serverTimestamp();
  return data;
}

async function seedAnnouncement(id = 'write-target') {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc('announcements/' + id).set({
      title: 'Existing announcement',
      body: 'Existing announcement body',
      audience: 'All',
      isActive: false,
      createdAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
      createdBy: 'admin-user',
      updatedAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
      updatedBy: 'admin-user',
    });
  });
}

test('Admin can create a draft announcement', async () => {
  const ref = doc(adminDb(), 'announcements/draft-one');
  await assertSucceeds(setDoc(ref, validAnnouncementData('admin-user')));
});

test('Admin can create a published announcement', async () => {
  const ref = doc(adminDb(), 'announcements/published-one');
  await assertSucceeds(
    setDoc(ref, validAnnouncementData('admin-user', true)),
  );
});

test('Admin can edit an announcement without changing its creator fields', async () => {
  const db = adminDb();
  const ref = doc(db, 'announcements/edit-one');

  await assertSucceeds(setDoc(ref, validAnnouncementData('admin-user')));

  await assertSucceeds(updateDoc(ref, {
    title: 'Updated service notice',
    body: 'The announcement has been updated.',
    updatedAt: serverTimestamp(),
    updatedBy: 'admin-user',
  }));
});

test('Admin can publish and unpublish an announcement', async () => {
  const db = adminDb();
  const ref = doc(db, 'announcements/toggle-one');

  await assertSucceeds(setDoc(ref, validAnnouncementData('admin-user')));

  await assertSucceeds(updateDoc(ref, {
    isActive: true,
    publishedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: 'admin-user',
  }));

  await assertSucceeds(updateDoc(ref, {
    isActive: false,
    updatedAt: serverTimestamp(),
    updatedBy: 'admin-user',
  }));

  await assertSucceeds(updateDoc(ref, {
    isActive: true,
    publishedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: 'admin-user',
  }));
});

test('Admin can delete an announcement', async () => {
  await seedAnnouncement('delete-one');
  await assertSucceeds(
    deleteDoc(doc(adminDb(), 'announcements/delete-one')),
  );
});

test('Non-admin cannot create, update, or delete announcements', async () => {
  await seedAnnouncement('non-admin-target');
  const db = userDb('ordinary-user');

  await assertFails(
    setDoc(
      doc(db, 'announcements/non-admin-create'),
      validAnnouncementData('ordinary-user'),
    ),
  );

  await assertFails(
    updateDoc(doc(db, 'announcements/non-admin-target'), {
      title: 'Unauthorized change',
    }),
  );

  await assertFails(
    deleteDoc(doc(db, 'announcements/non-admin-target')),
  );
});

test('Unauthenticated users cannot create, update, or delete announcements', async () => {
  await seedAnnouncement('anonymous-target');
  const db = testEnv.unauthenticatedContext().firestore();

  await assertFails(
    setDoc(
      doc(db, 'announcements/anonymous-create'),
      validAnnouncementData('anonymous-user'),
    ),
  );

  await assertFails(
    updateDoc(doc(db, 'announcements/anonymous-target'), {
      title: 'Unauthorized change',
    }),
  );

  await assertFails(
    deleteDoc(doc(db, 'announcements/anonymous-target')),
  );
});

test('Admin cannot create announcements with invalid fields or lengths', async () => {
  const db = adminDb();
  const cases = [
    { audience: 'Everyone' },
    { title: '' },
    { body: '' },
    { title: 'T'.repeat(121) },
    { body: 'B'.repeat(3001) },
    { unexpectedField: true },
    { createdBy: 'another-user' },
    { createdAt: Timestamp.fromDate(new Date('2020-01-01T00:00:00Z')) },
  ];

  for (let i = 0; i < cases.length; i++) {
    const data = {
      ...validAnnouncementData('admin-user'),
      ...cases[i],
    };

    await assertFails(
      setDoc(doc(db, 'announcements/invalid-' + i), data),
    );
  }
});

test('Admin cannot change an announcement creator or creation timestamp', async () => {
  const db = adminDb();

  await seedAnnouncement('immutable-created-by');
  await seedAnnouncement('immutable-created-at');

  await assertFails(
    updateDoc(doc(db, 'announcements/immutable-created-by'), {
      createdBy: 'different-user',
      updatedAt: serverTimestamp(),
      updatedBy: 'admin-user',
    }),
  );

  await assertFails(
    updateDoc(doc(db, 'announcements/immutable-created-at'), {
      createdAt: Timestamp.fromDate(new Date('2020-01-01T00:00:00Z')),
      updatedAt: serverTimestamp(),
      updatedBy: 'admin-user',
    }),
  );
});

test('Admin cannot add unexpected fields when updating an announcement', async () => {
  const db = adminDb();
  await seedAnnouncement('extra-field-target');

  await assertFails(
    updateDoc(doc(db, 'announcements/extra-field-target'), {
      internalFlag: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'admin-user',
    }),
  );
});
