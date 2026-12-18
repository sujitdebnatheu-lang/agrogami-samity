'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STATES,
  isValidOperationId,
  makeAdditionalAuthenticatedData,
  canAdvanceState,
  validateEncryptedOperation,
  mayAcknowledge
} = require('./recovery-contract');

const identity = {
  projectId: 'agrogami-test',
  uid: 'staging-member-uid',
  loginId: 'member07',
  operationId: 'A'.repeat(43)
};
const validRecord = {
  ...identity,
  state: 'completed',
  sessionVersion: 'a'.repeat(32),
  ciphertext: 'kms-ciphertext-base64',
  keyVersion: 'projects/agrogami-test/locations/global/keyRings/staging/cryptoKeys/password-reset/cryptoKeyVersions/1',
  createdAt: 1000,
  expiresAt: 9000,
  completedAt: 2000
};

test('operation IDs must be canonical 32-byte base64url identifiers', () => {
  assert.equal(isValidOperationId('A'.repeat(43)), true);
  for (const bad of ['', 'A'.repeat(42), 'A'.repeat(44), 'A'.repeat(42) + '=', '../' + 'A'.repeat(40), null,
    'B'.repeat(43), 'A'.repeat(42) + 'B']) {
    assert.equal(isValidOperationId(bad), false);
  }
});

test('AAD is stable, ordered, versioned, and bound to the staging identity', () => {
  const first = makeAdditionalAuthenticatedData(identity);
  const second = makeAdditionalAuthenticatedData({ ...identity });
  assert.deepEqual(first, second);
  assert.deepEqual(JSON.parse(first.toString('utf8')), [
    'agrogami-staging-password-reset', 1, 'agrogami-test',
    'staging-member-uid', 'member07', 'A'.repeat(43)
  ]);
  assert.throws(() => makeAdditionalAuthenticatedData({ ...identity, projectId: 'production' }), TypeError);
  assert.throws(() => makeAdditionalAuthenticatedData({ ...identity, loginId: 'member28' }), TypeError);
  assert.throws(() => makeAdditionalAuthenticatedData({ ...identity, operationId: 'short' }), TypeError);
  assert.throws(() => makeAdditionalAuthenticatedData({ ...identity, uid: ' ' }), TypeError);
  assert.throws(() => makeAdditionalAuthenticatedData({ ...identity, uid: 'uid/child' }), TypeError);
});

test('state machine allows only monotonic forward transitions', () => {
  assert.deepEqual(STATES, ['prepared', 'session_rotated', 'password_updated', 'sessions_revoked', 'completed', 'needs_review']);
  assert.equal(canAdvanceState('prepared', 'session_rotated'), true);
  assert.equal(canAdvanceState('session_rotated', 'password_updated'), true);
  assert.equal(canAdvanceState('password_updated', 'sessions_revoked'), true);
  assert.equal(canAdvanceState('sessions_revoked', 'completed'), true);
  assert.equal(canAdvanceState('prepared', 'password_updated'), false);
  assert.equal(canAdvanceState('prepared', 'completed'), false);
  assert.equal(canAdvanceState('completed', 'prepared'), false);
  assert.equal(canAdvanceState('needs_review', 'completed'), false);
  assert.equal(canAdvanceState('prepared', 'needs_review'), true);
});

test('encrypted record must match project, member, operation and complete KMS key resource', () => {
  assert.equal(validateEncryptedOperation(validRecord, identity), true);
  assert.equal(validateEncryptedOperation({ ...validRecord, uid: 'other' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, uid: 'uid/child' }, { ...identity, uid: 'uid/child' }), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, projectId: 'production' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, keyVersion: 'projects/production/locations/global/keyRings/x/cryptoKeys/y/cryptoKeyVersions/1' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, keyVersion: 'projects/agrogami-test/locations/global/cryptoKeys/password-reset' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, keyVersion: 'projects/agrogami-test/locations/global/keyRings/staging/cryptoKeys/password-reset/cryptoKeyVersions/0' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, ciphertext: '' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, temporaryPassword: 'do-not-store' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, password: 'do-not-store' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, unexpectedMetadata: 'not-allowed' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, expiresAt: 999 }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, completedAt: 9500 }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, state: 'sessions_revoked' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...validRecord, sessionVersion: 'bad' }, identity), false);
  assert.equal(validateEncryptedOperation(validRecord, { ...identity, uid: 'other' }), false);
});

test('only a completed, matching encrypted operation may be acknowledged', () => {
  assert.equal(mayAcknowledge(validRecord, identity), true);
  assert.equal(mayAcknowledge({ ...validRecord, state: 'sessions_revoked', completedAt: undefined }, identity), false);
  assert.equal(mayAcknowledge({ ...validRecord, completedAt: undefined }, identity), false);
  assert.equal(mayAcknowledge({ ...validRecord, operationId: 'B'.repeat(43) }, identity), false);
});

test('acknowledged completed operations retain a valid tombstone without ciphertext', () => {
  const tombstone = { ...validRecord, acknowledgedAt: 3000 };
  delete tombstone.ciphertext;
  delete tombstone.keyVersion;
  assert.equal(validateEncryptedOperation(tombstone, identity), true);
  assert.equal(mayAcknowledge(tombstone, identity), true);
  assert.equal(validateEncryptedOperation({ ...tombstone, ciphertext: 'unexpected' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...tombstone, state: 'prepared' }, identity), false);
  assert.equal(validateEncryptedOperation({ ...tombstone, acknowledgedAt: 1500 }, identity), false);
});
