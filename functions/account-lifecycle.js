
const functions = require("firebase-functions/v1");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const {
  getFirestore,
  FieldValue,
  Timestamp,
  FieldPath,
} = require("firebase-admin/firestore");

const db = getFirestore();

const PAGE_SIZE = 100;
const SIX_MONTHS = 6;

function addSixCalendarMonths(timestamp) {
  const date = timestamp.toDate();
  const originalDay = date.getUTCDate();

  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + SIX_MONTHS);

  const lastDayOfTargetMonth = new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      0
    )
  ).getUTCDate();

  date.setUTCDate(Math.min(originalDay, lastDayOfTargetMonth));

  return Timestamp.fromDate(date);
}

async function markConversationReadOnly(conversationRef, deletedUid) {
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(conversationRef);

    if (!snapshot.exists) {
      return false;
    }

    const conversation = snapshot.data();

    if (
      conversation.agentUid !== deletedUid &&
      conversation.loUid !== deletedUid
    ) {
      return false;
    }

    // Preserve the first account-deletion timestamp.
    const existingStart = conversation.retentionStartedAt;

    const retentionStartedAt =
      existingStart &&
      typeof existingStart.toMillis === "function"
        ? existingStart
        : Timestamp.now();

    // Preserve the original six-month deadline.
    const existingDeadline = conversation.deleteAfter;

    const deleteAfter =
      existingDeadline &&
      typeof existingDeadline.toMillis === "function"
        ? existingDeadline
        : addSixCalendarMonths(retentionStartedAt);

    transaction.update(conversationRef, {
      status: "readOnly",
      deletedParticipantUids: FieldValue.arrayUnion(deletedUid),
      retentionStartedAt,
      deleteAfter,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return true;
  });
}

async function processConversationsForDeletedUser(uid, field) {
  let lastDocument = null;
  let processed = 0;

  while (true) {
    let query = db
      .collection("conversations")
      .where(field, "==", uid)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);

    if (lastDocument) {
      query = query.startAfter(lastDocument);
    }

    const page = await query.get();

    if (page.empty) {
      break;
    }

    for (const document of page.docs) {
      await markConversationReadOnly(document.ref, uid);
      processed += 1;
    }

    lastDocument = page.docs[page.docs.length - 1];

    if (page.size < PAGE_SIZE) {
      break;
    }
  }

  return processed;
}

// Runs when an individual Firebase Authentication account is deleted.
exports.onAccountDeleted = functions
  .runWith({ failurePolicy: true })
  .auth.user()
  .onDelete(async (user) => {
    const uid = user.uid;

    try {
      const agentCount = await processConversationsForDeletedUser(
        uid,
        "agentUid"
      );

      const loCount = await processConversationsForDeletedUser(
        uid,
        "loUid"
      );

      console.info("Account deletion processing completed.", {
        uid,
        agentConversations: agentCount,
        loConversations: loCount,
      });
    } catch (error) {
      console.error("Account deletion processing failed.", {
        uid,
        errorName: error?.name ?? "UnknownError",
      });

      throw error;
    }
  });

// Repeatedly processes the first page of expired conversations.
// Deleted documents disappear from the next query, so no cursor
// is needed and deleting a page cannot cause later records to skip.
exports.purgeExpiredConversations = onSchedule(
  "every day 03:00",
  async () => {
    const now = Timestamp.now();
    let deletedCount = 0;

    while (true) {
      const page = await db
        .collection("conversations")
        .where("status", "==", "readOnly")
        .where("deleteAfter", "<=", now)
        .orderBy("deleteAfter")
        .limit(PAGE_SIZE)
        .get();

      if (page.empty) {
        break;
      }

      let deletedThisPage = 0;

      for (const document of page.docs) {
        // Recheck immediately before deleting.
        const currentSnapshot = await document.ref.get();

        if (!currentSnapshot.exists) {
          continue;
        }

        const current = currentSnapshot.data();

        if (
          current.status !== "readOnly" ||
          !current.deleteAfter ||
          typeof current.deleteAfter.toMillis !== "function" ||
          current.deleteAfter.toMillis() > now.toMillis()
        ) {
          continue;
        }

        // Deletes the conversation and its nested message documents.
        await db.recursiveDelete(document.ref);

        deletedCount += 1;
        deletedThisPage += 1;
      }

      // Avoid an endless loop if records change during processing.
      if (deletedThisPage === 0) {
        break;
      }
    }

    console.info("Expired conversation cleanup completed.", {
      deletedCount,
    });
  }
);

module.exports = {
  addSixCalendarMonths,
  markConversationReadOnly,
  processConversationsForDeletedUser,
};
