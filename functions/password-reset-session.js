'use strict';

// Only explicit Firebase validation rejections prove the password mutation was not applied.
function isDefinitePasswordUpdateRejection(error) {
  return ['auth/invalid-password', 'auth/invalid-argument'].includes(error && error.code);
}

// Restore only the session fields written by a reset whose password mutation definitely failed.
// The transaction guard prevents this rollback from ever overwriting a newer reset.
async function restorePasswordResetSessionMetadata(sessionMetaRef, ownedSessionVersion, previousMetadata) {
  const result = await sessionMetaRef.transaction((current) => {
    if (!current || current.sessionVersion !== ownedSessionVersion) return;

    const restored = { ...current };
    for (const field of ['sessionVersion', 'revokeTime']) {
      if (previousMetadata && Object.prototype.hasOwnProperty.call(previousMetadata, field)) {
        restored[field] = previousMetadata[field];
      } else {
        delete restored[field];
      }
    }
    return Object.keys(restored).length ? restored : null;
  }, undefined, false);

  if (!result.committed) {
    throw new Error('Password reset session metadata changed before rollback; refusing to overwrite it.');
  }
  return true;
}

module.exports = { isDefinitePasswordUpdateRejection, restorePasswordResetSessionMetadata };
