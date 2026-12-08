const test = require('node:test');
const assert = require('node:assert/strict');

// These tests run only inside Firebase Auth, Realtime Database and Functions emulators.
process.env.GCLOUD_PROJECT = 'agrogami-shromik-samity-emulator';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';

const { initializeApp, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { buildCompletedMonths, dhakaYearMonth, expectedPerMember } = require('../functions/accounting');

const PROJECT_ID = process.env.GCLOUD_PROJECT;
const ADMIN_UID = 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const MEMBER01_UID = 'l6FoNN6fSuc2cPhXwi6rO9dSNSk2';
const ROOT = 'agrogami_shromik_samity';
const LEGACY_PATH = `${ROOT}/live_data_v1`;
const V2_PATH = `${ROOT}/secure_v2`;
const API_KEY = 'fake-api-key';
const FUNCTION_BASE = `http://127.0.0.1:5001/${PROJECT_ID}/us-central1`;

const app = getApps()[0] || initializeApp({
  projectId: PROJECT_ID,
  databaseURL: `http://127.0.0.1:9000?ns=${PROJECT_ID}`
});
const auth = getAuth(app);
const db = getDatabase(app);

test.after(async () => {
  await app.delete();
});

async function signIn(email, password) {
  const response = await fetch(
    `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
      signal: AbortSignal.timeout(30000)
    }
  );
  const body = await response.json();
  assert.equal(response.ok, true, JSON.stringify(body));
  return body.idToken;
}

async function callFunction(name, idToken, data = {}) {
  const response = await fetch(`${FUNCTION_BASE}/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(idToken ? { authorization: `Bearer ${idToken}` } : {})
    },
    body: JSON.stringify({ data }),
    signal: AbortSignal.timeout(60000)
  });
  const body = await response.json();
  return { response, body };
}

test('full Auth + RTDB migration flow works safely in local emulators', { timeout: 180000 }, async () => {
  const stamp = Date.now();
  const adminEmail = `emulator-admin-${stamp}@example.test`;
  const adminPassword = 'EmulatorAdmin!123';
  const member01Email = 'member01@agrogami-shromik-samity.firebaseapp.com';
  const existingPassword = 'ExistingMember01!';

  const monthCodes = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const nowDhaka = dhakaYearMonth();
  const currentMonthKey = monthCodes[nowDhaka.month - 1] + String(nowDhaka.year).slice(-2);
  const nextMonthIndex = nowDhaka.year * 12 + nowDhaka.month;
  const nextMonthYear = Math.floor(nextMonthIndex / 12);
  const nextMonthNumber = nextMonthIndex % 12;
  const nextMonthKey = monthCodes[nextMonthNumber] + String(nextMonthYear).slice(-2);

  const members = Array.from({ length: 27 }, (_, i) => {
    const id = i + 1;
    return {
      id,
      name: `পরীক্ষা সদস্য ${id}`,
      role: id === 1 ? 'অ্যাডমিন' : 'সাধারণ সদস্য',
      phone: '',
      password: `legacy-shared-secret-${id}`,
      months: { apr25: 200, [currentMonthKey]: 500, [nextMonthKey]: 500 },
      rentDue: id === 1 ? 25 : 0
    };
  });
  const legacy = {
    members,
    vehicleCost: 1234,
    bankBalance: 5678,
    vehicleLogs: [{ income: 300, expense: 100 }],
    expectedPerMember: 1
  };

  const safeLegacy = {
    ...legacy,
    members: members.map(({ password, ...member }) => member)
  };

  // Create fixed emulator identities. Nothing here connects to production Firebase.
  await auth.createUser({ uid: ADMIN_UID, email: adminEmail, password: adminPassword });
  await auth.createUser({
    uid: MEMBER01_UID,
    email: member01Email,
    password: existingPassword,
    emailVerified: true
  });

  const adminToken = await signIn(adminEmail, adminPassword);
  const memberToken = await signIn(member01Email, existingPassword);

  const stageDenied = await callFunction('stageLegacyBackup', memberToken, { backup: legacy });
  assert.equal(stageDenied.response.ok, false, 'a normal member must not stage a backup');

  const invalidBackup = {
    ...legacy,
    members: legacy.members.map((member, index) => index === 26 ? { ...member, id: 26 } : member)
  };
  const invalidStage = await callFunction('stageLegacyBackup', adminToken, { backup: invalidBackup });
  assert.equal(invalidStage.response.ok, false, 'invalid member IDs must stop backup staging');
  assert.equal((await db.ref(LEGACY_PATH).get()).exists(), false, 'invalid backup must not be written');

  const stage = await callFunction('stageLegacyBackup', adminToken, { backup: legacy });
  assert.equal(stage.response.ok, true, JSON.stringify(stage.body));
  assert.equal(stage.body.result.success, true);
  assert.equal(stage.body.result.memberCount, 27);
  assert.equal(stage.body.result.removedPasswordFields, 27);
  assert.deepEqual((await db.ref(LEGACY_PATH).get()).val(), safeLegacy);
  assert.equal(JSON.stringify((await db.ref(LEGACY_PATH).get()).val()).includes('legacy-shared-secret'), false);

  const denied = await callFunction('provisionMembers', memberToken);
  assert.equal(denied.response.ok, false, 'a normal member must not provision accounts');

  const provision = await callFunction('provisionMembers', adminToken);
  assert.equal(provision.response.ok, true, JSON.stringify(provision.body));
  const provisionResult = provision.body.result;
  assert.equal(provisionResult.success, true);
  assert.equal(provisionResult.count, 27);

  const created = provisionResult.results.filter(item => item.status === 'created_with_unique_temporary_password');
  assert.equal(created.length, 26, 'only missing accounts 02–27 should be created');
  assert.equal(new Set(created.map(item => item.temporaryPassword)).size, 26, 'every new account gets a distinct password');
  assert.ok(created.every(item => typeof item.temporaryPassword === 'string' && item.temporaryPassword.length >= 32));
  assert.ok(provisionResult.results.find(item => item.loginId === 'member01').status === 'existing_account_preserved');

  // Bulk password reset is admin-only and preserves all 27 existing UIDs.
  const bulkDenied = await callFunction('resetAllMemberPasswords', memberToken);
  assert.equal(bulkDenied.response.ok, false, 'a normal member must not reset all passwords');
  const beforeUidMap = (await db.ref(`${V2_PATH}/memberUidMap`).get()).val();
  const bulkReset = await callFunction('resetAllMemberPasswords', adminToken);
  assert.equal(bulkReset.response.ok, true, JSON.stringify(bulkReset.body));
  const bulkResult = bulkReset.body.result;
  assert.equal(bulkResult.success, true);
  assert.equal(bulkResult.updatedCount, 27);
  assert.equal(bulkResult.credentials.length, 27);
  assert.equal(new Set(bulkResult.credentials.map(item => item.temporaryPassword)).size, 27);
  assert.deepEqual((await db.ref(`${V2_PATH}/memberUidMap`).get()).val(), beforeUidMap);
  assert.equal(JSON.stringify((await db.ref(V2_PATH).get()).val()).includes('temporaryPassword'), false,
    'plaintext passwords must not be stored in Realtime Database');
  for (const credential of bulkResult.credentials) {
    const email = `${credential.loginId}@agrogami-shromik-samity.firebaseapp.com`;
    const freshToken = await signIn(email, credential.temporaryPassword);
    assert.ok(freshToken, `${credential.loginId} should sign in with its new password`);
  }
  const repeatStage = await callFunction('stageLegacyBackup', adminToken, { backup: legacy });
  assert.equal(repeatStage.response.ok, true, 'identical backup staging should be safely repeatable');
  assert.equal(repeatStage.body.result.alreadyStaged, true);
  const conflictingBackup = { ...legacy, bankBalance: legacy.bankBalance + 1 };
  const conflictingStage = await callFunction('stageLegacyBackup', adminToken, { backup: conflictingBackup });
  assert.equal(conflictingStage.response.ok, false, 'a different backup must never overwrite the staged source');
  assert.deepEqual((await db.ref(LEGACY_PATH).get()).val(), safeLegacy);

  const uidMap = (await db.ref(`${V2_PATH}/memberUidMap`).get()).val();
  const userMap = (await db.ref(`${V2_PATH}/userMap`).get()).val();
  assert.equal(Object.keys(uidMap).length, 27);
  assert.equal(Object.keys(userMap).length, 27);
  assert.equal(uidMap.member01, MEMBER01_UID);
  assert.equal(new Set(Object.values(uidMap)).size, 27);

  // A lost password response can be recovered safely by issuing a fresh password.
  const resetDenied = await callFunction('resetMemberPassword', memberToken, { loginId: 'member02' });
  assert.equal(resetDenied.response.ok, false, 'a normal member must not reset another account password');

  const firstReset = await callFunction('resetMemberPassword', adminToken, { loginId: 'member02' });
  assert.equal(firstReset.response.ok, true, JSON.stringify(firstReset.body));
  const firstTemporaryPassword = firstReset.body.result.temporaryPassword;
  assert.equal(firstReset.body.result.loginId, 'member02');
  assert.equal(typeof firstTemporaryPassword, 'string');
  assert.ok(firstTemporaryPassword.length >= 32);
  assert.equal((await signIn('member02@agrogami-shromik-samity.firebaseapp.com', firstTemporaryPassword)).length > 0, true);

  const secondReset = await callFunction('resetMemberPassword', adminToken, { loginId: 'member02' });
  assert.equal(secondReset.response.ok, true, JSON.stringify(secondReset.body));
  const secondTemporaryPassword = secondReset.body.result.temporaryPassword;
  assert.notEqual(secondTemporaryPassword, firstTemporaryPassword, 'retry must issue a fresh password');
  const oldPasswordAttempt = await fetch(
    `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'member02@agrogami-shromik-samity.firebaseapp.com',
        password: firstTemporaryPassword,
        returnSecureToken: true
      })
    }
  );
  assert.equal(oldPasswordAttempt.ok, false, 'the previous reset password must stop working');
  assert.ok((await signIn('member02@agrogami-shromik-samity.firebaseapp.com', secondTemporaryPassword)).length > 0);

  const storedMappings = JSON.stringify({
    uidMap: (await db.ref(`${V2_PATH}/memberUidMap`).get()).val(),
    userMap: (await db.ref(`${V2_PATH}/userMap`).get()).val()
  });
  assert.equal(storedMappings.includes(firstTemporaryPassword), false);
  assert.equal(storedMappings.includes(secondTemporaryPassword), false, 'plaintext passwords must never be stored in RTDB');

  // Bulk reset must rotate member01 too; the old password must stop working.
  const oldPasswordLogin = await fetch(
    `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: member01Email, password: existingPassword, returnSecureToken: true })
    }
  );
  assert.equal(oldPasswordLogin.ok, false, 'member01 old password must stop working after bulk reset');
  const member01Credential = bulkResult.credentials.find(item => item.loginId === 'member01');
  assert.ok(member01Credential);
  assert.ok((await signIn(member01Email, member01Credential.temporaryPassword)).length > 0);

  const migration = await callFunction('migrateLegacyData', adminToken);
  assert.equal(migration.response.ok, true, JSON.stringify(migration.body));
  assert.equal(migration.body.result.success, true);
  assert.equal(migration.body.result.memberCount, 27);
  assert.equal(migration.body.result.legacySourcePreserved, true);

  const backup = (await db.ref(`${ROOT}/migration_backups/live_data_v1_before_secure_v2/data`).get()).val();
  assert.deepEqual(backup, safeLegacy, 'migration backup must preserve the staged sanitized source');
  assert.deepEqual((await db.ref(LEGACY_PATH).get()).val(), safeLegacy, 'migration must not delete or rewrite staged legacy data');
  assert.equal(JSON.stringify(backup).includes('legacy-shared-secret'), false, 'plaintext legacy passwords must not be backed up');

  const sharedMembers = (await db.ref(`${V2_PATH}/shared/members`).get()).val();
  const finance = (await db.ref(`${V2_PATH}/shared/finance`).get()).val();
  const summary = (await db.ref(`${V2_PATH}/summary`).get()).val();
  const private01 = (await db.ref(`${V2_PATH}/privateData/${MEMBER01_UID}`).get()).val();
  assert.equal(Object.keys(sharedMembers).length, 27);
  assert.equal(finance.expectedPerMember, expectedPerMember());
  assert.equal(summary.memberCount, 27);
  assert.equal(summary.totalPaid, 27 * 200);
  assert.equal(summary.totalRentDue, 25);
  assert.deepEqual(private01.months, { apr25: 200 }, 'current and future months must not be imported');
  assert.equal(private01.loginId, 'member01');

  assert.ok(nowDhaka.month >= 1 && nowDhaka.month <= 12);
  assert.equal((await db.ref(`${V2_PATH}/migration/status`).get()).val(), 'complete');

  const secondMigration = await callFunction('migrateLegacyData', adminToken);
  assert.equal(secondMigration.response.ok, false, 'a completed migration must not run a second time');
});
