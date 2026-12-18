'use strict';

// Pure validation/state helpers for the isolated staging password-reset recovery flow.
// This module never generates, stores, logs, or returns a plaintext password.

const STATES = Object.freeze([
  'prepared',
  'session_rotated',
  'password_updated',
  'sessions_revoked',
  'completed',
  'needs_review'
]);
const NEXT = Object.freeze({
  prepared: ['session_rotated', 'needs_review'],
  session_rotated: ['password_updated', 'needs_review'],
  password_updated: ['sessions_revoked', 'needs_review'],
  sessions_revoked: ['completed', 'needs_review'],
  completed: [],
  needs_review: []
});
const ALLOWED_RECORD_FIELDS = Object.freeze([
  'projectId', 'uid', 'loginId', 'operationId', 'state', 'ciphertext', 'keyVersion',
  'createdAt', 'expiresAt', 'sessionVersion', 'completedAt', 'acknowledgedAt'
]);
const KEY_VERSION_PATTERN =
  /^projects\/agrogami-test\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]+\/cryptoKeys\/[A-Za-z0-9_-]+\/cryptoKeyVersions\/[1-9][0-9]*$/;

function isValidOperationId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  try {
    const decoded = Buffer.from(value, 'base64url');
    return decoded.length === 32 && decoded.toString('base64url') === value;
  } catch (_) {
    return false;
  }
}

function isValidIdentity(identity) {
  return Boolean(identity &&
    identity.projectId === 'agrogami-test' &&
    typeof identity.uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(identity.uid) &&
    /^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(identity.loginId) &&
    isValidOperationId(identity.operationId));
}

function makeAdditionalAuthenticatedData({ projectId, uid, loginId, operationId }) {
  if (!isValidIdentity({ projectId, uid, loginId, operationId })) {
    throw new TypeError('Invalid staging password-reset operation identity.');
  }
  // Array encoding is deliberately ordered and versioned to avoid object-key ambiguity.
  return Buffer.from(JSON.stringify([
    'agrogami-staging-password-reset',
    1,
    projectId,
    uid,
    loginId,
    operationId
  ]), 'utf8');
}

function canAdvanceState(current, next) {
  return STATES.includes(current) && NEXT[current].includes(next);
}

function validateEncryptedOperation(record, expected) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      !isValidIdentity(expected) || Object.keys(record).some(key => !ALLOWED_RECORD_FIELDS.includes(key))) return false;
  if (record.projectId !== expected.projectId ||
      record.uid !== expected.uid ||
      record.loginId !== expected.loginId ||
      record.operationId !== expected.operationId ||
      !STATES.includes(record.state)) return false;

  const acknowledged = record.acknowledgedAt !== undefined;
  if (acknowledged) {
    if (record.state !== 'completed' || !Number.isSafeInteger(record.acknowledgedAt) ||
        !Number.isSafeInteger(record.completedAt) || record.acknowledgedAt < record.completedAt ||
        record.ciphertext !== undefined || record.keyVersion !== undefined) return false;
  } else if (typeof record.ciphertext !== 'string' || record.ciphertext.length < 1 ||
      !KEY_VERSION_PATTERN.test(record.keyVersion || '')) return false;

  // Explicitly reject common accidental plaintext fields in persisted records.
  for (const key of ['temporaryPassword', 'password', 'plaintext', 'secret']) {
    if (Object.prototype.hasOwnProperty.call(record, key)) return false;
  }

  if (!Number.isSafeInteger(record.createdAt) || record.createdAt <= 0 ||
      !Number.isSafeInteger(record.expiresAt) ||
      record.expiresAt <= record.createdAt) return false;

  if (['session_rotated', 'password_updated', 'sessions_revoked', 'completed'].includes(record.state) &&
      (typeof record.sessionVersion !== 'string' || !/^[a-f0-9]{32}$/.test(record.sessionVersion))) return false;
  if (record.state === 'prepared' && record.sessionVersion !== undefined) return false;

  if (record.state === 'completed') {
    return Number.isSafeInteger(record.completedAt) &&
      record.completedAt >= record.createdAt &&
      record.completedAt <= record.expiresAt;
  }
  return record.completedAt === undefined && record.acknowledgedAt === undefined;
}

function mayAcknowledge(record, expected) {
  return validateEncryptedOperation(record, expected) &&
    record.state === 'completed';
}

module.exports = {
  STATES,
  isValidOperationId,
  isValidIdentity,
  makeAdditionalAuthenticatedData,
  canAdvanceState,
  validateEncryptedOperation,
  mayAcknowledge
};
