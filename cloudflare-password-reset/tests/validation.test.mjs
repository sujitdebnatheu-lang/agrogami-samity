import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidMemberLoginId,
  isMatchingMemberMap,
  parseAndCleanCustomClaims,
  makeTemporaryPassword,
  isRecentAuthTime
} from "../src/validation.js";

test("accepts only member01 through member27", () => {
  assert.equal(isValidMemberLoginId("member01"), true);
  assert.equal(isValidMemberLoginId("member27"), true);
  for (const value of ["member00", "member28", "member1", "admin", "../member01", null, 1]) {
    assert.equal(isValidMemberLoginId(value), false);
  }
});

test("requires both member number and exact login ID in userMap", () => {
  assert.equal(isMatchingMemberMap({ memberId: 7, loginId: "member07" }, "member07"), true);
  assert.equal(isMatchingMemberMap({ memberId: "7", loginId: "member07" }, "member07"), true);
  assert.equal(isMatchingMemberMap({ memberId: 8, loginId: "member07" }, "member07"), false);
  assert.equal(isMatchingMemberMap({ memberId: 7, loginId: "member08" }, "member07"), false);
  assert.equal(isMatchingMemberMap(null, "member07"), false);
});

test("removes only obsolete reset claims and preserves unrelated claims", () => {
  const claims = parseAndCleanCustomClaims(JSON.stringify({
    admin: false, department: "member", mustChangePassword: true, passwordResetAt: 123
  }));
  assert.deepEqual(claims, { admin: false, department: "member" });
});

test("rejects malformed or non-object custom claims", () => {
  for (const value of ["{bad", "null", "[]", '"text"']) {
    assert.throws(() => parseAndCleanCustomClaims(value), /member_claims_unreadable/);
  }
});

test("creates a fixed-length hex temporary password from 24 random bytes", () => {
  const password = makeTemporaryPassword(new Uint8Array(24).fill(15));
  assert.equal(password.length, 48);
  assert.match(password, /^[0-9a-f]{48}$/);
  assert.throws(() => makeTemporaryPassword(new Uint8Array(12)), /invalid_random_bytes/);
});


test("requires a recent authentication time and rejects future timestamps", () => {
  const now = 1_800_000_000;
  assert.equal(isRecentAuthTime(now - 10, now), true);
  assert.equal(isRecentAuthTime(now - 900, now), true);
  assert.equal(isRecentAuthTime(now - 901, now), false);
  assert.equal(isRecentAuthTime(now + 60, now), true);
  assert.equal(isRecentAuthTime(now + 61, now), false);
  assert.equal(isRecentAuthTime("1800000000", now), false);
  assert.equal(isRecentAuthTime(NaN, now), false);
});
