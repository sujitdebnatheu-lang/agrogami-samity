'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRtdbRecoveryAdapter, STAGING_DATABASE_URL } = require('./rtdb-recovery-adapter');
const { createKmsPasswordAdapter } = require('./kms-password-adapter');
const { runPasswordResetRecovery, acknowledgePasswordReset } = require('./recovery-orchestrator');

const identity = {
  projectId: 'agrogami-test',
  uid: 'staging-member-uid',
  loginId: 'member07',
  operationId: 'A'.repeat(43)
};
const keyName = 'projects/agrogami-test/locations/global/keyRings/staging/cryptoKeys/password-reset';
const keyVersion = keyName + '/cryptoKeyVersions/1';
const password = 'stable-password-used-by-integrated-adapter-test';
const crc32c = {
  calculate(data) {
    return [...data].reduce((sum, byte) => (sum + byte) >>> 0, 0);
  }
};

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function fakeDatabase() {
  const values = new Map();
  return {
    app: { options: { databaseURL: STAGING_DATABASE_URL } },
    ref(path) {
      return {
        async get() {
          return { val: () => clone(values.get(path) ?? null) };
        },
        async transaction(update) {
          const before = clone(values.get(path) ?? null);
          const next = update(before);
          if (next === undefined) return { committed: false, snapshot: { val: () => clone(before) } };
          values.set(path, clone(next));
          return { committed: true, snapshot: { val: () => clone(next) } };
        }
      };
    },
    values
  };
}

function buildFixture() {
  const db = fakeDatabase();
  const authCalls = [];
  const user = {
    tokensValidAfterTime: new Date(5000).toISOString(),
    customClaims: { keepThisClaim: true }
  };
  const auth = {
    async updateUser(uid, update) { authCalls.push(['updateUser', uid, update]); },
    async revokeRefreshTokens(uid) { authCalls.push(['revokeRefreshTokens', uid]); },
    async getUser(uid) { authCalls.push(['getUser', uid]); return user; },
    async setCustomUserClaims(uid, claims) {
      authCalls.push(['setCustomUserClaims', uid, claims]);
      user.customClaims = claims;
    }
  };
  let encryptedPassword;
  const kmsClient = {
    async encrypt(request) {
      encryptedPassword = request.plaintext.toString('utf8');
      const ciphertext = Buffer.from('opaque-test-ciphertext');
      return [{
        name: keyVersion,
        ciphertext,
        verifiedPlaintextCrc32c: true,
        verifiedAdditionalAuthenticatedDataCrc32c: true,
        ciphertextCrc32c: { value: crc32c.calculate(ciphertext) }
      }];
    },
    async decrypt(request) {
      assert.equal(request.name, keyVersion);
      assert.equal(request.additionalAuthenticatedData.toString('utf8').includes(identity.operationId), true);
      const plaintext = Buffer.from(encryptedPassword, 'utf8');
      return [{
        plaintext,
        verifiedCiphertextCrc32c: true,
        verifiedAdditionalAuthenticatedDataCrc32c: true,
        plaintextCrc32c: { value: crc32c.calculate(plaintext) }
      }];
    }
  };
  const kms = createKmsPasswordAdapter({ client: kmsClient, crc32c, keyName });
  const adapters = createRtdbRecoveryAdapter({
    db,
    auth,
    kms,
    randomBytesFn: () => Buffer.from('0123456789abcdef'),
    now: () => 10_000
  });
  return { db, authCalls, adapters, kms };
}

test('concrete RTDB, KMS and Firebase adapters complete, retry and acknowledge one operation', async () => {
  const f = buildFixture();
  const args = {
    identity: {
      projectId: identity.projectId,
      uid: identity.uid,
      loginId: identity.loginId
    },
    operationId: identity.operationId,
    now: 2000,
    generatePassword: () => password,
    adapters: f.adapters
  };

  const first = await runPasswordResetRecovery(args);
  assert.equal(first.temporaryPassword, password);
  assert.equal(first.passwordChangeRequired, true);
  const second = await runPasswordResetRecovery(args);
  assert.equal(second.temporaryPassword, first.temporaryPassword);

  const recordPath = 'agrogami_shromik_samity/secure_v2/passwordResetOperations/' +
    identity.uid + '/' + identity.operationId;
  const stored = f.db.values.get(recordPath);
  assert.equal(stored.state, 'completed');
  assert.equal(stored.ciphertext.length > 0, true);
  assert.equal(stored.keyVersion, keyVersion);
  assert.equal(Object.hasOwn(stored, 'temporaryPassword'), false);
  assert.equal(Object.hasOwn(stored, 'password'), false);
  assert.equal(f.authCalls.filter(call => call[0] === 'updateUser').length, 1);
  assert.equal(f.authCalls.filter(call => call[0] === 'revokeRefreshTokens').length, 1);
  const claims = f.authCalls.find(call => call[0] === 'setCustomUserClaims')[2];
  assert.equal(claims.keepThisClaim, true);
  assert.equal(claims.mustChangePassword, true);
  assert.equal(claims.sessionVersion, stored.sessionVersion);

  const acknowledged = await acknowledgePasswordReset({
    identity: args.identity,
    operationId: identity.operationId,
    now: 3000,
    adapters: f.adapters
  });
  assert.equal(acknowledged.success, true);
  const tombstone = f.db.values.get(recordPath);
  assert.equal(tombstone.state, 'completed');
  assert.equal(tombstone.acknowledgedAt, 3000);
  assert.equal(tombstone.ciphertext, undefined);
  assert.equal(tombstone.keyVersion, undefined);
  assert.equal(tombstone.operationId, identity.operationId);
  await assert.rejects(runPasswordResetRecovery(args), /already acknowledged/);
});
