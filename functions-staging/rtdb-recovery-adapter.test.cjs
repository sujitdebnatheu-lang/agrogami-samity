'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRtdbRecoveryAdapter, STAGING_DATABASE_URL } = require('./rtdb-recovery-adapter');

const identity = {
  projectId: 'agrogami-test',
  uid: 'staging-member-uid',
  loginId: 'member07',
  operationId: 'A'.repeat(43)
};
const keyVersion = 'projects/agrogami-test/locations/global/keyRings/staging/cryptoKeys/password-reset/cryptoKeyVersions/1';

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function fakeDatabase(databaseURL = STAGING_DATABASE_URL) {
  const values = new Map();
  function ref(path) {
    return {
      async get() {
        return { val: () => clone(values.get(path) ?? null) };
      },
      async transaction(update) {
        const before = clone(values.get(path) ?? null);
        const next = update(before);
        if (next === undefined) {
          return { committed: false, snapshot: { val: () => clone(before) } };
        }
        values.set(path, clone(next));
        return { committed: true, snapshot: { val: () => clone(next) } };
      }
    };
  }
  return {
    app: { options: { databaseURL } },
    ref,
    values
  };
}

function fixture(databaseURL) {
  const db = fakeDatabase(databaseURL);
  const authCalls = [];
  const users = new Map([['staging-member-uid', {
    tokensValidAfterTime: new Date(5000).toISOString(),
    customClaims: { existingClaim: true }
  }]]);
  const auth = {
    async updateUser(uid, update) { authCalls.push(['updateUser', uid, update]); },
    async revokeRefreshTokens(uid) { authCalls.push(['revokeRefreshTokens', uid]); },
    async getUser(uid) {
      authCalls.push(['getUser', uid]);
      return users.get(uid);
    },
    async setCustomUserClaims(uid, claims) {
      authCalls.push(['setCustomUserClaims', uid, claims]);
      users.set(uid, { ...users.get(uid), customClaims: claims });
    }
  };
  const kms = {
    async encrypt(password, expected) {
      assert.equal(expected.operationId, identity.operationId);
      return { ciphertext: 'encrypted-only', keyVersion };
    },
    async decrypt(record, expected) {
      assert.equal(record.ciphertext, 'encrypted-only');
      assert.equal(expected.uid, identity.uid);
      return 'temporary-password-that-is-long-enough';
    }
  };
  const adapter = createRtdbRecoveryAdapter({
    db, auth, kms,
    randomBytesFn: () => Buffer.from('0123456789abcdef'),
    now: () => 9000
  });
  return { db, auth, authCalls, adapter };
}

async function createPrepared(adapter, overrides = {}) {
  const record = {
    ...identity,
    state: 'prepared',
    ciphertext: 'encrypted-only',
    keyVersion,
    createdAt: 1000,
    expiresAt: 90000,
    ...overrides
  };
  await adapter.createIfAbsent(record);
  return record;
}

async function createCompleted(adapter) {
  const record = {
    ...identity,
    state: 'prepared',
    ciphertext: 'encrypted-only',
    keyVersion,
    createdAt: 1000,
    expiresAt: 90000
  };
  await adapter.createIfAbsent(record);
  const sessionVersion = await adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId);
  let current = await adapter.load(identity);
  current = await adapter.advance(identity, current, 'session_rotated', { sessionVersion });
  current = await adapter.advance(identity, current, 'password_updated');
  current = await adapter.advance(identity, current, 'sessions_revoked');
  current = await adapter.advance(identity, current, 'completed', { completedAt: 2000 });
  return current;
}

test('refuses a database URL outside the isolated Staging project', () => {
  const db = fakeDatabase('https://production-default-rtdb.firebaseio.com');
  assert.throws(() => createRtdbRecoveryAdapter({
    db,
    auth: { updateUser() {}, revokeRefreshTokens() {}, getUser() {}, setCustomUserClaims() {} },
    kms: { encrypt() {}, decrypt() {} }
  }), /non-Staging/);
});

test('persists encrypted operation atomically and exposes KMS adapter methods', async () => {
  const f = fixture();
  const candidate = {
    ...identity,
    state: 'prepared',
    ciphertext: 'encrypted-only',
    keyVersion,
    createdAt: 1000,
    expiresAt: 90000
  };
  const first = await f.adapter.createIfAbsent(candidate);
  const second = await f.adapter.createIfAbsent(candidate);
  assert.equal(first.state, 'prepared');
  assert.equal(second, null);
  assert.equal(typeof f.adapter.encrypt, 'function');
  assert.equal(typeof f.adapter.decrypt, 'function');
  assert.deepEqual(await f.adapter.load(identity), candidate);
});

test('only one active operation is allowed per member until acknowledgement', async () => {
  const f = fixture();
  const first = {
    ...identity, state: 'prepared', ciphertext: 'first-encrypted', keyVersion,
    createdAt: 1000, expiresAt: 90000
  };
  await f.adapter.createIfAbsent(first);
  const secondOperationId = Buffer.alloc(32, 1).toString('base64url');
  const second = {
    ...identity, operationId: secondOperationId, state: 'prepared',
    ciphertext: 'second-encrypted', keyVersion, createdAt: 1100, expiresAt: 90100
  };
  await assert.rejects(f.adapter.createIfAbsent(second), /Another Staging password-reset operation is active/);

  const version = await f.adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId);
  let current = await f.adapter.load(identity);
  current = await f.adapter.advance(identity, current, 'session_rotated', { sessionVersion: version });
  current = await f.adapter.advance(identity, current, 'password_updated');
  current = await f.adapter.advance(identity, current, 'sessions_revoked');
  current = await f.adapter.advance(identity, current, 'completed', { completedAt: 2000 });
  await f.adapter.acknowledgeEncryptedCredential(identity, current, 3000);

  const created = await f.adapter.createIfAbsent(second);
  assert.equal(created.state, 'prepared');
  await assert.rejects(
    f.adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId),
    /does not own the active member reset slot/
  );
});

test('session version rotation is idempotent for the same operation ID', async () => {
  const f = fixture();
  await createPrepared(f.adapter);
  const first = await f.adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId);
  const second = await f.adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId);
  assert.equal(first, second);
  const metadata = (await f.db.ref('agrogami_shromik_samity/secure_v2/sessionMetadata/' + identity.uid).get()).val();
  assert.equal(metadata.sessionOperationId, identity.operationId);
  assert.equal(metadata.sessionVersion, first);
});

test('compare-and-set refuses stale state and preserves immutable encrypted fields', async () => {
  const f = fixture();
  const prepared = {
    ...identity, state: 'prepared', ciphertext: 'encrypted-only', keyVersion,
    createdAt: 1000, expiresAt: 90000
  };
  await f.adapter.createIfAbsent(prepared);
  const sessionVersion = await f.adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId);
  const rotated = await f.adapter.advance(identity, prepared, 'session_rotated', { sessionVersion });
  assert.equal(rotated.state, 'session_rotated');
  const repeated = await f.adapter.advance(identity, prepared, 'session_rotated', { sessionVersion });
  assert.deepEqual(repeated, rotated);
  await assert.rejects(
    f.adapter.advance(identity, prepared, 'session_rotated', { sessionVersion, ciphertext: 'tampered' }),
    /Invalid Staging recovery state transition/
  );
  const altered = { ...rotated, ciphertext: 'tampered' };
  await assert.rejects(
    f.adapter.advance(identity, altered, 'password_updated'),
    /compare-and-set/
  );
});

test('needs-review transition is durably verified and safely idempotent', async () => {
  const f = fixture();
  const prepared = {
    ...identity, state: 'prepared', ciphertext: 'encrypted-only', keyVersion,
    createdAt: 1000, expiresAt: 90000
  };
  await f.adapter.createIfAbsent(prepared);
  const first = await f.adapter.markNeedsReview(identity, prepared);
  assert.equal(first.state, 'needs_review');
  const repeated = await f.adapter.markNeedsReview(identity, prepared);
  assert.deepEqual(repeated, first);
  await assert.rejects(
    f.adapter.markNeedsReview(identity, { ...prepared, ciphertext: 'tampered' }),
    /review (request|state)/
  );
});

test('revoke-time write is bound to the exact operation and session version', async () => {
  const f = fixture();
  await createPrepared(f.adapter);
  const version = await f.adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId);
  await f.adapter.storeRevokeTime(identity.uid, 5000, identity.operationId, version, identity.loginId);
  await assert.rejects(
    f.adapter.storeRevokeTime(identity.uid, 6000, 'B'.repeat(43), version, identity.loginId),
    /active member reset slot/
  );
  await assert.rejects(
    f.adapter.storeRevokeTime(identity.uid, 6000, identity.operationId, 'c'.repeat(32), identity.loginId),
    /not durably stored/
  );
});

test('acknowledgement atomically removes ciphertext but retains replay-preventing tombstone', async () => {
  const f = fixture();
  const completed = await createCompleted(f.adapter);
  const tombstone = await f.adapter.acknowledgeEncryptedCredential(identity, completed, 3000);
  assert.equal(tombstone.state, 'completed');
  assert.equal(tombstone.acknowledgedAt, 3000);
  assert.equal(tombstone.ciphertext, undefined);
  assert.equal(tombstone.keyVersion, undefined);
  assert.equal(tombstone.operationId, identity.operationId);
  const repeated = await f.adapter.acknowledgeEncryptedCredential(identity, completed, 4000);
  assert.deepEqual(repeated, tombstone);
  const loaded = await f.adapter.load(identity);
  assert.equal(loaded.acknowledgedAt, 3000);
  assert.equal(loaded.ciphertext, undefined);
});

test('Firebase Auth actions and claims preserve existing claims and enforce operation metadata', async () => {
  const f = fixture();
  await createPrepared(f.adapter);
  const version = await f.adapter.rotateSessionVersion(identity.uid, identity.operationId, identity.loginId);
  await f.adapter.updatePassword(identity.uid, 'temporary-password-that-is-long-enough');
  await f.adapter.revokeRefreshTokens(identity.uid);
  assert.equal(await f.adapter.getTokensValidAfterTime(identity.uid), 5);
  await f.adapter.storeRevokeTime(identity.uid, 5, identity.operationId, version, identity.loginId);
  await f.adapter.setForcedPasswordChangeClaims(identity.uid, identity.operationId, version, identity.loginId);
  const claimCall = f.authCalls.find((call) => call[0] === 'setCustomUserClaims');
  assert.equal(claimCall[2].existingClaim, true);
  assert.equal(claimCall[2].mustChangePassword, true);
  assert.equal(claimCall[2].sessionVersion, version);
  await assert.rejects(
    f.adapter.setForcedPasswordChangeClaims(identity.uid, 'B'.repeat(43), version, identity.loginId),
    /active member reset slot/
  );
});
