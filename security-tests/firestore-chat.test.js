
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
  setDoc,
  collection,
  addDoc,
  serverTimestamp,
  deleteDoc,
  writeBatch,
  updateDoc,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat';

const AGENT_UID = 'agent-test-001';
const LO_UID = 'lo-test-001';
const OTHER_AGENT_UID = 'agent-test-002';
const OTHER_LO_UID = 'lo-test-002';

const REQUEST_ID = 'accepted-request-001';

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
      username: 'Test Agent',
      role: 'Agent',
      id: 'A12345678',
      category: 'Test',
      authorized: true,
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
    });

    await setDoc(doc(db, 'registrationIds', 'S0123456'), {
      uid: LO_UID,
      role: 'Liquidity Officer',
    });

    await setDoc(doc(db, 'users', OTHER_AGENT_UID), {
      uid: OTHER_AGENT_UID,
      username: 'Other Agent',
      role: 'Agent',
      id: 'B12345678',
      category: 'Test',
      authorized: true,
    });

    await setDoc(doc(db, 'registrationIds', 'B12345678'), {
      uid: OTHER_AGENT_UID,
      role: 'Agent',
    });

    await setDoc(doc(db, 'users', OTHER_LO_UID), {
      uid: OTHER_LO_UID,
      username: 'Other Officer',
      role: 'Liquidity Officer',
      id: 'S0123457',
      category: 'Test',
      authorized: true,
    });

    await setDoc(doc(db, 'registrationIds', 'S0123457'), {
      uid: OTHER_LO_UID,
      role: 'Liquidity Officer',
    });

    await setDoc(doc(db, 'requests', REQUEST_ID), {
      agentUid: AGENT_UID,
      loUid: LO_UID,
      status: 'accepted',
    });
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

function authenticatedDb(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

function conversationData() {
  return {
    requestId: REQUEST_ID,
    agentUid: AGENT_UID,
    loUid: LO_UID,
    participantUids: [AGENT_UID, LO_UID],
    createdAt: serverTimestamp(),
  };
}

async function createConversation(uid = AGENT_UID) {
  const db = authenticatedDb(uid);

  await assertSucceeds(
    setDoc(
      doc(db, 'conversations', REQUEST_ID),
      conversationData(),
    ),
  );
}

test('Assigned Agent can check a missing conversation for an accepted request', async () => {
  const db = authenticatedDb(AGENT_UID);

  await assertSucceeds(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );
});

test('Assigned Liquidity Officer can check a missing conversation for an accepted request', async () => {
  const db = authenticatedDb(LO_UID);

  await assertSucceeds(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );
});

test('An unrelated Agent cannot check a missing conversation', async () => {
  const db = authenticatedDb(OTHER_AGENT_UID);

  await assertFails(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );
});

test('An unrelated authorized Liquidity Officer cannot check a missing conversation', async () => {
  const db = authenticatedDb(OTHER_LO_UID);

  await assertFails(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );
});

test('Agent can create a conversation for an accepted request', async () => {
  await createConversation(AGENT_UID);
});

test('Liquidity Officer can create a conversation for an accepted request', async () => {
  await createConversation(LO_UID);
});

test('Both participants can read an existing conversation', async () => {
  await createConversation();

  await assertSucceeds(
    getDoc(doc(authenticatedDb(AGENT_UID), 'conversations', REQUEST_ID)),
  );

  await assertSucceeds(
    getDoc(doc(authenticatedDb(LO_UID), 'conversations', REQUEST_ID)),
  );
});

test('An unrelated Agent cannot create a conversation', async () => {
  const db = authenticatedDb(OTHER_AGENT_UID);

  await assertFails(
    setDoc(
      doc(db, 'conversations', REQUEST_ID),
      conversationData(),
    ),
  );
});

test('An unrelated Agent cannot read an existing conversation', async () => {
  await createConversation();

  await assertFails(
    getDoc(
      doc(authenticatedDb(OTHER_AGENT_UID), 'conversations', REQUEST_ID),
    ),
  );
});

test('Participants cannot check a missing conversation while the request is pending', async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(context.firestore(), 'requests', REQUEST_ID),
      {
        agentUid: AGENT_UID,
        loUid: LO_UID,
        status: 'pending',
      },
    );
  });

  await assertFails(
    getDoc(doc(authenticatedDb(AGENT_UID), 'conversations', REQUEST_ID)),
  );

  await assertFails(
    getDoc(doc(authenticatedDb(LO_UID), 'conversations', REQUEST_ID)),
  );
});

test('A conversation cannot be created while its request is pending', async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(context.firestore(), 'requests', REQUEST_ID),
      {
        agentUid: AGENT_UID,
        loUid: LO_UID,
        status: 'pending',
      },
    );
  });

  await assertFails(
    setDoc(
      doc(authenticatedDb(LO_UID), 'conversations', REQUEST_ID),
      conversationData(),
    ),
  );
});

test('A participant can send a message in an existing conversation', async () => {
  await createConversation();

  const db = authenticatedDb(AGENT_UID);

  await assertSucceeds(
    addDoc(collection(db, 'conversations', REQUEST_ID, 'messages'), {
      senderUid: AGENT_UID,
      text: 'Test message',
      createdAt: serverTimestamp(),
    }),
  );
});

test('An unrelated Agent cannot read conversation messages', async () => {
  await createConversation();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.firestore();

    await setDoc(
      doc(
        adminDb,
        'conversations',
        REQUEST_ID,
        'messages',
        'message-1',
      ),
      {
        senderUid: AGENT_UID,
        text: 'Test message',
        createdAt: new Date(),
      },
    );
  });

  await assertFails(
    getDoc(
      doc(
        authenticatedDb(OTHER_AGENT_UID),
        'conversations',
        REQUEST_ID,
        'messages',
        'message-1',
      ),
    ),
  );
});

test('A participant cannot delete a message under the current rules', async () => {
  await createConversation();

  const messageRef = doc(
    authenticatedDb(AGENT_UID),
    'conversations',
    REQUEST_ID,
    'messages',
    'message-1',
  );

  await assertSucceeds(
    setDoc(messageRef, {
      senderUid: AGENT_UID,
      text: 'Test message',
      createdAt: serverTimestamp(),
    }),
  );

  await assertFails(deleteDoc(messageRef));
});


async function createMessageAndNotification(senderUid, recipientUid) {
  const db = authenticatedDb(senderUid);
  const batch = writeBatch(db);

  batch.set(
    doc(db, 'conversations', REQUEST_ID, 'messages', 'notification-test-message'),
    {
      senderUid,
      text: 'Test chat message',
      createdAt: serverTimestamp(),
    },
  );

  batch.set(doc(db, 'notifications', 'notification-test-entry'), {
    recipientUid,
    senderUid,
    eventType: 'chat_message',
    requestId: REQUEST_ID,
    messageId: 'notification-test-message',
    title: 'New message',
    body: 'You have received a new chat message.',
    createdAt: serverTimestamp(),
    isRead: false,
  });

  return batch.commit();
}

test('Agent message and notification are created atomically', async () => {
  await createConversation();

  await assertSucceeds(
    createMessageAndNotification(AGENT_UID, LO_UID),
  );

  const recipientDb = authenticatedDb(LO_UID);
  await assertSucceeds(
    getDoc(doc(recipientDb, 'notifications', 'notification-test-entry')),
  );
});

test('Liquidity Officer message and notification are created atomically', async () => {
  await createConversation();

  await assertSucceeds(
    createMessageAndNotification(LO_UID, AGENT_UID),
  );

  const recipientDb = authenticatedDb(AGENT_UID);
  await assertSucceeds(
    getDoc(doc(recipientDb, 'notifications', 'notification-test-entry')),
  );
});

test('An unrelated Agent cannot create a chat notification', async () => {
  await createConversation();

  await assertFails(
    createMessageAndNotification(OTHER_AGENT_UID, LO_UID),
  );
});

test('A chat notification cannot be created without its matching message', async () => {
  await createConversation();

  const db = authenticatedDb(AGENT_UID);
  const batch = writeBatch(db);

  batch.set(doc(db, 'notifications', 'notification-without-message'), {
    recipientUid: LO_UID,
    senderUid: AGENT_UID,
    eventType: 'chat_message',
    requestId: REQUEST_ID,
    messageId: 'missing-message',
    title: 'New message',
    body: 'You have received a new chat message.',
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertFails(batch.commit());
});

test('Only the notification recipient can mark it as read', async () => {
  await createConversation();
  await assertSucceeds(
    createMessageAndNotification(AGENT_UID, LO_UID),
  );

  const notificationId = 'notification-test-entry';

  await assertFails(
    updateDoc(
      doc(authenticatedDb(AGENT_UID), 'notifications', notificationId),
      {
        isRead: true,
        readAt: serverTimestamp(),
      },
    ),
  );

  await assertSucceeds(
    updateDoc(
      doc(authenticatedDb(LO_UID), 'notifications', notificationId),
      {
        isRead: true,
        readAt: serverTimestamp(),
      },
    ),
  );
});

const REQUEST_NOTIFICATION_BODY = {
  request_created: 'You have received a new request from Test Agent.',
  request_accepted: 'Your request has been accepted.',
  request_declined: 'Your request has been declined.',
  request_cancelled: 'A pending request has been cancelled.',
};

async function seedPendingRequest(requestId) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'requests', requestId), {
      agentUid: AGENT_UID,
      loUid: LO_UID,
      status: 'pending',
    });
  });
}

async function testRequestStatusNotification({
  requestId,
  senderUid,
  recipientUid,
  eventType,
  title,
  status,
}) {
  await seedPendingRequest(requestId);

  const db = authenticatedDb(senderUid);
  const batch = writeBatch(db);

  batch.update(doc(db, 'requests', requestId), {
    status,
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'notifications', `${requestId}-notification`), {
    recipientUid,
    senderUid,
    eventType,
    requestId,
    title,
    body: REQUEST_NOTIFICATION_BODY[eventType],
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertSucceeds(batch.commit());

  await assertSucceeds(
    getDoc(doc(authenticatedDb(recipientUid), 'notifications', `${requestId}-notification`)),
  );
}

test('Agent creates a request and notifies the Liquidity Officer atomically', async () => {
  const requestId = 'notification-request-created';

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'loAvailability', LO_UID), {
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

  const db = authenticatedDb(AGENT_UID);
  const batch = writeBatch(db);

  batch.set(doc(db, 'requests', requestId), {
    agentUid: AGENT_UID,
    agentName: 'Test Agent',
    agentId: 'A12345678',
    loUid: LO_UID,
    loName: 'Test Officer',
    loId: 'S0123456',
    type: 'Cash Request',
    amount: '100',
    message: 'Test request',
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'notifications', `${requestId}-notification`), {
    recipientUid: LO_UID,
    senderUid: AGENT_UID,
    eventType: 'request_created',
    requestId,
    title: 'New request',
    body: REQUEST_NOTIFICATION_BODY.request_created,
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertSucceeds(batch.commit());

  await assertSucceeds(
    getDoc(doc(authenticatedDb(LO_UID), 'notifications', `${requestId}-notification`)),
  );
});

test('Liquidity Officer accepts a request and notifies the Agent atomically', async () => {
  await testRequestStatusNotification({
    requestId: 'notification-request-accepted',
    senderUid: LO_UID,
    recipientUid: AGENT_UID,
    eventType: 'request_accepted',
    title: 'Request accepted',
    status: 'accepted',
  });
});

test('Liquidity Officer declines a request and notifies the Agent atomically', async () => {
  const requestId = 'notification-request-declined';
  await seedPendingRequest(requestId);

  const db = authenticatedDb(LO_UID);
  const batch = writeBatch(db);

  batch.update(doc(db, 'requests', requestId), {
    status: 'declined',
    declineReason: 'Unable to process this request.',
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'notifications', `${requestId}-notification`), {
    recipientUid: AGENT_UID,
    senderUid: LO_UID,
    eventType: 'request_declined',
    requestId,
    title: 'Request declined',
    body: REQUEST_NOTIFICATION_BODY.request_declined,
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertSucceeds(batch.commit());

  await assertSucceeds(
    getDoc(doc(authenticatedDb(AGENT_UID), 'notifications', `${requestId}-notification`)),
  );
});

test('Agent cancels a pending request and notifies the Liquidity Officer atomically', async () => {
  await testRequestStatusNotification({
    requestId: 'notification-request-cancelled',
    senderUid: AGENT_UID,
    recipientUid: LO_UID,
    eventType: 'request_cancelled',
    title: 'Request cancelled',
    status: 'cancelled',
  });
});

test('An unrelated Agent cannot cancel another Agent request or notify its Officer', async () => {
  const requestId = 'negative-unrelated-agent-request';
  await seedPendingRequest(requestId);

  const db = authenticatedDb(OTHER_AGENT_UID);
  const batch = writeBatch(db);

  batch.update(doc(db, 'requests', requestId), {
    status: 'cancelled',
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'notifications', `${requestId}-notification`), {
    recipientUid: LO_UID,
    senderUid: OTHER_AGENT_UID,
    eventType: 'request_cancelled',
    requestId,
    title: 'Request cancelled',
    body: REQUEST_NOTIFICATION_BODY.request_cancelled,
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertFails(batch.commit());
});

test('A request notification cannot be sent to the wrong Agent', async () => {
  const requestId = 'negative-wrong-recipient';
  await seedPendingRequest(requestId);

  const db = authenticatedDb(LO_UID);
  const batch = writeBatch(db);

  batch.update(doc(db, 'requests', requestId), {
    status: 'accepted',
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'notifications', `${requestId}-notification`), {
    recipientUid: OTHER_AGENT_UID,
    senderUid: LO_UID,
    eventType: 'request_accepted',
    requestId,
    title: 'Request accepted',
    body: REQUEST_NOTIFICATION_BODY.request_accepted,
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertFails(batch.commit());
});

test('A request notification cannot be created without its request', async () => {
  const requestId = 'negative-missing-request';
  const db = authenticatedDb(AGENT_UID);
  const batch = writeBatch(db);

  batch.set(doc(db, 'notifications', `${requestId}-notification`), {
    recipientUid: LO_UID,
    senderUid: AGENT_UID,
    eventType: 'request_created',
    requestId,
    title: 'New request',
    body: REQUEST_NOTIFICATION_BODY.request_created,
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertFails(batch.commit());
});

test('An acceptance notification cannot be created without accepting the request', async () => {
  const requestId = 'negative-no-status-change';
  await seedPendingRequest(requestId);

  const db = authenticatedDb(LO_UID);
  const batch = writeBatch(db);

  batch.set(doc(db, 'notifications', `${requestId}-notification`), {
    recipientUid: AGENT_UID,
    senderUid: LO_UID,
    eventType: 'request_accepted',
    requestId,
    title: 'Request accepted',
    body: REQUEST_NOTIFICATION_BODY.request_accepted,
    createdAt: serverTimestamp(),
    isRead: false,
  });

  await assertFails(batch.commit());
});

test('A pending Agent cannot check a conversation for an accepted request', async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(
      doc(context.firestore(), 'users', AGENT_UID),
      { authorized: false },
    );
  });

  await assertFails(
    getDoc(doc(authenticatedDb(AGENT_UID), 'conversations', REQUEST_ID)),
  );
});
