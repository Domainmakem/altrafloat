
const { initializeApp } = require("firebase-admin/app");
const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const logger = require("firebase-functions/logger");

initializeApp();

// Account lifecycle functions.
const {
  onAccountDeleted,
  purgeExpiredConversations,
} = require("./account-lifecycle");

// Permanent pair conversation service.
const {
  ensureAcceptedRequestConversation,
  ConversationDataError,
} = require("./conversation-service");

// Process accepted requests and create or reuse the permanent
// Agent–Liquidity Officer pair conversation.
exports.onRequestAccepted = onDocumentUpdated(
  {
    document: "requests/{requestId}",
    retry: true,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();

    // Ignore missing snapshots.
    if (!before || !after) {
      return;
    }

    // Only process the transition from pending to accepted.
    if (
      before.status !== "pending" ||
      after.status !== "accepted"
    ) {
      return;
    }

    const requestId = event.params.requestId;

    try {
      const result =
        await ensureAcceptedRequestConversation(requestId);

      logger.info("Accepted request conversation processed.", {
        requestId,
        conversationId: result.conversationId,
        conversationCreated: result.created,
        originalMessageInserted: result.originalMessageInserted,
      });
    } catch (error) {
      // Invalid request data is permanent; retrying will not fix it.
      if (error instanceof ConversationDataError) {
        logger.error("Accepted request has invalid conversation data.", {
          requestId,
          errorName: error.name,
          errorMessage: error.message,
        });

        return;
      }

      // Unexpected or temporary failures should be retried.
      logger.error("Conversation processing failed.", {
        requestId,
        errorName: error?.name ?? "UnknownError",
      });

      throw error;
    }
  }
);

// Export account lifecycle functions.
exports.onAccountDeleted = onAccountDeleted;
exports.purgeExpiredConversations = purgeExpiredConversations;
