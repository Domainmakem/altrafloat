
const functions = require("firebase-functions/v1");
const { onSchedule } = require("firebase-functions/v2/scheduler");

const {
  getFirestore,
  FieldValue,
  Timestamp,
  FieldPath,
} = require("firebase-admin/firestore");

const {
  createAccountLifecycleCore,
} = require("./account-lifecycle-core");

const db = getFirestore();

const lifecycleCore = createAccountLifecycleCore({
  db,
  FieldValue,
  Timestamp,
  FieldPath,
  pageSize: 100,
  logger: console,
});

// Runs when a Firebase Authentication account is deleted.
exports.onAccountDeleted = functions
  .runWith({ failurePolicy: true })
  .auth.user()
  .onDelete(async (user) => {
    await lifecycleCore.handleAccountDeleted(user);
  });

// Runs daily at 03:00 to remove expired read-only conversations.
exports.purgeExpiredConversations = onSchedule(
  {
    schedule: "every day 03:00",
    timeZone: "Africa/Accra",
    timeoutSeconds: 300
  },
  async () => {
    await lifecycleCore.purgeExpiredConversations();
  }
);
