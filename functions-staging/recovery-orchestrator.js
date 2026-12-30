'use strict';

// Adapter-driven recovery orchestration wired into the isolated Staging callable.
// The concrete adapters enforce RTDB transaction/CAS semantics, KMS AAD binding,
// and idempotent Firebase operations. No plaintext credential is persisted here.

const { isValidIdentity, canAdvanceState, validateEncryptedOperation, mayAcknowledge } = require('./recovery-contract');

const RECOVERY_TTL_MS = 24 * 60 * 60 * 1000;
const IMMUTABLE_FIELDS = ['projectId', 'uid', 'loginId', 'operationId', 'ciphertext', 'keyVersion', 'createdAt', 'expiresAt', 'sessionVersion'];

function preservesOperation(record, updated, next, extra) {
  return IMMUTABLE_FIELDS.every(key => key === 'sessionVersion' && record[key] === undefined && next === 'session_rotated'
    ? typeof extra?.sessionVersion === 'string' && updated[key] === extra.sessionVersion && /^[a-f0-9]{32}$/.test(updated[key])
    : updated[key] === record[key]);
}

function assertAdapters(adapters) {
  const required = [
    'load', 'encrypt', 'decrypt', 'createIfAbsent', 'markNeedsReview', 'rotateSessionVersion',
    'updatePassword', 'revokeRefreshTokens', 'getTokensValidAfterTime',
    'storeRevokeTime', 'setForcedPasswordChangeClaims', 'advance',
    'acknowledgeEncryptedCredential'
  ];
  if (!adapters || required.some(name => typeof adapters[name] !== 'function')) {
    throw new TypeError('Recovery adapters are incomplete.');
  }
}

async function advanceChecked(adapters, expected, record, next, extra) {
  if (!canAdvanceState(record.state, next)) {
    throw new Error('Invalid password-reset recovery state transition.');
  }
  const updated = await adapters.advance(expected, record, next, extra);
  if (!validateEncryptedOperation(updated, expected) || updated.state !== next ||
      !preservesOperation(record, updated, next, extra)) {
    throw new Error('Recovery state update was not durably verified.');
  }
  return updated;
}

async function runPasswordResetRecovery({
  identity, operationId, now, generatePassword, adapters
}) {
  const expected = { ...identity, operationId };
  if (!Number.isSafeInteger(now) || now <= 0 ||
      !isValidIdentity(expected) ||
      !Number.isSafeInteger(now + RECOVERY_TTL_MS) ||
      typeof generatePassword !== 'function') {
    throw new TypeError('Invalid recovery orchestration dependencies.');
  }
  assertAdapters(adapters);

  let record = await adapters.load(expected);
  if (!record) {
    const temporaryPassword = generatePassword();
    if (typeof temporaryPassword !== 'string' || temporaryPassword.length < 16) {
      throw new TypeError('Generated temporary password is invalid.');
    }
    const encrypted = await adapters.encrypt(temporaryPassword, expected);
    if (!encrypted || typeof encrypted.ciphertext !== 'string' ||
        !encrypted.ciphertext || typeof encrypted.keyVersion !== 'string') {
      throw new Error('KMS encryption did not return a valid encrypted credential.');
    }
    const candidate = {
      ...expected,
      state: 'prepared',
      ciphertext: encrypted.ciphertext,
      keyVersion: encrypted.keyVersion,
      createdAt: now,
      expiresAt: now + RECOVERY_TTL_MS
    };
    // Must be atomic create-if-absent. A concurrent loser reloads the winner.
    const created = await adapters.createIfAbsent(candidate);
    record = created || await adapters.load(expected);
  }

  if (!validateEncryptedOperation(record, expected)) {
    throw new Error('Stored recovery operation failed identity or integrity validation.');
  }
  if (record.acknowledgedAt !== undefined) {
    throw new Error('Recovery operation was already acknowledged; use a new operation ID.');
  }
  if (record.state === 'needs_review') {
    throw new Error('Recovery operation requires administrator review.');
  }
  if (record.expiresAt <= now) {
    await adapters.markNeedsReview(expected, record);
    throw new Error('Recovery operation expired and requires administrator review.');
  }

  // Decrypt only after validating identity, project and complete KMS key resource.
  const temporaryPassword = await adapters.decrypt(record, expected);
  if (typeof temporaryPassword !== 'string' || temporaryPassword.length < 16) {
    throw new Error('KMS did not recover a valid temporary credential.');
  }

  if (record.state === 'prepared') {
    // Must be idempotent: the same operation ID always returns the same session version.
    const sessionVersion = await adapters.rotateSessionVersion(expected.uid, expected.operationId, expected.loginId);
    if (typeof sessionVersion !== 'string' || !/^[a-f0-9]{32}$/.test(sessionVersion)) {
      throw new Error('Session version rotation could not be verified.');
    }
    record = await advanceChecked(adapters, expected, record, 'session_rotated', { sessionVersion });
  }
  if (record.state === 'session_rotated') {
    // Retry deliberately reapplies the exact same encrypted operation credential.
    await adapters.updatePassword(expected.uid, temporaryPassword);
    record = await advanceChecked(adapters, expected, record, 'password_updated');
  }
  if (record.state === 'password_updated') {
    await adapters.revokeRefreshTokens(expected.uid);
    const validAfter = await adapters.getTokensValidAfterTime(expected.uid);
    if (!Number.isSafeInteger(validAfter) || validAfter <= 0) {
      throw new Error('Firebase token revocation time could not be verified.');
    }
    await adapters.storeRevokeTime(expected.uid, validAfter, expected.operationId, record.sessionVersion, expected.loginId);
    record = await advanceChecked(adapters, expected, record, 'sessions_revoked');
  }
  if (record.state === 'sessions_revoked') {
    await adapters.setForcedPasswordChangeClaims(expected.uid, expected.operationId, record.sessionVersion, expected.loginId);
    record = await advanceChecked(adapters, expected, record, 'completed', { completedAt: now });
  }

  if (!mayAcknowledge(record, expected)) {
    throw new Error('Recovery operation did not reach a valid completed state.');
  }
  return { success: true, loginId: expected.loginId, temporaryPassword, passwordChangeRequired: true };
}

async function acknowledgePasswordReset({ identity, operationId, now, adapters }) {
  const expected = { ...identity, operationId };
  if (!isValidIdentity(expected) || !Number.isSafeInteger(now) || now <= 0) {
    throw new TypeError('Invalid recovery acknowledgement request.');
  }
  assertAdapters(adapters);
  const record = await adapters.load(expected);
  if (validateEncryptedOperation(record, expected) && record.acknowledgedAt !== undefined) {
    // Retry the adapter acknowledgement so it can finish releasing the active member slot
    // if the earlier tombstone write succeeded but the slot-release response was lost.
    const tombstone = await adapters.acknowledgeEncryptedCredential(
      expected, record, record.acknowledgedAt
    );
    if (!validateEncryptedOperation(tombstone, expected) ||
        tombstone.acknowledgedAt !== record.acknowledgedAt ||
        tombstone.ciphertext !== undefined || tombstone.keyVersion !== undefined) {
      throw new Error('Previously acknowledged recovery operation could not be safely finalized.');
    }
    return { success: true, alreadyAcknowledged: true };
  }
  if (!mayAcknowledge(record, expected)) {
    throw new Error('Only a matching completed operation can be acknowledged.');
  }
  const tombstone = await adapters.acknowledgeEncryptedCredential(expected, record, now);
  if (!validateEncryptedOperation(tombstone, expected) ||
      tombstone.acknowledgedAt !== now || tombstone.ciphertext !== undefined || tombstone.keyVersion !== undefined) {
    throw new Error('Encrypted credential acknowledgement was not durably verified.');
  }
  return { success: true, alreadyAcknowledged: false };
}

module.exports = { runPasswordResetRecovery, acknowledgePasswordReset };
