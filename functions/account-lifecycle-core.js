
function createAccountLifecycleCore({
  db,
  FieldValue,
  Timestamp,
  FieldPath,
  pageSize = 100,
  logger = console,
}) {
  if (!db || !FieldValue || !Timestamp || !FieldPath) {
    throw new TypeError("Missing account lifecycle dependencies.");
  }

  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new TypeError("pageSize must be a positive integer.");
  }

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

  async function markConversationReadOnly(
    conversationRef,
    deletedUid
  ) {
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

  async function processConversationsForDeletedUser(
    uid,
    field
  ) {
    let lastDocument = null;
    let processed = 0;

    while (true) {
      let query = db
        .collection("conversations")
        .where(field, "==", uid)
        .orderBy(FieldPath.documentId())
        .limit(pageSize);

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

      if (page.size < pageSize) {
        break;
      }
    }

    return processed;
  }

  async function handleAccountDeleted(user) {
    const uid = user?.uid;

    if (typeof uid !== "string" || uid.trim() === "") {
      throw new TypeError("Deleted account must contain a valid UID.");
    }

    try {
      const agentCount =
        await processConversationsForDeletedUser(uid, "agentUid");

      const loCount =
        await processConversationsForDeletedUser(uid, "loUid");

      logger.info("Account deletion processing completed.", {
        uid,
        agentConversations: agentCount,
        loConversations: loCount,
      });

      return {
        agentConversations: agentCount,
        loConversations: loCount,
      };
    } catch (error) {
      logger.error("Account deletion processing failed.", {
        uid,
        errorName: error?.name ?? "UnknownError",
      });

      throw error;
    }
  }

  async function purgeExpiredConversations() {
    const now = Timestamp.now();
    let deletedCount = 0;

    try {
      while (true) {
        const page = await db
          .collection("conversations")
          .where("status", "==", "readOnly")
          .where("deleteAfter", "<=", now)
          .orderBy("deleteAfter")
          .limit(pageSize)
          .get();

        if (page.empty) {
          break;
        }

        let deletedThisPage = 0;

        for (const document of page.docs) {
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

          await db.recursiveDelete(document.ref);

          deletedCount += 1;
          deletedThisPage += 1;
        }

        // Avoid an endless loop if records change during processing.
        if (deletedThisPage === 0) {
          break;
        }
      }

      logger.info("Expired conversation cleanup completed.", {
        deletedCount,
      });

      return deletedCount;
    } catch (error) {
      logger.error("Expired conversation cleanup failed.", {
        errorName: error?.name ?? "UnknownError",
      });

      throw error;
    }
  }

  return {
    addSixCalendarMonths,
    markConversationReadOnly,
    processConversationsForDeletedUser,
    handleAccountDeleted,
    purgeExpiredConversations,
  };
}

module.exports = {
  createAccountLifecycleCore,
};
