'use strict';

// Firebase Auth timestamps are milliseconds since the Unix epoch.
// Equality is rejected: the temporary password was already set at the reset cutoff.
function isPasswordUpdatedAfterReset(passwordUpdatedAt, resetAt) {
  return Number.isFinite(passwordUpdatedAt) &&
    Number.isFinite(resetAt) &&
    passwordUpdatedAt > resetAt;
}

module.exports = { isPasswordUpdatedAfterReset };
