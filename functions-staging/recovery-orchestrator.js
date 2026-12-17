'use strict';

// Adapter-driven recovery orchestration. Production integrations must provide
// atomic persistence, KMS encryption/decryption, and idempotent Firebase steps.
// The same operation ID always reuses the same encrypted temporary password.

const { canAdvanceState, validateEncryptedOperation, mayAcknowledge } = require('./recovery-contract');

async function runPasswordResetRecovery({
  identity, operationId, now, generatePassword, adapters
}) {
  const expected = { ...identity, operationId };
  if (!adapters || !Number.isSafeInteger(now) || now <= 0 ||
      typeof generatePassword !== 'function') {
    throw new TypeError('Invalid recovery orchestration dependencies.');
  }

  let record = await adapters.load(expected);
  if (!record) {
    const temporaryPassword = generatePassword();
    if (typeof temporaryPassword !== 'string' || temporaryPassword.length < 16) {
      throw new TypeError('Generated temporary password is invalid.');
    }
    const encrypted = await adapters.encrypt(temporaryPassword, expected);
    if (!encrypted || typeof encrypted.ciphertext !== 'string' ||
        typeof encrypted.keyVersion !== 'string') {
      throw new Error('KMS encryption did not return a valid encrypted credential.');
    }
    const candidate = {
      ...expected,
      state: 'prepared',
      ciphertext: encrypted.ciphertext,
      keyVersion: encrypted.keyVersion,
      createdAt: now,
      expiresAt: now + 24 * 60 * 60 * 1000
    };
    // Must be create-if-absent; concurrent requests cannot replace an operation.
    const created = await adapters.createIfAbsent(candidate);
    record = created || await adapters.load(expected);
  }

  if (!validateEncryptedOperation(record, expected)) {
    throw new Error('Stored recovery operation failed identity or integrity validation.');
  }
  if (record.state === 'needs_review') {
    throw new Error('Recovery operation requires administrator review.');
  }
  if (record.expiresAt <= now) {
    await adapters.markNeedsReview(expected, record);
    throw new Error('Recovery operation expired and requires administrator review.');
  }

  // Decrypt only after validating project, member, operation and KMS key scope.
  const temporaryPassword = await adapters.decrypt(record, expected);
  if (typeof temporaryPassword !== 'string' || temporaryPassword.length < 16) {
    throw new Error('KMS did not recover a valid temporary credential.');
  }

  if (record.state === 'prepared') {
    // Reapplying the same password on retry is intentional and idempotent.
    await adapters.updatePassword(expected.uid, temporaryPassword);
    record = await adapters.advance(expected, record, 'password_updated');
  }
  if (record.state === 'password_updated') {
    await adapters.revokeRefreshTokens(expected.uid);
    const validAfter = await adapters.getTokensValidAfterTime(expected.uid);
    if (!Number.isSafeInteger(validAfter) || validAfter <= 0) {
      throw new Error('Firebase token revocation time could not be verified.');
    }
    await adapters.storeRevokeTime(expected.uid, validAfter);
    record = await adapters.advance(expected, record, 'sessions_revoked');
  }
  if (record.state === 'sessions_revoked') {
    await adapters.setForcedPasswordChangeClaims(expected.uid, expected.operationId);
    record = await adapters.advance(expected, record, 'completed', { completedAt: now });
  }

  if (!mayAcknowledge(record, expected)) {
    throw new Error('Recovery operation did not reach a valid completed state.');
  }
  return { success: true, loginId: expected.loginId, temporaryPassword, passwordChangeRequired: true };
}

async function acknowledgePasswordReset({ identity, operationId, adapters }) {
  const expected = { ...identity, operationId };
  const record = await adapters.load(expected);
  if (!mayAcknowledge(record, expected)) {
    throw new Error('Only a matching completed operation can be acknowledged.');
  }
  await adapters.deleteEncryptedCredential(expected, record);
  return { success: true };
}

module.exports = { runPasswordResetRecovery, acknowledgePasswordReset };
