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
  collection,
  serverTimestamp,
  writeBatch,
  updateDoc,
  addDoc,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat-moderation';

const AGENT_UID = 'agent-test-001';
const LO_UID = 'lo-test-001';
const REQUEST_ID = 'accepted-request-001';
const REPORT_ID = 'moderation-report-001';
const ADMIN_UID = 'moderation-admin-001';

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

    await setDoc(doc(db, 'users', 'outsider-agent-001'), {
      uid: 'outsider-agent-001',
      username: 'Unrelated Agent',
      role: 'Agent',
      id: 'B12345678',
      category: 'Test',
      authorized: true,
    });

    await setDoc(doc(db, 'registrationIds', 'B12345678'), {
      uid: 'outsider-agent-001',
      role: 'Agent',
    });

    await setDoc(doc(db, 'requests', REQUEST_ID), {
      requestId: REQUEST_ID,
      agentUid: AGENT_UID,
      agentName: 'Test Agent',
      loUid: LO_UID,
      loName: 'Test Officer',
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

function adminDb() {
  return testEnv.authenticatedContext(
    ADMIN_UID,
    { admin: true },
  ).firestore();
}

async function createConversation() {
  const db = authenticatedDb(AGENT_UID);

  await assertSucceeds(
    setDoc(doc(db, 'conversations', REQUEST_ID), {
      requestId: REQUEST_ID,
      agentUid: AGENT_UID,
      loUid: LO_UID,
      participantUids: [AGENT_UID, LO_UID],
      createdAt: serverTimestamp(),
    }),
  );
}

async function createReport({
  reporterUid = AGENT_UID,
  reportedUid = LO_UID,
  messageId,
} = {}) {
  const db = authenticatedDb(reporterUid);

  const report = {
    requestId: REQUEST_ID,
    reporterUid,
    reportedUid,
    reason: 'harassment',
    description: 'Moderation test report',
    createdAt: serverTimestamp(),
    status: 'pending',
  };

  if (messageId !== undefined) {
    report.messageId = messageId;
  }

  const marker = {
    requestId: REQUEST_ID,
    agentUid: AGENT_UID,
    loUid: LO_UID,
    activeCount: 1,
    active: true,
    lastReportId: REPORT_ID,
    lastAction: 'report_created',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const batch = writeBatch(db);

  batch.set(doc(db, 'conversationReports', REPORT_ID), report);
  batch.set(doc(db, 'moderationAccess', REQUEST_ID), marker);

  return batch.commit();
}

async function createEvidenceReport({
  evidence = {},
  omitMessageId = false,
  reporterUid = AGENT_UID,
  reportedUid = LO_UID,
  reportId = REPORT_ID,
  incrementExistingMarker = false,
} = {}) {
  const db = authenticatedDb(reporterUid);
  const messageId = `evidence-${reportId}`;
  const messageText = `Original message evidence for ${reportId}.`;
  const messageCreatedAt = new Date('2026-12-13T09:00:00.000Z');

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(context.firestore(), 'conversations', REQUEST_ID,
        'messages', messageId),
      {
        senderUid: reportedUid,
        text: messageText,
        createdAt: messageCreatedAt,
      },
    );
  });

  const reporterIsAgent = reporterUid === AGENT_UID;
  const reporterName = reporterIsAgent ? 'Test Agent' : 'Test Officer';
  const reporterRole = reporterIsAgent ? 'Agent' : 'Liquidity Officer';
  const reportedName = reportedUid === AGENT_UID ? 'Test Agent' : 'Test Officer';
  const reportedRole = reportedUid === AGENT_UID ? 'Agent' : 'Liquidity Officer';

  const report = {
    requestId: REQUEST_ID,
    reporterUid,
    reportedUid,
    reason: 'harassment',
    description: 'Evidence validation test',
    createdAt: serverTimestamp(),
    status: 'pending',
    reporterName,
    reporterRole,
    reportedName,
    reportedRole,
    messageText,
    messageCreatedAt,
    ...evidence,
  };

  if (!omitMessageId) report.messageId = messageId;

  const markerRef = doc(db, 'moderationAccess', REQUEST_ID);
  const marker = {
    requestId: REQUEST_ID,
    agentUid: AGENT_UID,
    loUid: LO_UID,
    activeCount: incrementExistingMarker ? 2 : 1,
    active: true,
    lastReportId: reportId,
    lastAction: 'report_created',
    ...(incrementExistingMarker
      ? {}
      : { createdAt: serverTimestamp() }),
    updatedAt: serverTimestamp(),
  };

  const batch = writeBatch(db);
  batch.set(doc(db, 'conversationReports', reportId), report);

  if (incrementExistingMarker) {
    batch.update(markerRef, marker);
  } else {
    batch.set(markerRef, marker);
  }

  return batch.commit();
}

test('Report creation is rejected when the request is no longer accepted', async () => {
  await createConversation();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(
      doc(context.firestore(), 'requests', REQUEST_ID),
      { status: 'declined' },
    );
  });

  await assertFails(createReport());
});

test('Authorized Agent can create a report and its access marker atomically', async () => {
  await createConversation();

  await assertSucceeds(createReport());

  const db = adminDb();

  await assertSucceeds(
    getDoc(doc(db, 'conversationReports', REPORT_ID)),
  );
});

test('Authorized Liquidity Officer can report the assigned Agent', async () => {
  await createConversation();

  await assertSucceeds(
    createReport({
      reporterUid: LO_UID,
      reportedUid: AGENT_UID,
    }),
  );
});



test('Agent and Liquidity Officer can read their own moderation marker only', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const agentDb = authenticatedDb(AGENT_UID);
  const loDb = authenticatedDb(LO_UID);
  const outsiderDb = authenticatedDb(OUTSIDER_UID);

  await assertSucceeds(
    getDoc(doc(agentDb, 'moderationAccess', REQUEST_ID)),
  );
  await assertSucceeds(
    getDoc(doc(loDb, 'moderationAccess', REQUEST_ID)),
  );
  await assertFails(
    getDoc(doc(outsiderDb, 'moderationAccess', REQUEST_ID)),
  );
});

test('Participants cannot read report documents; admin can', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const agentDb = authenticatedDb(AGENT_UID);
  const loDb = authenticatedDb(LO_UID);
  const dbAdmin = adminDb();

  await assertFails(
    getDoc(doc(agentDb, 'conversationReports', REPORT_ID)),
  );
  await assertFails(
    getDoc(doc(loDb, 'conversationReports', REPORT_ID)),
  );
  await assertSucceeds(
    getDoc(doc(dbAdmin, 'conversationReports', REPORT_ID)),
  );
});

test('Revoked Agent cannot create a moderation report', async () => {
  await createConversation();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(
      doc(context.firestore(), 'users', AGENT_UID),
      { authorized: false },
    );
  });

  await assertFails(createReport());
});

test('Reporter cannot attach a message sent by the reporter as evidence against the other participant', async () => {
  await createConversation();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(
        context.firestore(),
        'conversations',
        REQUEST_ID,
        'messages',
        'wrong-sender-message',
      ),
      {
        senderUid: AGENT_UID,
        text: 'Test message',
        createdAt: new Date(),
      },
    );
  });

  await assertFails(
    createReport({ messageId: 'wrong-sender-message' }),
  );
});

test('Valid message evidence and trusted profile snapshots are accepted', async () => {
  await createConversation();
  await assertSucceeds(createEvidenceReport());
});

test('Reported name uses the protected request snapshot after a profile username change', async () => {
  await createConversation();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(
      doc(context.firestore(), 'users', LO_UID),
      { username: 'Updated Officer Name' },
    );
  });

  // The report must retain the name recorded when the request was created.
  await assertSucceeds(createEvidenceReport());
});

test('Agents cannot read another participant or another Agent private profile', async () => {
  const agentDb = authenticatedDb(AGENT_UID);
  const outsiderDb = authenticatedDb(OUTSIDER_UID);

  await assertFails(getDoc(doc(agentDb, 'users', LO_UID)));
  await assertFails(getDoc(doc(outsiderDb, 'users', AGENT_UID)));
  await assertSucceeds(getDoc(doc(agentDb, 'users', AGENT_UID)));
});

test('Forged message text or participant identity snapshots are rejected', async () => {
  await createConversation();

  await assertFails(
    createEvidenceReport({
      evidence: { messageText: 'A forged message' },
    }),
  );

  await assertFails(
    createEvidenceReport({
      evidence: { reporterName: 'A different person' },
    }),
  );

  await assertFails(
    createEvidenceReport({
      evidence: { reportedRole: 'Agent' },
    }),
  );
});

test('Authorized Liquidity Officer can submit exact Agent message evidence', async () => {
  await createConversation();

  await assertSucceeds(createEvidenceReport({
    reporterUid: LO_UID,
    reportedUid: AGENT_UID,
    reportId: 'lo-evidence-report-001',
  }));

  const admin = adminDb();
  const snapshot = await getDoc(
    doc(admin, 'conversationReports', 'lo-evidence-report-001'),
  );

  assert.equal(snapshot.data().reporterUid, LO_UID);
  assert.equal(snapshot.data().reportedUid, AGENT_UID);
  assert.equal(snapshot.data().reporterRole, 'Liquidity Officer');
  assert.equal(snapshot.data().reportedRole, 'Agent');
  assert.equal(snapshot.data().reportedName, 'Test Agent');
  assert.equal(
    snapshot.data().messageText,
    'Original message evidence for lo-evidence-report-001.',
  );
});

test('Second evidence-backed report increments the existing marker', async () => {
  await createConversation();

  await assertSucceeds(createEvidenceReport());

  await assertSucceeds(createEvidenceReport({
    reportId: 'evidence-report-002',
    incrementExistingMarker: true,
  }));

  const admin = adminDb();
  const marker = await getDoc(
    doc(admin, 'moderationAccess', REQUEST_ID),
  );

  assert.equal(marker.data().activeCount, 2);
  assert.equal(marker.data().active, true);
  assert.equal(marker.data().lastReportId, 'evidence-report-002');
  assert.equal(marker.data().lastAction, 'report_created');
});

test('Evidence fields without a message ID are rejected', async () => {
  await createConversation();

  await assertFails(
    createEvidenceReport({ omitMessageId: true }),
  );
});

test('Admin can read conversation and messages while a report is active, but cannot send messages', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(
      doc(
        context.firestore(),
        'conversations',
        REQUEST_ID,
        'messages',
        'moderation-test-message',
      ),
      {
        senderUid: LO_UID,
        text: 'Existing message for moderation review',
        createdAt: new Date(),
      },
    );
  });

  const db = adminDb();

  await assertSucceeds(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );

  await assertSucceeds(
    getDocs(
      collection(db, 'conversations', REQUEST_ID, 'messages'),
    ),
  );

  await assertFails(
    addDoc(
      collection(db, 'conversations', REQUEST_ID, 'messages'),
      {
        senderUid: ADMIN_UID,
        text: 'Admin must not send chat messages',
        createdAt: serverTimestamp(),
      },
    ),
  );
});

test('Admin can close the final report and moderation conversation access then ends', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = adminDb();
  const batch = writeBatch(db);

  batch.update(doc(db, 'conversationReports', REPORT_ID), {
    status: 'resolved',
    reviewedBy: ADMIN_UID,
    reviewedAt: serverTimestamp(),
    resolution: 'Reviewed in emulator test',
  });

  batch.update(doc(db, 'moderationAccess', REQUEST_ID), {
    activeCount: 0,
    active: false,
    lastReportId: REPORT_ID,
    lastAction: 'report_closed',
    updatedAt: serverTimestamp(),
  });

  await assertSucceeds(batch.commit());

  await assertSucceeds(
    getDoc(doc(db, 'conversationReports', REPORT_ID)),
  );

  await assertFails(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );

  await assertFails(
    getDocs(
      collection(db, 'conversations', REQUEST_ID, 'messages'),
    ),
  );
});


const SECOND_REPORT_ID = 'moderation-report-002';
const OUTSIDER_UID = 'outsider-agent-001';

async function createSecondReport() {
  const db = authenticatedDb(AGENT_UID);
  const batch = writeBatch(db);

  batch.set(doc(db, 'conversationReports', SECOND_REPORT_ID), {
    requestId: REQUEST_ID,
    reporterUid: AGENT_UID,
    reportedUid: LO_UID,
    reason: 'spam',
    description: 'Second moderation test report',
    createdAt: serverTimestamp(),
    status: 'pending',
  });

  batch.update(doc(db, 'moderationAccess', REQUEST_ID), {
    activeCount: 2,
    active: true,
    lastReportId: SECOND_REPORT_ID,
    lastAction: 'report_created',
    updatedAt: serverTimestamp(),
  });

  return batch.commit();
}

async function closeReport(reportId, currentCount) {
  const db = adminDb();
  const batch = writeBatch(db);

  batch.update(doc(db, 'conversationReports', reportId), {
    status: 'resolved',
    reviewedBy: ADMIN_UID,
    reviewedAt: serverTimestamp(),
    resolution: 'Reviewed in emulator test',
  });

  batch.update(doc(db, 'moderationAccess', REQUEST_ID), {
    activeCount: currentCount - 1,
    active: currentCount - 1 > 0,
    lastReportId: reportId,
    lastAction: 'report_closed',
    updatedAt: serverTimestamp(),
  });

  return batch.commit();
}

test('Two reports keep admin access until both reports are closed', async () => {
  await createConversation();
  await assertSucceeds(createReport());
  await assertSucceeds(createSecondReport());

  const db = adminDb();

  await assertSucceeds(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );

  await assertSucceeds(closeReport(REPORT_ID, 2));

  await assertSucceeds(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );

  await assertSucceeds(closeReport(SECOND_REPORT_ID, 1));

  await assertFails(
    getDoc(doc(db, 'conversations', REQUEST_ID)),
  );
});

test('Unrelated authorized Agent cannot report participants in another conversation', async () => {
  await createConversation();

  await assertFails(
    createReport({
      reporterUid: OUTSIDER_UID,
      reportedUid: LO_UID,
    }),
  );
});

test('Unauthorized Liquidity Officer cannot create a report', async () => {
  await createConversation();

  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(
      doc(context.firestore(), 'users', LO_UID),
      { authorized: false },
    );
  });

  await assertFails(
    createReport({
      reporterUid: LO_UID,
      reportedUid: AGENT_UID,
    }),
  );
});

test('Ordinary Agent cannot alter the moderation counter', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = authenticatedDb(AGENT_UID);

  await assertFails(
    updateDoc(doc(db, 'moderationAccess', REQUEST_ID), {
      activeCount: 50,
    }),
  );
});

test('Admin cannot arbitrarily increase the moderation counter', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = adminDb();

  await assertFails(
    updateDoc(doc(db, 'moderationAccess', REQUEST_ID), {
      activeCount: 50,
    }),
  );
});

test('Ordinary user cannot change the conversation identities in a marker', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = authenticatedDb(AGENT_UID);

  await assertFails(
    updateDoc(doc(db, 'moderationAccess', REQUEST_ID), {
      agentUid: OUTSIDER_UID,
    }),
  );
});

test('Non-admin cannot review or resolve a report', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = authenticatedDb(AGENT_UID);

  await assertFails(
    updateDoc(doc(db, 'conversationReports', REPORT_ID), {
      status: 'resolved',
      reviewedBy: AGENT_UID,
      reviewedAt: serverTimestamp(),
      resolution: 'Unauthorized review attempt',
    }),
  );
});

test('Admin cannot change the original reporter identity', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = adminDb();

  await assertFails(
    updateDoc(doc(db, 'conversationReports', REPORT_ID), {
      reporterUid: OUTSIDER_UID,
    }),
  );
});

test('Admin cannot resolve a report without updating its access marker', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = adminDb();

  await assertFails(
    updateDoc(doc(db, 'conversationReports', REPORT_ID), {
      status: 'resolved',
      reviewedBy: ADMIN_UID,
      reviewedAt: serverTimestamp(),
      resolution: 'Attempt to bypass marker update',
    }),
  );
});

test('Admin cannot reopen a resolved report', async () => {
  await createConversation();
  await assertSucceeds(createReport());
  await assertSucceeds(closeReport(REPORT_ID, 1));

  const db = adminDb();

  await assertFails(
    updateDoc(doc(db, 'conversationReports', REPORT_ID), {
      status: 'pending',
    }),
  );
});

test('Admin cannot list all conversations for moderation', async () => {
  await createConversation();
  await assertSucceeds(createReport());

  const db = adminDb();

  await assertFails(
    getDocs(collection(db, 'conversations')),
  );
});
