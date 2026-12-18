'use strict';

// Concrete Firebase Admin RTDB adapter for the agrogami-test recovery flow.
// This module is wired only by functions-staging/index.js and remains Staging-only.

const { randomBytes } = require('node:crypto');
const {
  isValidIdentity,
  validateEncryptedOperation,
  canAdvanceState
} = require('./recovery-contract');

const STAGING_DATABASE_URL = 'https://agrogami-test-default-rtdb.firebaseio.com';
const STAGING_ROOT = 'agrogami_shromik_samity/secure_v2';
const RECOVERY_ROOT = STAGING_ROOT + '/passwordResetOperations';
const ACTIVE_RECOVERY_ROOT = STAGING_ROOT + '/passwordResetActiveOperations';

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sameIdentity(record, expected) {
  return isPlainObject(record) &&
    record.projectId === expected.projectId &&
    record.uid === expected.uid &&
    record.loginId === expected.loginId &&
    record.operationId === expected.operationId;
}

function hasOnlyOperationFields(record) {
  const allowed = new Set([
    'projectId', 'uid', 'loginId', 'operationId', 'state', 'ciphertext',
    'keyVersion', 'createdAt', 'expiresAt', 'sessionVersion', 'completedAt', 'acknowledgedAt'
  ]);
  return isPlainObject(record) && Object.keys(record).every((key) => allowed.has(key));
}

function sameImmutableFields(current, previous) {
  const fields = [
    'projectId', 'uid', 'loginId', 'operationId', 'ciphertext',
    'keyVersion', 'createdAt', 'expiresAt', 'sessionVersion'
  ];
  return fields.every((field) => current[field] === previous[field]);
}

function createRtdbRecoveryAdapter({ db, auth, kms, randomBytesFn = randomBytes, now = Date.now }) {
  if (!db || typeof db.ref !== 'function' ||
      !auth || typeof auth.updateUser !== 'function' ||
      !kms || typeof kms.encrypt !== 'function' || typeof kms.decrypt !== 'function' ||
      typeof auth.revokeRefreshTokens !== 'function' ||
      typeof auth.getUser !== 'function' ||
      typeof auth.setCustomUserClaims !== 'function' ||
      typeof randomBytesFn !== 'function' || typeof now !== 'function') {
    throw new TypeError('Invalid Staging RTDB recovery adapter dependencies.');
  }
  if (db.app?.options?.databaseURL !== STAGING_DATABASE_URL) {
    throw new TypeError('RTDB adapter refuses a non-Staging database URL.');
  }

  function activeOperationRef(uid) {
    if (typeof uid !== 'string' || !uid.trim()) throw new TypeError('Invalid Staging active-operation UID.');
    return db.ref(`${ACTIVE_RECOVERY_ROOT}/${uid}`);
  }

  async function assertActiveOperation(identity) {
    const current = (await activeOperationRef(identity.uid).get()).val();
    if (!isPlainObject(current) || current.projectId !== 'agrogami-test' ||
        current.uid !== identity.uid || current.loginId !== identity.loginId ||
        current.operationId !== identity.operationId) {
      throw new Error('Staging recovery operation does not own the active member reset slot.');
    }
  }

  async function releaseActiveOperation(identity) {
    const ref = activeOperationRef(identity.uid);
    let conflict = false;
    const result = await ref.transaction((current) => {
      if (current === null || current === undefined) return null;
      if (!isPlainObject(current) || current.projectId !== 'agrogami-test' ||
          current.uid !== identity.uid || current.loginId !== identity.loginId ||
          current.operationId !== identity.operationId) {
        conflict = true;
        return;
      }
      return null;
    }, undefined, false);
    if (conflict || (!result.committed && result.snapshot.val() !== null)) {
      throw new Error('Staging active recovery slot could not be safely released.');
    }
  }

  function operationRef(identity) {
    if (!isValidIdentity(identity)) throw new TypeError('Invalid Staging recovery identity.');
    return db.ref(`${RECOVERY_ROOT}/${identity.uid}/${identity.operationId}`);
  }

  async function load(identity) {
    const snapshot = await operationRef(identity).get();
    const value = snapshot.val();
    return value == null ? null : value;
  }

  async function createIfAbsent(candidate) {
    if (!isValidIdentity(candidate) || !hasOnlyOperationFields(candidate) || !validateEncryptedOperation(candidate, candidate)) {
      throw new TypeError('Invalid encrypted Staging recovery record.');
    }
    const activeRef = activeOperationRef(candidate.uid);
    let activeConflict = false;
    const activeResult = await activeRef.transaction((current) => {
      if (current !== null && current !== undefined) {
        if (isPlainObject(current) && current.projectId === 'agrogami-test' &&
            current.uid === candidate.uid && current.loginId === candidate.loginId &&
            current.operationId === candidate.operationId) return current;
        activeConflict = true;
        return;
      }
      return {
        projectId: candidate.projectId,
        uid: candidate.uid,
        loginId: candidate.loginId,
        operationId: candidate.operationId,
        createdAt: candidate.createdAt,
        expiresAt: candidate.expiresAt
      };
    }, undefined, false);
    const active = activeResult.snapshot.val();
    if (activeConflict || !active || active.operationId !== candidate.operationId ||
        active.loginId !== candidate.loginId || active.uid !== candidate.uid) {
      throw new Error('Another Staging password-reset operation is active for this member.');
    }

    const ref = operationRef(candidate);
    const result = await ref.transaction((current) => {
      if (current !== null && current !== undefined) return;
      return candidate;
    }, undefined, false);
    const saved = result.snapshot.val();
    if (!saved || !sameIdentity(saved, candidate)) {
      throw new Error('A conflicting Staging recovery operation already exists.');
    }
    return result.committed ? saved : null;
  }

  async function advance(expected, previous, nextState, extra = {}) {
    const allowedExtras = {
      session_rotated: ['sessionVersion'],
      password_updated: [],
      sessions_revoked: [],
      completed: ['completedAt']
    };
    if (!isValidIdentity(expected) || !sameIdentity(previous, expected) ||
        !canAdvanceState(previous.state, nextState) || !isPlainObject(extra) ||
        !Object.keys(extra).every((key) => (allowedExtras[nextState] || []).includes(key))) {
      throw new TypeError('Invalid Staging recovery state transition request.');
    }
    const ref = operationRef(expected);
    let conflict = false;
    const result = await ref.transaction((current) => {
      if (!sameIdentity(current, expected) || !hasOnlyOperationFields(current)) {
        conflict = true;
        return;
      }
      // Idempotent retry after a successful transaction whose response was lost.
      if (current.state === nextState) {
        const expectedSnapshot = {
          ...previous,
          ...(nextState === 'session_rotated' ? { sessionVersion: extra.sessionVersion } : {})
        };
        const alreadyMatches = Object.entries(extra).every(([key, value]) => current[key] === value) &&
          sameImmutableFields(current, expectedSnapshot) &&
          validateEncryptedOperation(current, expected);
        if (alreadyMatches) return current;
        conflict = true;
        return;
      }
      if (current.state !== previous.state || !sameImmutableFields(current, previous)) {
        conflict = true;
        return;
      }
      const updated = { ...current, ...extra, state: nextState };
      const expectedSnapshot = {
        ...previous,
        ...(nextState === 'session_rotated' ? { sessionVersion: extra.sessionVersion } : {})
      };
      if (!hasOnlyOperationFields(updated) || !sameImmutableFields(updated, expectedSnapshot) ||
          !validateEncryptedOperation(updated, expected)) {
        conflict = true;
        return;
      }
      return updated;
    }, undefined, false);
    const saved = result.snapshot.val();
    if (!saved || conflict || saved.state !== nextState ||
        !Object.entries(extra).every(([key, value]) => saved[key] === value) ||
        !sameIdentity(saved, expected)) {
      throw new Error('Staging recovery state compare-and-set failed.');
    }
    return saved;
  }

  async function markNeedsReview(expected, previous) {
    if (!isValidIdentity(expected) || !sameIdentity(previous, expected) ||
        !canAdvanceState(previous.state, 'needs_review') ||
        !validateEncryptedOperation(previous, expected)) {
      throw new TypeError('Invalid Staging recovery review request.');
    }
    const ref = operationRef(expected);
    let conflict = false;
    const result = await ref.transaction((current) => {
      if (!sameIdentity(current, expected) || !hasOnlyOperationFields(current)) {
        conflict = true;
        return;
      }
      // A retry after a successful transaction is harmless.
      if (current.state === 'needs_review') {
        if (sameImmutableFields(current, previous) && validateEncryptedOperation(current, expected)) return current;
        conflict = true;
        return;
      }
      if (current.state !== previous.state || !sameImmutableFields(current, previous) ||
          !validateEncryptedOperation(current, expected)) {
        conflict = true;
        return;
      }
      return { ...current, state: 'needs_review' };
    }, undefined, false);
    const saved = result.snapshot.val();
    if (!saved || conflict || saved.state !== 'needs_review' ||
        !sameIdentity(saved, expected) || !sameImmutableFields(saved, previous) ||
        !validateEncryptedOperation(saved, expected)) {
      throw new Error('Staging recovery review state was not durably stored.');
    }
    return saved;
  }

  async function rotateSessionVersion(uid, operationId, loginId) {
    if (typeof uid !== 'string' || !uid.trim() ||
        typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(operationId)) {
      throw new TypeError('Invalid Staging session-version rotation identity.');
    }
    if (typeof loginId !== 'string' || !/^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(loginId)) {
      throw new TypeError('Invalid Staging session-version login ID.');
    }
    await assertActiveOperation({ uid, loginId, operationId });
    const ref = db.ref(`${STAGING_ROOT}/sessionMetadata/${uid}`);
    const proposed = randomBytesFn(16).toString('hex');
    const result = await ref.transaction((current) => {
      const metadata = isPlainObject(current) ? current : {};
      if (metadata.sessionOperationId === operationId) {
        return metadata;
      }
      return {
        ...metadata,
        sessionVersion: proposed,
        sessionOperationId: operationId,
        revokeTime: Math.floor(now() / 1000)
      };
    }, undefined, false);
    const saved = result.snapshot.val();
    if (!saved || saved.sessionOperationId !== operationId ||
        typeof saved.sessionVersion !== 'string' || !/^[a-f0-9]{32}$/.test(saved.sessionVersion)) {
      throw new Error('Staging session-version rotation could not be verified.');
    }
    return saved.sessionVersion;
  }

  async function updatePassword(uid, password) {
    await auth.updateUser(uid, { password });
  }

  async function revokeRefreshTokens(uid) {
    await auth.revokeRefreshTokens(uid);
  }

  async function getTokensValidAfterTime(uid) {
    const user = await auth.getUser(uid);
    const parsed = Date.parse(user.tokensValidAfterTime);
    if (!Number.isFinite(parsed)) throw new Error('Staging token revocation timestamp is invalid.');
    return Math.floor(parsed / 1000);
  }

  async function storeRevokeTime(uid, validAfter, operationId, sessionVersion, loginId) {
    if (typeof uid !== 'string' || !uid || !Number.isSafeInteger(validAfter) || validAfter <= 0 ||
        typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(operationId) ||
        typeof sessionVersion !== 'string' || !/^[a-f0-9]{32}$/.test(sessionVersion)) {
      throw new TypeError('Invalid Staging revoke-time update.');
    }
    if (typeof loginId !== 'string' || !/^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(loginId)) {
      throw new TypeError('Invalid Staging revoke-time login ID.');
    }
    await assertActiveOperation({ uid, loginId, operationId });
    const ref = db.ref(`${STAGING_ROOT}/sessionMetadata/${uid}`);
    const result = await ref.transaction((current) => {
      if (!isPlainObject(current) || current.sessionOperationId !== operationId ||
          current.sessionVersion !== sessionVersion) return;
      return { ...current, revokeTime: Math.max(Number(current.revokeTime) || 0, validAfter) };
    }, undefined, false);
    if (!result.committed || result.snapshot.val()?.sessionOperationId !== operationId ||
        result.snapshot.val()?.sessionVersion !== sessionVersion ||
        Number(result.snapshot.val()?.revokeTime) < validAfter) {
      throw new Error('Staging revoke-time metadata was not durably stored.');
    }
  }

  async function setForcedPasswordChangeClaims(uid, operationId, sessionVersion, loginId) {
    if (typeof uid !== 'string' || !uid ||
        typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(operationId) ||
        typeof sessionVersion !== 'string' || !/^[a-f0-9]{32}$/.test(sessionVersion)) {
      throw new TypeError('Invalid Staging forced-password-change claim request.');
    }
    if (typeof loginId !== 'string' || !/^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(loginId)) {
      throw new TypeError('Invalid Staging forced-password-change login ID.');
    }
    await assertActiveOperation({ uid, loginId, operationId });
    const metadata = (await db.ref(`${STAGING_ROOT}/sessionMetadata/${uid}`).get()).val();
    if (!metadata || metadata.sessionOperationId !== operationId ||
        metadata.sessionVersion !== sessionVersion) {
      throw new Error('Staging session metadata does not match the recovery operation.');
    }
    const user = await auth.getUser(uid);
    await auth.setCustomUserClaims(uid, {
      ...(user.customClaims || {}),
      mustChangePassword: true,
      sessionVersion,
      passwordResetAt: now()
    });
  }

  async function acknowledgeEncryptedCredential(expected, previous, acknowledgedAt) {
    if (!isValidIdentity(expected) || !sameIdentity(previous, expected) ||
        previous.state !== 'completed' || !Number.isSafeInteger(acknowledgedAt) ||
        acknowledgedAt < previous.completedAt) {
      throw new TypeError('Invalid Staging credential acknowledgement request.');
    }
    const ref = operationRef(expected);
    let conflict = false;
    const result = await ref.transaction((current) => {
      if (!sameIdentity(current, expected) || !hasOnlyOperationFields(current) ||
          current.state !== 'completed' || current.completedAt !== previous.completedAt) {
        conflict = true;
        return;
      }
      if (current.acknowledgedAt !== undefined && current.ciphertext === undefined && current.keyVersion === undefined) return current;
      if (!sameImmutableFields(current, previous)) { conflict = true; return; }
      const tombstone = { ...current, acknowledgedAt };
      delete tombstone.ciphertext;
      delete tombstone.keyVersion;
      return tombstone;
    }, undefined, false);
    const saved = result.snapshot.val();
    if (!saved || conflict || saved.acknowledgedAt === undefined ||
        saved.ciphertext !== undefined || saved.keyVersion !== undefined ||
        !sameIdentity(saved, expected)) {
      throw new Error('Staging credential tombstone was not durably stored.');
    }
    await releaseActiveOperation(expected);
    return saved;
  }

  return Object.freeze({
    encrypt: kms.encrypt,
    decrypt: kms.decrypt,
    load,
    createIfAbsent,
    advance,
    markNeedsReview,
    rotateSessionVersion,
    updatePassword,
    revokeRefreshTokens,
    getTokensValidAfterTime,
    storeRevokeTime,
    setForcedPasswordChangeClaims,
    acknowledgeEncryptedCredential
  });
}

module.exports = {
  STAGING_DATABASE_URL,
  STAGING_ROOT,
  RECOVERY_ROOT,
  ACTIVE_RECOVERY_ROOT,
  createRtdbRecoveryAdapter
};
