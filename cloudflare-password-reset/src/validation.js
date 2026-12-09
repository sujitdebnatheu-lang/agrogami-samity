export function isValidMemberLoginId(value) {
  return typeof value === "string" && /^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(value);
}

export function isMatchingMemberMap(userMap, loginId) {
  if (!isValidMemberLoginId(loginId) || !userMap || typeof userMap !== "object" || Array.isArray(userMap)) return false;
  const memberNumber = Number(loginId.slice(6));
  return Number(userMap.memberId) === memberNumber && userMap.loginId === loginId;
}

export function parseAndCleanCustomClaims(customAttributes) {
  let claims = {};
  if (customAttributes) {
    try { claims = JSON.parse(customAttributes); }
    catch { throw new Error("member_claims_unreadable"); }
    if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
      throw new Error("member_claims_unreadable");
    }
  }
  delete claims.mustChangePassword;
  delete claims.passwordResetAt;
  return claims;
}

export function makeTemporaryPassword(randomBytes) {
  if (!(randomBytes instanceof Uint8Array) || randomBytes.length !== 24) {
    throw new Error("invalid_random_bytes");
  }
  return Array.from(randomBytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function isRecentAuthTime(authTime, nowSeconds, maxAgeSeconds = 15 * 60) {
  return Number.isFinite(authTime) && Number.isFinite(nowSeconds) &&
    Number.isFinite(maxAgeSeconds) && maxAgeSeconds > 0 &&
    authTime <= nowSeconds + 60 && authTime >= nowSeconds - maxAgeSeconds;
}
