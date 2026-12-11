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
  serverTimestamp,
  writeBatch,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat-support';
let testEnv;

before(async () => {
  const rules = fs.readFileSync(
    path.join(__dirname, '..', 'firestore.rules'),
    'utf8',
  );
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host: '127.0.0.1', port: 8080, rules },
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

async function seedUsers() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const users = [
      ['agent-one', 'Agent', 'A1234', false],
      ['agent-two', 'Agent', 'B1234', false],
      ['officer-one', 'Liquidity Officer', 'S0123456', true],
    ];

    for (const [uid, role, id, authorized] of users) {
      await db.doc('users/' + uid).set({
        uid,
        username: uid,
        role,
        id,
        authorized,
      });
      await db.doc('registrationIds/' + id).set({ uid, role });
    }
  });
}

async function createThread(uid, role) {
  const db = userDb(uid);
  const ref = doc(db, 'supportConversations/' + uid);
  await assertSucceeds(setDoc(ref, {
    uid,
    role,
    status: 'open',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastMessage: '',
    lastMessageAt: serverTimestamp(),
    lastSenderUid: '',
    lastMessageId: '',
  }));
}

async function sendMessage(db, uid, threadUid, senderRole, text) {
  const parent = doc(db, 'supportConversations/' + threadUid);
  const message = doc(collection(parent, 'messages'));
  const batch = writeBatch(db);

  batch.set(message, {
    senderUid: uid,
    senderRole,
    text,
    createdAt: serverTimestamp(),
  });

  batch.update(parent, {
    lastMessage: text,
    lastMessageAt: serverTimestamp(),
    lastSenderUid: uid,
    lastMessageId: message.id,
    updatedAt: serverTimestamp(),
  });

  await assertSucceeds(batch.commit());
}

test('Authorized users can check a missing support conversation before creating it', async () => {
  await seedUsers();

  const agentMissing = await assertSucceeds(
    getDoc(doc(userDb('agent-one'), 'supportConversations/agent-one')),
  );
  if (agentMissing.exists()) {
    throw new Error('Expected the Agent support conversation to be missing.');
  }

  const officerMissing = await assertSucceeds(
    getDoc(doc(userDb('officer-one'), 'supportConversations/officer-one')),
  );
  if (officerMissing.exists()) {
    throw new Error('Expected the Liquidity Officer support conversation to be missing.');
  }

  await assertFails(
    getDoc(doc(userDb('not-registered'), 'supportConversations/not-registered')),
  );
});

test('Agent can create and read their own support conversation', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');

  await assertSucceeds(
    getDoc(doc(userDb('agent-one'), 'supportConversations/agent-one')),
  );
});

test('Liquidity Officer can create and read their own support conversation', async () => {
  await seedUsers();
  await createThread('officer-one', 'Liquidity Officer');

  await assertSucceeds(
    getDoc(doc(userDb('officer-one'), 'supportConversations/officer-one')),
  );
});

test('Admin can list and read Agent and Officer conversations', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');
  await createThread('officer-one', 'Liquidity Officer');

  const snapshot = await assertSucceeds(
    getDocs(collection(adminDb(), 'supportConversations')),
  );

  if (snapshot.size !== 2) {
    throw new Error('Admin should see both support conversations.');
  }
});

test('Agent cannot read another Agent or Officer conversation', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');
  await createThread('agent-two', 'Agent');
  await createThread('officer-one', 'Liquidity Officer');

  const db = userDb('agent-one');
  await assertFails(
    getDoc(doc(db, 'supportConversations/agent-two')),
  );
  await assertFails(
    getDoc(doc(db, 'supportConversations/officer-one')),
  );
  await assertFails(
    getDocs(collection(db, 'supportConversations')),
  );
});

test('Liquidity Officer cannot read another user conversation', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');
  await createThread('officer-one', 'Liquidity Officer');

  await assertFails(
    getDoc(doc(userDb('officer-one'), 'supportConversations/agent-one')),
  );
});

test('Agent can send a message and Admin can reply', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');

  await sendMessage(
    userDb('agent-one'), 'agent-one', 'agent-one', 'Agent',
    'I need help with my account.',
  );

  await sendMessage(
    adminDb(), 'admin-user', 'agent-one', 'Admin',
    'We have received your message.',
  );

  const messages = await assertSucceeds(
    getDocs(collection(
      adminDb(), 'supportConversations/agent-one/messages',
    )),
  );

  if (messages.size !== 2) {
    throw new Error('Expected Agent message and Admin reply.');
  }
});

test('Liquidity Officer can send a message and Admin can reply', async () => {
  await seedUsers();
  await createThread('officer-one', 'Liquidity Officer');

  await sendMessage(
    userDb('officer-one'), 'officer-one', 'officer-one',
    'Liquidity Officer', 'I need assistance.',
  );

  await sendMessage(
    adminDb(), 'admin-user', 'officer-one', 'Admin',
    'Admin has replied.',
  );
});

test('A different Agent cannot read or send messages in another thread', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');

  await assertFails(
    getDocs(collection(
      userDb('agent-two'),
      'supportConversations/agent-one/messages',
    )),
  );

  await assertFails(
    sendMessage(
      userDb('agent-two'), 'agent-two', 'agent-one',
      'Agent', 'Unauthorized message.',
    ),
  );
});

test('Agent cannot impersonate Admin in a message', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');

  await assertFails(
    sendMessage(
      userDb('agent-one'), 'agent-one', 'agent-one',
      'Admin', 'Fake Admin message.',
    ),
  );
});

test('Admin cannot impersonate an Agent in a message', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');

  await assertFails(
    sendMessage(
      adminDb(), 'admin-user', 'agent-one',
      'Agent', 'Fake Agent message.',
    ),
  );
});

test('Unauthenticated and unregistered users cannot create conversations', async () => {
  await seedUsers();

  const anonymous = testEnv.unauthenticatedContext().firestore();
  await assertFails(setDoc(
    doc(anonymous, 'supportConversations/anonymous'),
    {
      uid: 'anonymous',
      role: 'Agent',
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastMessage: '',
      lastMessageAt: serverTimestamp(),
      lastSenderUid: '',
      lastMessageId: '',
    },
  ));

  const unregistered = userDb('not-registered');
  await assertFails(setDoc(
    doc(unregistered, 'supportConversations/not-registered'),
    {
      uid: 'not-registered',
      role: 'Agent',
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastMessage: '',
      lastMessageAt: serverTimestamp(),
      lastSenderUid: '',
      lastMessageId: '',
    },
  ));
});

test('Users cannot change support conversation ownership or status', async () => {
  await seedUsers();
  await createThread('agent-one', 'Agent');

  const ref = doc(userDb('agent-one'), 'supportConversations/agent-one');

  await assertFails(setDoc(ref, {
    uid: 'agent-two',
    role: 'Agent',
    status: 'closed',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastMessage: '',
    lastMessageAt: serverTimestamp(),
    lastSenderUid: '',
    lastMessageId: '',
  }));
});
