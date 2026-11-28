
const crypto = require("node:crypto");

const PAIR_ID_PREFIX = "altrafloat_pair_v1|";

function validatePairUids(agentUid, loUid) {
  if (
    typeof agentUid !== "string" ||
    typeof loUid !== "string" ||
    agentUid.trim() === "" ||
    loUid.trim() === "" ||
    agentUid !== agentUid.trim() ||
    loUid !== loUid.trim() ||
    agentUid === loUid
  ) {
    throw new TypeError("Invalid Agent–Liquidity Officer UID pair.");
  }
}

function conversationIdForPair(agentUid, loUid) {
  validatePairUids(agentUid, loUid);

  return crypto
    .createHash("sha256")
    .update(`${PAIR_ID_PREFIX}${agentUid}|${loUid}`, "utf8")
    .digest("hex");
}

function isValidPairId(pairId, agentUid, loUid) {
  if (typeof pairId !== "string" || !/^[a-f0-9]{64}$/.test(pairId)) {
    return false;
  }

  try {
    return pairId === conversationIdForPair(agentUid, loUid);
  } catch (_) {
    return false;
  }
}

module.exports = {
  conversationIdForPair,
  isValidPairId,
};

