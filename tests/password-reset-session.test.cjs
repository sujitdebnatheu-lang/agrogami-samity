const test = require('node:test');
const assert = require('node:assert/strict');
const { isDefinitePasswordUpdateRejection, restorePasswordResetSessionMetadata } = require('../functions/password-reset-session');

function makeRef(initialValue) {
  let value = initialValue == null ? null : structuredClone(initialValue);
  return {
    async transaction(update) {
      const next = update(value == null ? null : structuredClone(value));
      if (next === undefined) return { committed: false, snapshot: { val: () => value } };
      value = next == null ? null : structuredClone(next);
      return { committed: true, snapshot: { val: () => value } };
    },
    value: () => value == null ? null : structuredClone(value)
  };
}

test('restores the previous session version and revoke time after password update failure', async () => {
  const previous = { sessionVersion: 'old-version', revokeTime: 100, unrelated: 'keep-me' };
  const ref = makeRef({ sessionVersion: 'new-version', revokeTime: 200, unrelated: 'keep-me' });
  await restorePasswordResetSessionMetadata(ref, 'new-version', previous);
  assert.deepEqual(ref.value(), previous);
});

test('removes newly introduced session fields when no previous metadata existed', async () => {
  const ref = makeRef({ sessionVersion: 'new-version', revokeTime: 200, unrelated: 'preserve' });
  await restorePasswordResetSessionMetadata(ref, 'new-version', null);
  assert.deepEqual(ref.value(), { unrelated: 'preserve' });
});

test('refuses to roll back a newer reset session version', async () => {
  const ref = makeRef({ sessionVersion: 'newer-version', revokeTime: 300 });
  await assert.rejects(
    restorePasswordResetSessionMetadata(ref, 'old-owned-version', { sessionVersion: 'previous-version', revokeTime: 100 }),
    /refusing to overwrite/
  );
  assert.deepEqual(ref.value(), { sessionVersion: 'newer-version', revokeTime: 300 });
});

test('only explicit Firebase validation rejections permit session rollback', () => {
  assert.equal(isDefinitePasswordUpdateRejection({ code: 'auth/invalid-password' }), true);
  assert.equal(isDefinitePasswordUpdateRejection({ code: 'auth/invalid-argument' }), true);
  assert.equal(isDefinitePasswordUpdateRejection({ code: 'auth/internal-error' }), false);
  assert.equal(isDefinitePasswordUpdateRejection({ code: 'auth/network-request-failed' }), false);
  assert.equal(isDefinitePasswordUpdateRejection(new Error('connection timed out')), false);
});
