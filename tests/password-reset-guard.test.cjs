const test = require('node:test');
const assert = require('node:assert/strict');
const { isPasswordUpdatedAfterReset } = require('../functions/password-reset-guard');

test('temporary password timestamp cannot clear forced password change', () => {
  const resetCutoff = 1_800_000_000_000;
  assert.equal(isPasswordUpdatedAfterReset(resetCutoff, resetCutoff), false,
    'the temporary password timestamp equals the reset cutoff and must be rejected');
  assert.equal(isPasswordUpdatedAfterReset(resetCutoff - 1, resetCutoff), false,
    'a password timestamp before reset must be rejected');
  assert.equal(isPasswordUpdatedAfterReset(resetCutoff + 1, resetCutoff), true,
    'only a later password update may clear the forced-change flag');
  assert.equal(isPasswordUpdatedAfterReset(Number.NaN, resetCutoff), false);
  assert.equal(isPasswordUpdatedAfterReset(resetCutoff + 1, Number.NaN), false);
});
