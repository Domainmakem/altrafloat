
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const {
  conversationIdForPair,
  isValidPairId,
} = require("./pair-id");

const db = getFirestore();

class ConversationDataError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConversationDataError";
  }
}

function requireNonEmptyString(value, field) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value !== value.trim()
  ) {
    throw new ConversationDataError(`Invalid ${field}.`);
  }

  return value;
}

function validateAcceptedRequest(requestId, request) {
  requireNonEmptyString(requestId, "request ID");

  if (!request || request.status !== "accepted") {
    throw new ConversationDataError("Request is not accepted.");
  }

  const agentUid = requireNonEmptyString(request.agentUid, "agent UID");
  const loUid = requireNonEmptyString(
    request.loUid,
    "Liquidity Officer UID"
  );

  if (agentUid === loUid) {
    throw new ConversationDataError("Participants must be different.");
  }

  const message = requireNonEmptyString(
    request.message,
    "request message"
  );

  if (message.length > 4000) {
    throw new ConversationDataError("Request message is too long.");
  }

  if (
    !request.createdAt ||
    typeof request.createdAt.toMillis !== "function"
  ) {
    throw new ConversationDataError(
      "Request creation timestamp is invalid."
    );
  }

  return {
    agentUid,
    loUid,
    message,
    createdAt: request.createdAt,
  };
}

async function ensureAcceptedRequestConversation(requestId) {
  const requestRef = db.collection("requests").doc(requestId);

  return db.runTransaction(async (transaction) => {
    // Read the latest request status and data.
    const requestSnapshot = await transaction.get(requestRef);

    if (!requestSnapshot.exists) {
      throw new ConversationDataError("Request does not exist.");
    }

    const validated = validateAcceptedRequest(
      requestId,
      requestSnapshot.data()
    );

    const { agentUid, loUid, message, createdAt } = validated;

    // Independently calculate and validate the permanent pair ID.
    const pairId = conversationIdForPair(agentUid, loUid);

    if (!isValidPairId(pairId, agentUid, loUid)) {
      throw new ConversationDataError(
        "Conversation pair ID is invalid."
      );
    }

    const conversationRef = db
      .collection("conversations")
      .doc(pairId);

    const originalMessageId = `request_${requestId}`;

    const originalMessageRef = conversationRef
      .collection("messages")
      .doc(originalMessageId);

    // Complete every read before writing anything.
    const conversationSnapshot = await transaction.get(
      conversationRef
    );

    const originalMessageSnapshot = await transaction.get(
      originalMessageRef
    );

    if (conversationSnapshot.exists) {
      const existing = conversationSnapshot.data();
      const participants = existing.participantUids;

      const validExisting =
        existing.agentUid === agentUid &&
        existing.loUid === loUid &&
        Array.isArray(participants) &&
        participants.length === 2 &&
        participants.includes(agentUid) &&
        participants.includes(loUid);

      if (!validExisting) {
        throw new ConversationDataError(
          "Existing conversation participants do not match the request."
        );
      }

      // Never modify a read-only or otherwise inactive conversation.
      // Older conversations without a status field remain active.
      const status = existing.status ?? "active";

      if (status !== "active") {
        throw new ConversationDataError(
          "Existing conversation is read-only."
        );
      }

      // Preserve the existing conversation and its history.
      transaction.update(conversationRef, {
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      // Create a new permanent pair conversation.
      transaction.create(conversationRef, {
        agentUid,
        loUid,
        participantUids: [agentUid, loUid],
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    // Deterministic message ID prevents duplicate original messages
    // when the Function retries.
    if (!originalMessageSnapshot.exists) {
      transaction.create(originalMessageRef, {
        senderUid: agentUid,
        text: message,
        createdAt,
      });
    }

    return {
      conversationId: pairId,
      originalMessageId,
      created: !conversationSnapshot.exists,
      originalMessageInserted: !originalMessageSnapshot.exists,
    };
  });
}

module.exports = {
  ensureAcceptedRequestConversation,
  ConversationDataError,
};
