'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runPasswordResetRecovery, acknowledgePasswordReset } = require('./recovery-orchestrator');

const identity = { projectId: 'agrogami-test', uid: 'staging-member-uid', loginId: 'member07' };
const operationId = 'A'.repeat(43);
const keyVersion = 'projects/agrogami-test/locations/global/keyRings/staging/cryptoKeys/password-reset/cryptoKeyVersions/1';
const password = 'one-stable-temporary-password';

function fixture({ failOnceAt } = {}) {
  let record = null;
  let encryptedDeleted = false;
  const calls = [];
  const failures = new Set(failOnceAt ? [failOnceAt] : []);
  function step(name) {
    calls.push(name);
    if (failures.has(name)) {
      failures.delete(name);
      throw new Error('injected failure: ' + name);
    }
  }
  const adapters = {
    async load() { return record && { ...record }; },
    async createIfAbsent(candidate) {
      if (record) return null;
      record = { ...candidate };
      return { ...record };
    },
    async encrypt(value) {
      step('encrypt');
      assert.equal(value, password);
      return { ciphertext: 'ciphertext-for-same-password', keyVersion };
    },
    async decrypt(saved) {
      step('decrypt');
      assert.equal(saved.ciphertext, 'ciphertext-for-same-password');
      return password;
    },
    async advance(_expected, previous, state, extra = {}) {
      const allowed = {
        prepared: 'session_rotated',
        session_rotated: 'password_updated',
        password_updated: 'sessions_revoked',
        sessions_revoked: 'completed'
      };
      assert.equal(allowed[previous.state], state);
      step('advance:' + state);
      record = { ...record, ...extra, state };
      return { ...record };
    },
    async markNeedsReview() { record = { ...record, state: 'needs_review' }; },
    async rotateSessionVersion(_uid, opId) { step('rotateSessionVersion'); assert.equal(opId, operationId); return 'b'.repeat(32); },
    async updatePassword() { step('updatePassword'); },
    async revokeRefreshTokens() { step('revokeRefreshTokens'); },
    async getTokensValidAfterTime() { step('getTokensValidAfterTime'); return 5000; },
    async storeRevokeTime() { step('storeRevokeTime'); },
    async setForcedPasswordChangeClaims() { step('setForcedPasswordChangeClaims'); },
    async acknowledgeEncryptedCredential(_expected, _previous, now) {
      step('acknowledgeEncryptedCredential');
      const tombstone = { ...record, acknowledgedAt: now };
      delete tombstone.ciphertext;
      delete tombstone.keyVersion;
      record = tombstone;
      encryptedDeleted = true;
      return { ...record };
    }
  };
  return { adapters, calls, get record() { return record; }, get encryptedDeleted() { return encryptedDeleted; } };
}

test('persists encrypted password before any Firebase password mutation', async () => {
  const f = fixture();
  await runPasswordResetRecovery({
    identity, operationId, now: 1000, generatePassword: () => password, adapters: f.adapters
  });
  assert.ok(f.calls.indexOf('encrypt') < f.calls.indexOf('rotateSessionVersion'));
  assert.ok(f.calls.indexOf('rotateSessionVersion') < f.calls.indexOf('updatePassword'));
  assert.equal(f.record.state, 'completed');
});

test('retry after session rotation succeeded but state write failed reuses the same version and credential', async () => {
  const f = fixture({ failOnceAt: 'advance:session_rotated' });
  const args = { identity, operationId, now: 1000, generatePassword: () => password, adapters: f.adapters };
  await assert.rejects(runPasswordResetRecovery(args), /injected failure/);
  const result = await runPasswordResetRecovery(args);
  assert.equal(result.temporaryPassword, password);
  assert.equal(f.calls.filter(x => x === 'encrypt').length, 1);
  assert.equal(f.calls.filter(x => x === 'rotateSessionVersion').length, 2);
  assert.equal(f.calls.filter(x => x === 'updatePassword').length, 1);
  assert.equal(f.record.sessionVersion, 'b'.repeat(32));
  assert.equal(f.record.state, 'completed');
});

test('retry after completed response loss returns the same credential without regenerating', async () => {
  const f = fixture();
  const args = { identity, operationId, now: 1000, generatePassword: () => password, adapters: f.adapters };
  const first = await runPasswordResetRecovery(args);
  const second = await runPasswordResetRecovery(args);
  assert.equal(first.temporaryPassword, second.temporaryPassword);
  assert.equal(f.calls.filter(x => x === 'encrypt').length, 1);
  assert.equal(f.calls.filter(x => x === 'updatePassword').length, 1);
  assert.equal(f.record.state, 'completed');
});

test('acknowledgement deletes encrypted credential only after completion', async () => {
  const f = fixture();
  await assert.rejects(
    acknowledgePasswordReset({ identity, operationId, now: 2000, adapters: f.adapters }),
    /completed operation/
  );
  assert.equal(f.encryptedDeleted, false);
  await runPasswordResetRecovery({
    identity, operationId, now: 1000, generatePassword: () => password, adapters: f.adapters
  });
  await acknowledgePasswordReset({ identity, operationId, now: 3000, adapters: f.adapters });
  assert.equal(f.encryptedDeleted, true);
  assert.equal(f.record.acknowledgedAt, 3000);
  assert.equal(f.record.ciphertext, undefined);
  await assert.rejects(runPasswordResetRecovery({
    identity, operationId, now: 4000, generatePassword: () => password, adapters: f.adapters
  }), /already acknowledged/);
  const ackAgain = await acknowledgePasswordReset({ identity, operationId, now: 4000, adapters: f.adapters });
  assert.equal(ackAgain.alreadyAcknowledged, true);
  assert.equal(f.calls.filter(x => x === 'encrypt').length, 1);
});

test('failure after token revocation can safely resume remaining idempotent stages', async () => {
  const f = fixture({ failOnceAt: 'storeRevokeTime' });
  const args = { identity, operationId, now: 1000, generatePassword: () => password, adapters: f.adapters };
  await assert.rejects(runPasswordResetRecovery(args), /injected failure/);
  const result = await runPasswordResetRecovery(args);
  assert.equal(result.passwordChangeRequired, true);
  assert.equal(f.record.state, 'completed');
  assert.equal(f.calls.filter(x => x === 'updatePassword').length, 1);
  assert.equal(f.calls.filter(x => x === 'revokeRefreshTokens').length, 2);
});


test('rejects a state adapter that changes immutable encrypted operation metadata', async () => {
  const f = fixture();
  const advance = f.adapters.advance;
  f.adapters.advance = async (...args) => {
    const updated = await advance(...args);
    return { ...updated, ciphertext: 'substituted-ciphertext' };
  };
  await assert.rejects(runPasswordResetRecovery({
    identity, operationId, now: 1000, generatePassword: () => password, adapters: f.adapters
  }), /durably verified/);
  assert.equal(f.calls.includes('revokeRefreshTokens'), false);
});

test('rejects invalid identity before touching recovery storage', async () => {
  const f = fixture();
  await assert.rejects(runPasswordResetRecovery({
    identity: { ...identity, projectId: 'production' },
    operationId, now: 1000, generatePassword: () => password, adapters: f.adapters
  }), /Invalid recovery orchestration/);
  assert.equal(f.calls.length, 0);
});
