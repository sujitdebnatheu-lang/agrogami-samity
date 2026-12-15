const test = require('node:test');
const assert = require('node:assert/strict');
const { getPasswordUpdatedAtFromAuthRest } = require('../functions/auth-password-updated-at');

test('uses the caller bearer token and verifies UID before returning password timestamp', async (t) => {
  const originalHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  t.after(() => {
    if (originalHost === undefined) delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    else process.env.FIREBASE_AUTH_EMULATOR_HOST = originalHost;
  });

  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured = { url: String(url), options };
    return {
      ok: true,
      json: async () => ({ users: [{ localId: 'member-uid', passwordUpdatedAt: 1_800_000_000_123 }] })
    };
  });

  const timestamp = await getPasswordUpdatedAtFromAuthRest('Bearer signed-id-token', 'member-uid');
  assert.equal(timestamp, 1_800_000_000_123);
  assert.match(captured.url, /^https:\/\/identitytoolkit\.googleapis\.com\/v1\/accounts:lookup\?key=/);
  assert.deepEqual(JSON.parse(captured.options.body), { idToken: 'signed-id-token' });
  assert.equal(captured.options.method, 'POST');
});

test('rejects missing bearer token, mismatched UID, missing timestamp, and Auth errors', async (t) => {
  await assert.rejects(
    getPasswordUpdatedAtFromAuthRest(undefined, 'member-uid'),
    /Missing Firebase ID token/
  );

  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ users: [{ localId: 'another-uid', passwordUpdatedAt: 1_800_000_000_123 }] })
  }));
  await assert.rejects(
    getPasswordUpdatedAtFromAuthRest('Bearer signed-id-token', 'member-uid'),
    /UID mismatch/
  );

  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ users: [{ localId: 'member-uid' }] })
  }));
  await assert.rejects(
    getPasswordUpdatedAtFromAuthRest('Bearer signed-id-token', 'member-uid'),
    /valid passwordUpdatedAt/
  );

  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 401 }));
  await assert.rejects(
    getPasswordUpdatedAtFromAuthRest('Bearer signed-id-token', 'member-uid'),
    /HTTP 401/
  );
});

test('uses only an Admin-injected timestamp marker in Auth Emulator mode', async (t) => {
  const originalHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  t.after(() => {
    if (originalHost === undefined) delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    else process.env.FIREBASE_AUTH_EMULATOR_HOST = originalHost;
  });

  const timestamp = await getPasswordUpdatedAtFromAuthRest(
    'Bearer emulator-id-token',
    'member-uid',
    { uid: 'member-uid', customClaims: { emulatorTestPasswordUpdatedAt: 1_800_000_000_123 } }
  );
  assert.equal(timestamp, 1_800_000_000_123);
  await assert.rejects(
    getPasswordUpdatedAtFromAuthRest('Bearer emulator-id-token', 'member-uid', {
      uid: 'another-uid',
      customClaims: { emulatorTestPasswordUpdatedAt: 1_800_000_000_123 }
    }),
    /Missing verified Auth Emulator test user/
  );
});
