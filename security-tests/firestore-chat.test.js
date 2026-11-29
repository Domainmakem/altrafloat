'use strict';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');

const {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  addDoc,
  getDocs,
  serverTimestamp,
} = require('firebase/firestore');

const admin = require('../functions/node_modules/firebase-admin');

const {
  Timestamp,
} = require(require.resolve('firebase-admin/firestore', {
  paths: [path.resolve(__dirname, '../functions')],
}));

const {
  conversationIdForPair,
  isValidPairId,
} = require('../functions/pair-id');

const PROJECT_ID = 'demo-altrafloat';

let adminApp;
let adminDb;
let rulesEnvironment;
let ensureAcceptedRequestConversation;
let identityCounter = 0;

function authenticatedFirestore(uid) {
  return rulesEnvironment.authenticatedContext(uid).firestore();
}

async function createAuthorizedIdentity(role) {
  identityCounter += 1;

  const uid = `chat-test-${randomUUID()}`;
  const numericId = String(identityCounter).padStart(6, '0');

  const registrationId =
    role === 'Agent' ? `G7${numericId}` : `S0${numericId}`;

  await adminDb.collection('users').doc(uid).set({
    uid,
    username: `Test ${role} ${identityCounter}`,
    email: `${uid}@example.test`,
    role,
    id: registrationId,
    category: 'Test',
    authorized: role === 'Liquidity Officer',
  });

  await adminDb.collection('registrationIds').doc(registrationId).set({
    uid,
    role,
    createdAt: Timestamp.now(),
  });

  return { uid, role, registrationId };
}

async function createAcceptedRequest(agent, lo, message, status = 'accepted') {
  const requestId = `request-${randomUUID()}`;

  await adminDb.collection('requests').doc(requestId).set({
    agentUid: agent.uid,
    loUid: lo.uid,
    message,
    status,
    createdAt: Timestamp.now(),
  });

  return requestId;
}

async function createPairConversation(agent, lo, message = 'Original request') {
  const requestId = await createAcceptedRequest(agent, lo, message);
  const result = await ensureAcceptedRequestConversation(requestId);

  return { requestId, ...result };
}

function makeReadOnlyData(uid) {
  const start = Timestamp.now();
  const deadline = Timestamp.fromMillis(
    start.toMillis() + 180 * 24 * 60 * 60 * 1000
  );

  return {
    status: 'readOnly',
    deletedParticipantUids: [uid],
    retentionStartedAt: start,
    deleteAfter: deadline,
    updatedAt: Timestamp.now(),
  };
}

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      'Firestore Emulator is not running. Use npm run test:emulator.'
    );
  }

  // Initialize the default Admin app because conversation-service.js
  // calls getFirestore() without specifying a named app.
  adminApp = admin.initializeApp({
    projectId: PROJECT_ID,
  });

  // Obtain Firestore using the installed Firebase Admin namespaced API.
  adminDb = admin.firestore(adminApp);

  // Load the service after initializing the Admin SDK.
  ensureAcceptedRequestConversation =
    require('../functions/conversation-service')
      .ensureAcceptedRequestConversation;

  const rules = readFileSync(
    path.join(__dirname, '..', 'firestore.rules'),
    'utf8'
  );

  rulesEnvironment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules },
  });
});


beforeEach(async () => {
  await rulesEnvironment.clearFirestore();
});

after(async () => {
  if (rulesEnvironment) {
    await rulesEnvironment.cleanup();
  }

  if (adminApp) {
    await adminApp.delete();
  }
});

test('pair conversation identity and Function creation', async (t) => {
  await t.test('same Agent and Officer always produce the same pair ID', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');

    const first = conversationIdForPair(agent.uid, lo.uid);
    const second = conversationIdForPair(agent.uid, lo.uid);

    assert.equal(first, second);
    assert.equal(isValidPairId(first, agent.uid, lo.uid), true);
  });

  await t.test('different participant pairs produce different IDs', async () => {
    const agentOne = await createAuthorizedIdentity('Agent');
    const agentTwo = await createAuthorizedIdentity('Agent');
    const loOne = await createAuthorizedIdentity('Liquidity Officer');
    const loTwo = await createAuthorizedIdentity('Liquidity Officer');

    const first = conversationIdForPair(agentOne.uid, loOne.uid);
    const second = conversationIdForPair(agentOne.uid, loTwo.uid);
    const third = conversationIdForPair(agentTwo.uid, loOne.uid);

    assert.notEqual(first, second);
    assert.notEqual(first, third);
    assert.notEqual(second, third);
  });

  await t.test('invalid or identical participant UIDs are rejected', async () => {
    assert.throws(() => conversationIdForPair('', 'officer'));
    assert.throws(() => conversationIdForPair('agent', ' '));
    assert.throws(() => conversationIdForPair('same-user', 'same-user'));
  });

  await t.test('accepted request creates a permanent pair conversation', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');

    const result = await createPairConversation(agent, lo, 'Please help with this request.');

    const snapshot = await adminDb
      .collection('conversations')
      .doc(result.conversationId)
      .get();

    assert.equal(snapshot.exists, true);
    assert.equal(snapshot.data().agentUid, agent.uid);
    assert.equal(snapshot.data().loUid, lo.uid);
    assert.deepEqual(
      new Set(snapshot.data().participantUids),
      new Set([agent.uid, lo.uid])
    );
    assert.equal(result.created, true);
    assert.equal(result.originalMessageInserted, true);
  });

  await t.test('each accepted request adds one original message without duplication', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');

    const first = await createPairConversation(agent, lo, 'First request');

    const secondRequestId = await createAcceptedRequest(
      agent,
      lo,
      'Second request'
    );

    const second = await ensureAcceptedRequestConversation(secondRequestId);

    // Simulate a retry of the same accepted-request processing.
    const retry = await ensureAcceptedRequestConversation(secondRequestId);

    assert.equal(first.conversationId, second.conversationId);
    assert.equal(second.created, false);
    assert.equal(second.originalMessageInserted, true);
    assert.equal(retry.originalMessageInserted, false);

    const messages = await adminDb
      .collection('conversations')
      .doc(first.conversationId)
      .collection('messages')
      .get();

    assert.equal(messages.size, 2);

    assert.equal(
      messages.docs.filter(
        (message) => message.id === `request_${first.requestId}`
      ).length,
      1
    );

    assert.equal(
      messages.docs.filter(
        (message) => message.id === `request_${secondRequestId}`
      ).length,
      1
    );
  });

  await t.test('read-only conversations reject new accepted requests without modification', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');

    const first = await createPairConversation(
      agent,
      lo,
      'First request'
    );

    const conversationRef = adminDb
      .collection('conversations')
      .doc(first.conversationId);

    // Make the existing conversation read-only.
    await conversationRef.update(makeReadOnlyData(agent.uid));

    const before = await conversationRef.get();

    // A new accepted request arrives for the same participant pair.
    const secondRequestId = await createAcceptedRequest(
      agent,
      lo,
      'This message must not be inserted.'
    );

    await assert.rejects(
      ensureAcceptedRequestConversation(secondRequestId),
      /read-only/
    );

    // The conversation must remain unchanged.
    const after = await conversationRef.get();

    assert.equal(after.data().status, 'readOnly');
    assert.equal(
      after.data().updatedAt.toMillis(),
      before.data().updatedAt.toMillis()
    );

    // The second request must not add a message.
    const messages = await conversationRef
      .collection('messages')
      .get();

    assert.equal(messages.size, 1);

    assert.equal(
      messages.docs.some(
        (message) => message.id === `request_${secondRequestId}`
      ),
      false
    );
  });

  await t.test('a different participant pair receives a separate conversation', async () => {
    const agentOne = await createAuthorizedIdentity('Agent');
    const agentTwo = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');

    const first = await createPairConversation(agentOne, lo, 'Agent one request');
    const second = await createPairConversation(agentTwo, lo, 'Agent two request');

    assert.notEqual(first.conversationId, second.conversationId);
  });

  await t.test('a pending request cannot create a conversation', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');

    const requestId = await createAcceptedRequest(
      agent,
      lo,
      'Pending request',
      'pending'
    );

    await assert.rejects(
      ensureAcceptedRequestConversation(requestId),
      /not accepted/
    );

    const pairId = conversationIdForPair(agent.uid, lo.uid);

    const snapshot = await adminDb
      .collection('conversations')
      .doc(pairId)
      .get();

    assert.equal(snapshot.exists, false);
  });
});

test('pair conversation Firestore access', async (t) => {
  await t.test('both authorized participants can read their conversation', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const result = await createPairConversation(agent, lo);

    await assertSucceeds(
      getDoc(doc(
        authenticatedFirestore(agent.uid),
        'conversations',
        result.conversationId
      ))
    );

    await assertSucceeds(
      getDoc(doc(
        authenticatedFirestore(lo.uid),
        'conversations',
        result.conversationId
      ))
    );
  });

  await t.test('unrelated Agent and Officer cannot read the conversation', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const otherAgent = await createAuthorizedIdentity('Agent');
    const otherLo = await createAuthorizedIdentity('Liquidity Officer');

    const result = await createPairConversation(agent, lo);

    await assertFails(
      getDoc(doc(
        authenticatedFirestore(otherAgent.uid),
        'conversations',
        result.conversationId
      ))
    );

    await assertFails(
      getDoc(doc(
        authenticatedFirestore(otherLo.uid),
        'conversations',
        result.conversationId
      ))
    );
  });

  await t.test('clients cannot create, update, or delete conversation documents', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');

    const pairId = conversationIdForPair(agent.uid, lo.uid);
    const db = authenticatedFirestore(agent.uid);
    const conversationRef = doc(db, 'conversations', pairId);

    const conversationData = {
      agentUid: agent.uid,
      loUid: lo.uid,
      participantUids: [agent.uid, lo.uid],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await assertFails(setDoc(conversationRef, conversationData));

    const result = await createPairConversation(agent, lo);

    const existingRef = doc(db, 'conversations', result.conversationId);

    await assertFails(
      updateDoc(existingRef, { updatedAt: serverTimestamp() })
    );

    await assertFails(deleteDoc(existingRef));
  });
});

test('pair conversation messages and receipts', async (t) => {
  await t.test('participants can read messages in their conversation', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const result = await createPairConversation(agent, lo);

    const agentDb = authenticatedFirestore(agent.uid);
    const loDb = authenticatedFirestore(lo.uid);

    await assertSucceeds(
      getDoc(doc(
        agentDb,
        'conversations',
        result.conversationId,
        'messages',
        result.originalMessageId
      ))
    );

    await assertSucceeds(
      getDoc(doc(
        loDb,
        'conversations',
        result.conversationId,
        'messages',
        result.originalMessageId
      ))
    );
  });

  await t.test('a participant can send a message while the conversation is active', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const result = await createPairConversation(agent, lo);

    const db = authenticatedFirestore(agent.uid);

    await assertSucceeds(
      addDoc(
        collection(db, 'conversations', result.conversationId, 'messages'),
        {
          senderUid: agent.uid,
          text: 'A new message',
          createdAt: serverTimestamp(),
        }
      )
    );
  });

  await t.test('an unrelated user cannot read conversation messages', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const otherAgent = await createAuthorizedIdentity('Agent');
    const result = await createPairConversation(agent, lo);

    const messageRef = adminDb
      .collection('conversations')
      .doc(result.conversationId)
      .collection('messages')
      .doc('private-message');

    await messageRef.set({
      senderUid: agent.uid,
      text: 'Private conversation message',
      createdAt: Timestamp.now(),
    });

    await assertFails(
      getDoc(doc(
        authenticatedFirestore(otherAgent.uid),
        'conversations',
        result.conversationId,
        'messages',
        'private-message'
      ))
    );
  });

  await t.test('only the recipient can add a read receipt', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const result = await createPairConversation(agent, lo);

    const messageRef = await addDoc(
      collection(
        authenticatedFirestore(agent.uid),
        'conversations',
        result.conversationId,
        'messages'
      ),
      {
        senderUid: agent.uid,
        text: 'Receipt test message',
        createdAt: serverTimestamp(),
      }
    );

    await assertFails(
      updateDoc(
        doc(
          authenticatedFirestore(agent.uid),
          'conversations',
          result.conversationId,
          'messages',
          messageRef.id
        ),
        { readAt: serverTimestamp() }
      )
    );

    await assertSucceeds(
      updateDoc(
        doc(
          authenticatedFirestore(lo.uid),
          'conversations',
          result.conversationId,
          'messages',
          messageRef.id
        ),
        { readAt: serverTimestamp() }
      )
    );
  });

  await t.test('participants cannot delete messages under the current rules', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const result = await createPairConversation(agent, lo);

    const messageRef = doc(
      authenticatedFirestore(agent.uid),
      'conversations',
      result.conversationId,
      'messages',
      result.originalMessageId
    );

    await assertFails(deleteDoc(messageRef));
  });
});

test('read-only pair conversation access', async (t) => {
  await t.test('both participants can read history but cannot send new messages', async () => {
    const agent = await createAuthorizedIdentity('Agent');
    const lo = await createAuthorizedIdentity('Liquidity Officer');
    const result = await createPairConversation(agent, lo);

    const conversationRef = adminDb
      .collection('conversations')
      .doc(result.conversationId);

    await conversationRef.update(makeReadOnlyData(agent.uid));

    const agentDb = authenticatedFirestore(agent.uid);
    const loDb = authenticatedFirestore(lo.uid);

    await assertSucceeds(
      getDoc(doc(agentDb, 'conversations', result.conversationId))
    );

    await assertSucceeds(
      getDoc(doc(loDb, 'conversations', result.conversationId))
    );

    await assertSucceeds(
      getDoc(doc(
        agentDb,
        'conversations',
        result.conversationId,
        'messages',
        result.originalMessageId
      ))
    );

    await assertSucceeds(
      getDoc(doc(
        loDb,
        'conversations',
        result.conversationId,
        'messages',
        result.originalMessageId
      ))
    );

    await assertFails(
      addDoc(
        collection(agentDb, 'conversations', result.conversationId, 'messages'),
        {
          senderUid: agent.uid,
          text: 'This must be rejected.',
          createdAt: serverTimestamp(),
        }
      )
    );

    await assertFails(
      addDoc(
        collection(loDb, 'conversations', result.conversationId, 'messages'),
        {
          senderUid: lo.uid,
          text: 'This must also be rejected.',
          createdAt: serverTimestamp(),
        }
      )
    );
  });
});
