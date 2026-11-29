
"use strict";

const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");

const {
  doc,
  getDoc,
  setDoc,
  Timestamp: ClientTimestamp,
  serverTimestamp,
} = require("firebase/firestore");

// Firebase Admin is installed with the Functions dependencies.
const admin = require("../functions/node_modules/firebase-admin");
const {
  getFirestore,
  FieldValue,
  Timestamp,
  FieldPath,
} = require(require.resolve("firebase-admin/firestore", {
  paths: [path.resolve(__dirname, "../functions")],
}));


const {
  createAccountLifecycleCore,
} = require("../functions/account-lifecycle-core");

const PROJECT_ID = "demo-altrafloat";

let adminApp;
let adminDb;
let rulesEnvironment;
let lifecycleCore;
let identityCounter = 0;

function makeLogger() {
  return {
    info() {},
    error() {},
  };
}

function makeConversationData(agentUid, loUid, extra = {}) {
  const now = Timestamp.now();

  return {
    agentUid,
    loUid,
    participantUids: [agentUid, loUid],
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

async function createConversation(agentUid, loUid, extra = {}) {
  const conversationRef = adminDb
    .collection("conversations")
    .doc(randomUUID().replace(/-/g, ""));

  await conversationRef.set(
    makeConversationData(agentUid, loUid, extra)
  );

  return conversationRef;
}

async function createAuthorizedIdentity(role) {
  identityCounter += 1;

  const uid = `lifecycle-test-${role.replace(/\s/g, "-")}-${randomUUID()}`;

  const numericId = String(identityCounter).padStart(6, "0");

  const registrationId =
    role === "Agent"
      ? `G7${numericId}`
      : `S0${numericId}`;

  const profile = {
    uid,
    username: `Test ${role} ${identityCounter}`,
    email: `${uid}@example.test`,
    role,
    id: registrationId,
    category: "Test",
    authorized: true,
  };

  await adminDb.collection("users").doc(uid).set(profile);

  await adminDb
    .collection("registrationIds")
    .doc(registrationId)
    .set({
      uid,
      role,
      createdAt: Timestamp.now(),
    });

  return {
    uid,
    role,
    registrationId,
  };
}

function authenticatedFirestore(uid) {
  return rulesEnvironment
    .authenticatedContext(uid)
    .firestore();
}

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "Firestore Emulator is not running. Use npm run test:emulator."
    );
  }

  adminApp = admin.initializeApp(
    { projectId: PROJECT_ID },
    `account-lifecycle-tests-${process.pid}`
  );

  adminDb = getFirestore(adminApp);

  const rulesPath = path.join(__dirname, "../firestore.rules");

  const rules = readFileSync(rulesPath, "utf8");

  rulesEnvironment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
    },
  });

  lifecycleCore = createAccountLifecycleCore({
    db: adminDb,
    FieldValue,
    Timestamp,
    FieldPath,
    pageSize: 2,
    logger: makeLogger(),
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

test("account lifecycle core", async (t) => {
  await t.test(
    "adds six calendar months and handles month-end dates",
    async () => {
      const startingDate = new Date(
        Date.UTC(2026, 7, 31, 12, 0, 0)
      );

      const startingTimestamp =
        Timestamp.fromDate(startingDate);

      const result =
        lifecycleCore.addSixCalendarMonths(startingTimestamp);

      const expectedDate = new Date(
        Date.UTC(2027, 1, 28, 12, 0, 0)
      );

      assert.equal(
        result.toMillis(),
        expectedDate.getTime()
      );
    }
  );

  await t.test(
    "deleting an Agent makes every matching conversation read-only",
    async () => {
      const agent = await createAuthorizedIdentity("Agent");
      const loOne = await createAuthorizedIdentity("Liquidity Officer");
      const loTwo = await createAuthorizedIdentity("Liquidity Officer");
      const unrelatedAgent =
        await createAuthorizedIdentity("Agent");

      const firstConversation = await createConversation(
        agent.uid,
        loOne.uid
      );

      const secondConversation = await createConversation(
        agent.uid,
        loTwo.uid
      );

      const unrelatedConversation = await createConversation(
        unrelatedAgent.uid,
        loOne.uid
      );

      const result = await lifecycleCore.handleAccountDeleted({
        uid: agent.uid,
      });

      assert.equal(result.agentConversations, 2);
      assert.equal(result.loConversations, 0);

      const firstSnapshot = await firstConversation.get();
      const secondSnapshot = await secondConversation.get();
      const unrelatedSnapshot =
        await unrelatedConversation.get();

      assert.equal(firstSnapshot.data().status, "readOnly");
      assert.equal(secondSnapshot.data().status, "readOnly");

      assert.equal(
        unrelatedSnapshot.data().status ?? "active",
        "active"
      );

      assert.ok(firstSnapshot.data().deleteAfter instanceof Timestamp);
      assert.ok(
        firstSnapshot.data().retentionStartedAt instanceof Timestamp
      );
    }
  );

  await t.test(
    "deleting a Liquidity Officer makes matching conversations read-only",
    async () => {
      const agent = await createAuthorizedIdentity("Agent");
      const lo = await createAuthorizedIdentity("Liquidity Officer");

      const conversation = await createConversation(
        agent.uid,
        lo.uid
      );

      const result = await lifecycleCore.handleAccountDeleted({
        uid: lo.uid,
      });

      assert.equal(result.agentConversations, 0);
      assert.equal(result.loConversations, 1);

      const snapshot = await conversation.get();

      assert.equal(snapshot.data().status, "readOnly");
      assert.ok(
        snapshot.data().deletedParticipantUids.includes(lo.uid)
      );
    }
  );

  await t.test(
    "deleting the second participant preserves the original retention deadline",
    async () => {
      const agent = await createAuthorizedIdentity("Agent");
      const lo = await createAuthorizedIdentity("Liquidity Officer");

      const conversation = await createConversation(
        agent.uid,
        lo.uid
      );

      await lifecycleCore.handleAccountDeleted({
        uid: agent.uid,
      });

      const firstSnapshot = await conversation.get();

      const originalStart =
        firstSnapshot.data().retentionStartedAt.toMillis();

      const originalDeadline =
        firstSnapshot.data().deleteAfter.toMillis();

      await lifecycleCore.handleAccountDeleted({
        uid: lo.uid,
      });

      const secondSnapshot = await conversation.get();
      const data = secondSnapshot.data();

      assert.equal(
        data.retentionStartedAt.toMillis(),
        originalStart
      );

      assert.equal(
        data.deleteAfter.toMillis(),
        originalDeadline
      );

      assert.deepEqual(
        new Set(data.deletedParticipantUids),
        new Set([agent.uid, lo.uid])
      );
    }
  );

  await t.test(
    "rejects an account deletion event without a valid UID",
    async () => {
      await assert.rejects(
        lifecycleCore.handleAccountDeleted({}),
        /valid UID/
      );

      await assert.rejects(
        lifecycleCore.handleAccountDeleted({ uid: " " }),
        /valid UID/
      );
    }
  );

  await t.test(
    "both participants can read a read-only conversation but cannot send messages",
    async () => {
      const agent = await createAuthorizedIdentity("Agent");
      const lo = await createAuthorizedIdentity("Liquidity Officer");

      const start = Timestamp.now();

      const deadlineDate = new Date(
        start.toDate().getTime()
      );

      deadlineDate.setUTCMonth(
        deadlineDate.getUTCMonth() + 6
      );

      const conversation = await createConversation(
        agent.uid,
        lo.uid,
        {
          status: "readOnly",
          deletedParticipantUids: [agent.uid],
          retentionStartedAt: start,
          deleteAfter: Timestamp.fromDate(deadlineDate),
        }
      );

      const messageRef = conversation
        .collection("messages")
        .doc("existing-message");

      await messageRef.set({
        senderUid: agent.uid,
        text: "Existing message retained during the retention period.",
        createdAt: Timestamp.now(),
      });

      const agentDb = authenticatedFirestore(agent.uid);
      const loDb = authenticatedFirestore(lo.uid);

      await assertSucceeds(
        getDoc(
          doc(agentDb, "conversations", conversation.id)
        )
      );

      await assertSucceeds(
        getDoc(
          doc(loDb, "conversations", conversation.id)
        )
      );

      await assertSucceeds(
        getDoc(
          doc(
            agentDb,
            "conversations",
            conversation.id,
            "messages",
            "existing-message"
          )
        )
      );

      await assertSucceeds(
        getDoc(
          doc(
            loDb,
            "conversations",
            conversation.id,
            "messages",
            "existing-message"
          )
        )
      );

      await assertFails(
        setDoc(
          doc(
            agentDb,
            "conversations",
            conversation.id,
            "messages",
            "new-agent-message"
          ),
          {
            senderUid: agent.uid,
            text: "This message must be rejected.",
            createdAt: serverTimestamp(),
          }
        )
      );

      await assertFails(
        setDoc(
          doc(
            loDb,
            "conversations",
            conversation.id,
            "messages",
            "new-lo-message"
          ),
          {
            senderUid: lo.uid,
            text: "This message must also be rejected.",
            createdAt: serverTimestamp(),
          }
        )
      );
    }
  );

  await t.test(
    "removes expired read-only conversations and their nested messages",
    async () => {
      const agent = await createAuthorizedIdentity("Agent");
      const lo = await createAuthorizedIdentity("Liquidity Officer");

      const expiredDate = new Date(
        Date.now() - 24 * 60 * 60 * 1000
      );

      const expiredConversation = await createConversation(
        agent.uid,
        lo.uid,
        {
          status: "readOnly",
          deletedParticipantUids: [agent.uid],
          retentionStartedAt: Timestamp.fromDate(
            new Date(Date.now() - 200 * 24 * 60 * 60 * 1000)
          ),
          deleteAfter: Timestamp.fromDate(expiredDate),
        }
      );

      await expiredConversation
        .collection("messages")
        .doc("old-message")
        .set({
          senderUid: agent.uid,
          text: "This nested message should be removed.",
          createdAt: Timestamp.now(),
        });

      const unexpiredConversation = await createConversation(
        agent.uid,
        lo.uid,
        {
          status: "readOnly",
          deletedParticipantUids: [agent.uid],
          retentionStartedAt: Timestamp.now(),
          deleteAfter: Timestamp.fromDate(
            new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
          ),
        }
      );

      const activeConversation = await createConversation(
        agent.uid,
        lo.uid
      );

      const loDb = authenticatedFirestore(lo.uid);

      await assertFails(
        getDoc(doc(loDb, "conversations", expiredConversation.id))
      );

      await assertFails(
        getDoc(
          doc(
            loDb,
            "conversations",
            expiredConversation.id,
            "messages",
            "old-message"
          )
        )
      );

      const deletedCount =
        await lifecycleCore.purgeExpiredConversations();

      assert.equal(deletedCount, 1);

      const expiredSnapshot = await expiredConversation.get();
      const nestedMessageSnapshot = await expiredConversation
        .collection("messages")
        .doc("old-message")
        .get();

      const unexpiredSnapshot =
        await unexpiredConversation.get();

      const activeSnapshot =
        await activeConversation.get();

      assert.equal(expiredSnapshot.exists, false);
      assert.equal(nestedMessageSnapshot.exists, false);
      assert.equal(unexpiredSnapshot.exists, true);
      assert.equal(activeSnapshot.exists, true);
    }
  );

  await t.test(
    "logs and propagates account deletion processing failures",
    async () => {
      const expectedError = new Error(
        "Simulated Firestore processing failure"
      );

      const capturedErrors = [];

      const failingDb = {
        collection() {
          return {
            where() {
              throw expectedError;
            },
          };
        },
      };

      const failingCore = createAccountLifecycleCore({
        db: failingDb,
        FieldValue,
        Timestamp,
        FieldPath,
        pageSize: 2,
        logger: {
          info() {},
          error(message, details) {
            capturedErrors.push({ message, details });
          },
        },
      });

      await assert.rejects(
        failingCore.handleAccountDeleted({
          uid: "test-failure-user",
        }),
        (error) => error === expectedError
      );

      assert.equal(capturedErrors.length, 1);

      assert.equal(
        capturedErrors[0].message,
        "Account deletion processing failed."
      );
    }
  );

  await t.test(
    "logs and propagates expired conversation cleanup failures",
    async () => {
      const expectedError = new Error(
        "Simulated cleanup failure"
      );

      const capturedErrors = [];

      const failingDb = {
        collection() {
          return {
            where() {
              return {
                where() {
                  return {
                    orderBy() {
                      return {
                        limit() {
                          return {
                            get: async () => {
                              throw expectedError;
                            },
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        },
      };

      const failingCore = createAccountLifecycleCore({
        db: failingDb,
        FieldValue,
        Timestamp,
        FieldPath,
        pageSize: 2,
        logger: {
          info() {},
          error(message, details) {
            capturedErrors.push({ message, details });
          },
        },
      });

      await assert.rejects(
        failingCore.purgeExpiredConversations(),
        (error) => error === expectedError
      );

      assert.equal(capturedErrors.length, 1);

      assert.equal(
        capturedErrors[0].message,
        "Expired conversation cleanup failed."
      );
    }
  );
});
