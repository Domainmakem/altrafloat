'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const { initializeTestEnvironment } =
  require('@firebase/rules-unit-testing');

const {
  doc,
  collection,
  getDoc,
  getDocs,
  setDoc,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-altrafloat-moderation';
const AUTH_HOST = 'http://127.0.0.1:9099';
const PASSWORD = 'AltraFloatTest!2026';
const REQUEST_ID = 'accepted-request-001';

const accounts = {
  agent: {
    email: 'agent-report-test@example.test',
    username: 'Integration Test Agent',
    role: 'Agent',
    id: 'A12345678',
  },
  lo: {
    email: 'officer-report-test@example.test',
    username: 'Integration Test Officer',
    role: 'Liquidity Officer',
    id: 'S0123456',
  },
  outsider: {
    email: 'outsider-report-test@example.test',
    username: 'Unrelated Test Agent',
    role: 'Agent',
    id: 'B12345678',
  },
};

const messages = {
  agentReport: {
    id: 'message-agent-report',
    sender: 'lo',
    text: 'Original Liquidity Officer message for Agent report.',
    date: new Date('2026-12-13T10:00:00.000Z'),
  },
  loReport: {
    id: 'message-lo-report',
    sender: 'agent',
    text: 'Original Agent message for Liquidity Officer report.',
    date: new Date('2026-12-13T10:05:00.000Z'),
  },
};

async function authPost(pathname, body) {
  const response = await fetch(`${AUTH_HOST}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();

  if (!response.ok) {
    throw new Error(`Auth emulator: ${JSON.stringify(result)}`);
  }
  return result;
}

async function createEnvironment() {
  const rules = fs.readFileSync(
    path.join(__dirname, '..', 'firestore.rules'),
    'utf8',
  );

  return initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules,
    },
  });
}

async function seed() {
  const reset = await fetch(
    `${AUTH_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`,
    { method: 'DELETE' },
  );

  if (!reset.ok) {
    throw new Error(`Auth reset failed: ${reset.status}`);
  }

  const uids = {};

  for (const [key, account] of Object.entries(accounts)) {
    const result = await authPost(
      '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key',
      {
        email: account.email,
        password: PASSWORD,
        returnSecureToken: true,
      },
    );
    uids[key] = result.localId;
  }

  const env = await createEnvironment();

  try {
    await env.clearFirestore();

    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();

      for (const [key, account] of Object.entries(accounts)) {
        await setDoc(doc(db, 'users', uids[key]), {
          uid: uids[key],
          username: account.username,
          role: account.role,
          id: account.id,
          authorized: true,
        });

        await setDoc(doc(db, 'registrationIds', account.id), {
          uid: uids[key],
          role: account.role,
        });
      }

      await setDoc(doc(db, 'requests', REQUEST_ID), {
        agentUid: uids.agent,
        agentName: accounts.agent.username,
        loUid: uids.lo,
        loName: accounts.lo.username,
        status: 'accepted',
      });

      await setDoc(doc(db, 'conversations', REQUEST_ID), {
        requestId: REQUEST_ID,
        agentUid: uids.agent,
        loUid: uids.lo,
        participantUids: [uids.agent, uids.lo],
        createdAt: new Date('2026-12-13T09:00:00.000Z'),
      });

      for (const message of Object.values(messages)) {
        await setDoc(
          doc(db, 'conversations', REQUEST_ID, 'messages', message.id),
          {
            senderUid: uids[message.sender],
            text: message.text,
            createdAt: message.date,
          },
        );
      }
    });
  } finally {
    await env.cleanup();
  }

  console.log('Seed complete. Test accounts and original messages are ready.');
}

async function verify() {
  const env = await createEnvironment();

  try {
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      const requestSnapshot = await getDoc(
        doc(db, 'requests', REQUEST_ID),
      );

      assert.ok(requestSnapshot.exists(), 'Seed request is missing.');
      const requestData = requestSnapshot.data();

      const snapshot = await getDocs(collection(db, 'conversationReports'));

      assert.equal(snapshot.size, 2, 'Expected exactly two reports.');

      const reports = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));

      const agentReport = reports.find(
        (item) => item.messageId === messages.agentReport.id,
      );
      const loReport = reports.find(
        (item) => item.messageId === messages.loReport.id,
      );

      assert.ok(agentReport, 'Agent report was not found.');
      assert.ok(loReport, 'Liquidity Officer report was not found.');

      assert.equal(agentReport.reporterUid, requestData.agentUid);
      assert.equal(agentReport.reportedUid, requestData.loUid);
      assert.equal(agentReport.reporterRole, 'Agent');
      assert.equal(agentReport.reportedRole, 'Liquidity Officer');
      assert.equal(agentReport.reporterName, accounts.agent.username);
      assert.equal(agentReport.reportedName, accounts.lo.username);
      assert.equal(agentReport.messageText, messages.agentReport.text);
      assert.equal(
        agentReport.messageCreatedAt.toMillis(),
        messages.agentReport.date.getTime(),
      );

      assert.equal(loReport.reporterUid, requestData.loUid);
      assert.equal(loReport.reportedUid, requestData.agentUid);
      assert.equal(loReport.reporterRole, 'Liquidity Officer');
      assert.equal(loReport.reportedRole, 'Agent');
      assert.equal(loReport.reporterName, accounts.lo.username);
      assert.equal(loReport.reportedName, accounts.agent.username);
      assert.equal(loReport.messageText, messages.loReport.text);
      assert.equal(
        loReport.messageCreatedAt.toMillis(),
        messages.loReport.date.getTime(),
      );

      for (const report of reports) {
        assert.equal(report.requestId, REQUEST_ID);
        assert.equal(report.status, 'pending');
      }

      const marker = await getDocs(
        collection(db, 'moderationAccess'),
      );

      assert.equal(marker.size, 1, 'Expected one moderation marker.');

      const markerData = marker.docs[0].data();
      assert.equal(markerData.activeCount, 2);
      assert.equal(markerData.active, true);
      assert.equal(markerData.lastAction, 'report_created');
      assert.ok(reports.some((item) =>
        item.id === markerData.lastReportId
      ));

      console.log('PASS: Both roles submitted reports.');
      console.log('PASS: Exact original message text and timestamps preserved.');
      console.log('PASS: One marker has activeCount 2.');
    });
  } finally {
    await env.cleanup();
  }
}

async function main() {
  const mode = process.argv[2];

  if (mode === 'seed') {
    await seed();
  } else if (mode === 'verify') {
    await verify();
  } else {
    throw new Error('Usage: node chat-report-integration-setup.js seed|verify');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
