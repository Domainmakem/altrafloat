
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

    const now = Timestamp.now();

    const existingStart = conversation.retentionStartedAt;
    const existingDeadline = conversation.deleteAfter;

    const retentionStartedAt =
      existingStart &&
      typeof existingStart.toMillis === "function"
        ? existingStart
        : now;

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

exports.onAccountDeleted = functions.auth.user().onDelete(
  async (user) => {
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

      console.info("Account deletion conversation processing completed.", {
        uid,
        agentConversations: agentCount,
        loConversations: loCount,
      });
    } catch (error) {
      console.error("Account deletion conversation processing failed.", {
        uid,
        errorName: error?.name ?? "UnknownError",
      });

      throw error;
    }
  }
);

exports.purgeExpiredConversations = onSchedule(
  "every day 03:00",
  async () => {
    const now = Timestamp.now();
    let lastDocument = null;
    let deletedCount = 0;

    while (true) {
      let query = db
        .collection("conversations")
        .where("deleteAfter", "<=", now)
        .orderBy("deleteAfter")
        .limit(PAGE_SIZE);

      if (lastDocument) {
        query = query.startAfter(lastDocument);
      }

      const page = await query.get();

      if (page.empty) {
        break;
      }

      for (const document of page.docs) {
        const conversation = document.data();

        if (conversation.status !== "readOnly") {
          continue;
        }

        await db.recursiveDelete(document.ref);
        deletedCount += 1;
      }

      lastDocument = page.docs[page.docs.length - 1];

      if (page.size < PAGE_SIZE) {
        break;
      }
    }

    console.info("Expired conversation cleanup completed.", {
      deletedCount,
    });
  }
);
