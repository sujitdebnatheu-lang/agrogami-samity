'use strict';

// Pure validation/state helpers for the isolated staging password-reset recovery flow.
// This module never generates, stores, logs, or returns a plaintext password.

const STATES = Object.freeze([
  'prepared',
  'password_updated',
  'sessions_revoked',
  'completed',
  'needs_review'
]);
const NEXT = Object.freeze({
  prepared: ['password_updated', 'needs_review'],
  password_updated: ['sessions_revoked', 'needs_review'],
  sessions_revoked: ['completed', 'needs_review'],
  completed: [],
  needs_review: []
});

function isValidOperationId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function makeAdditionalAuthenticatedData({ projectId, uid, loginId, operationId }) {
  if (projectId !== 'agrogami-test' ||
      typeof uid !== 'string' || !uid ||
      !/^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(loginId) ||
      !isValidOperationId(operationId)) {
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
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.projectId !== 'agrogami-test' ||
      record.uid !== expected.uid ||
      record.loginId !== expected.loginId ||
      record.operationId !== expected.operationId ||
      !STATES.includes(record.state) ||
      typeof record.ciphertext !== 'string' ||
      record.ciphertext.length < 1 ||
      typeof record.keyVersion !== 'string' ||
      !record.keyVersion.startsWith('projects/agrogami-test/locations/')) return false;

  // Explicitly reject common accidental plaintext fields in persisted records.
  for (const key of ['temporaryPassword', 'password', 'plaintext', 'secret']) {
    if (Object.prototype.hasOwnProperty.call(record, key)) return false;
  }
  return Number.isSafeInteger(record.createdAt) &&
    Number.isSafeInteger(record.expiresAt) &&
    record.expiresAt > record.createdAt;
}

function mayAcknowledge(record, expected) {
  return validateEncryptedOperation(record, expected) &&
    record.state === 'completed' &&
    Number.isSafeInteger(record.completedAt);
}

module.exports = {
  STATES,
  isValidOperationId,
  makeAdditionalAuthenticatedData,
  canAdvanceState,
  validateEncryptedOperation,
  mayAcknowledge
};
