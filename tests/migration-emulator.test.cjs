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
// Match the namespace used by functions/index.js in the emulator.
const DATABASE_INSTANCE = `${PROJECT_ID}-default-rtdb`;
const ADMIN_UID = 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const MEMBER01_UID = 'l6FoNN6fSuc2cPhXwi6rO9dSNSk2';
const ROOT = 'agrogami_shromik_samity';
const LEGACY_PATH = `${ROOT}/live_data_v1`;
const V2_PATH = `${ROOT}/secure_v2`;
const API_KEY = 'fake-api-key';
const FUNCTION_BASE = `http://127.0.0.1:5001/${PROJECT_ID}/us-central1`;

const app = getApps()[0] || initializeApp({
  projectId: PROJECT_ID,
  databaseURL: `http://127.0.0.1:9000?ns=${DATABASE_INSTANCE}`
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

function decodeIdToken(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

async function readRtdbWithToken(path, idToken) {
  return fetch(`http://127.0.0.1:9000/${path}.json?ns=${DATABASE_INSTANCE}&auth=${encodeURIComponent(idToken)}`, {
    signal: AbortSignal.timeout(30000)
  });
}

async function readRtdbWithoutToken(path) {
  return fetch(`http://127.0.0.1:9000/${path}.json?ns=${DATABASE_INSTANCE}`, {
    signal: AbortSignal.timeout(30000)
  });
}

async function readActiveRules() {
  // The RTDB Emulator protects its administrative settings endpoint.
  // Use the emulator-only owner token so this reads the rules actually loaded
  // by this emulator instance rather than treating an unauthenticated 403 as data.
  const response = await fetch(`http://127.0.0.1:9000/.settings/rules.json?ns=${DATABASE_INSTANCE}`, {
    headers: { authorization: 'Bearer owner' },
    signal: AbortSignal.timeout(30000)
  });
  return { status: response.status, body: await response.text() };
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

  // Fail before creating test data if the emulator did not load the repository's
  // restrictive RTDB rules. A permissive default ruleset would invalidate this test.
  const startupRules = await readActiveRules();
  assert.equal(startupRules.status, 200, `could not inspect active RTDB emulator rules: HTTP ${startupRules.status}`);
  const startupRulesJson = JSON.parse(startupRules.body);
  assert.notEqual(startupRulesJson?.rules?.['.read'], true, 'RTDB emulator must not start with permissive root read rules');
  assert.notEqual(startupRulesJson?.rules?.['.write'], true, 'RTDB emulator must not start with permissive root write rules');
  assert.equal(
    typeof startupRulesJson?.rules?.[ROOT]?.secure_v2?.shared?.members?.['.read'],
    'string',
    'RTDB emulator must load the secure_v2 member read rule from database.rules.json'
  );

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

  // While a reset lock is active, concurrent requests for that same member
  // must all fail closed instead of changing the password or session claims.
  const member03Email = 'member03@agrogami-shromik-samity.firebaseapp.com';
  const member03Uid = (await auth.getUserByEmail(member03Email)).uid;
  const simulatedMember03Lock = db.ref(`${V2_PATH}/passwordResetLocks/${member03Uid}`);
  await simulatedMember03Lock.set({ owner: 'integration-test-lock', leaseUntil: Date.now() + 60000 });
  const concurrentResetResults = await Promise.all(
    Array.from({ length: 8 }, () => callFunction('resetMemberPassword', adminToken, { loginId: 'member03' }))
  );
  assert.equal(concurrentResetResults.filter(item => item.response.ok).length, 0,
    'no reset request may proceed while another reset holds the member lock');
  await simulatedMember03Lock.remove();

  // Once the lock is released, one reset may proceed and its credential/version pair
  // must be internally consistent; the function must also release its own lock.
  const member03Reset = await callFunction('resetMemberPassword', adminToken, { loginId: 'member03' });
  assert.equal(member03Reset.response.ok, true, JSON.stringify(member03Reset.body));
  const member03Token = await signIn(member03Email, member03Reset.body.result.temporaryPassword);
  const member03Version = (await db.ref(`${V2_PATH}/sessionMetadata/${member03Uid}/sessionVersion`).get()).val();
  assert.equal(decodeIdToken(member03Token).sessionVersion, member03Version,
    'the reset password and session version must belong to the same reset');
  assert.equal((await auth.getUser(member03Uid)).customClaims?.mustChangePassword, true);
  assert.equal((await db.ref(`${V2_PATH}/passwordResetLocks/${member03Uid}`).get()).exists(), false,
    'the per-member reset lock must be released after completion');

  // Keep a previously issued ID token so the next reset can prove it is blocked.
  const member02Email = 'member02@agrogami-shromik-samity.firebaseapp.com';
  const initialMember02Password = provisionResult.results.find(item => item.loginId === 'member02').temporaryPassword;
  const oldMember02Token = await signIn(member02Email, initialMember02Password);

  // A lost password response can be recovered safely by issuing a fresh password.
  const resetDenied = await callFunction('resetMemberPassword', memberToken, { loginId: 'member02' });
  assert.equal(resetDenied.response.ok, false, 'a normal member must not reset another account password');

  const firstReset = await callFunction('resetMemberPassword', adminToken, { loginId: 'member02' });
  assert.equal(firstReset.response.ok, true, JSON.stringify(firstReset.body));
  const firstTemporaryPassword = firstReset.body.result.temporaryPassword;
  assert.equal(firstReset.body.result.loginId, 'member02');
  assert.equal(typeof firstTemporaryPassword, 'string');
  assert.ok(firstTemporaryPassword.length >= 32);
  const firstResetToken = await signIn('member02@agrogami-shromik-samity.firebaseapp.com', firstTemporaryPassword);
  assert.ok(firstResetToken.length > 0);

  const secondReset = await callFunction('resetMemberPassword', adminToken, { loginId: 'member02' });
  assert.equal(secondReset.response.ok, true, JSON.stringify(secondReset.body));
  const secondTemporaryPassword = secondReset.body.result.temporaryPassword;
  assert.notEqual(secondTemporaryPassword, firstTemporaryPassword, 'retry must issue a fresh password');
  const member02UidForLock = (await auth.getUserByEmail(member02Email)).uid;
  const simulatedResetLock = db.ref(`${V2_PATH}/passwordResetLocks/${member02UidForLock}`);
  await simulatedResetLock.set({ owner: 'integration-test-lock', leaseUntil: Date.now() + 60000 });
  const completionDuringReset = await callFunction('completeMemberPasswordChange', firstResetToken);
  assert.equal(completionDuringReset.response.ok, false,
    'member password completion must not race an active admin reset');
  await simulatedResetLock.remove();
  const staleCompletion = await callFunction('completeMemberPasswordChange', firstResetToken);
  assert.equal(staleCompletion.response.ok, false, 'a token from the first reset must not complete a later reset');
  const afterStaleCompletion = await auth.getUser((await auth.getUserByEmail(member02Email)).uid);
  assert.equal(afterStaleCompletion.customClaims?.mustChangePassword, true, 'stale completion must leave the latest forced-change flag intact');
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
  const member02Token = await signIn(member02Email, secondTemporaryPassword);
  assert.ok(member02Token.length > 0);
  const member02UidForVersion = (await auth.getUserByEmail(member02Email)).uid;
  const sessionVersion = (await db.ref(`${V2_PATH}/sessionMetadata/${member02UidForVersion}/sessionVersion`).get()).val();
  assert.equal(typeof sessionVersion, 'string');
  assert.equal(sessionVersion.length, 32, 'password reset must persist a fresh server-side session version');
  assert.notEqual(decodeIdToken(oldMember02Token).sessionVersion, sessionVersion, 'the pre-reset ID token must not carry the current session version');
  assert.equal(decodeIdToken(member02Token).sessionVersion, sessionVersion, 'a new sign-in must receive the current session version');
  const member02User = await auth.getUser((await auth.getUserByEmail('member02@agrogami-shromik-samity.firebaseapp.com')).uid);
  assert.equal(member02User.customClaims.mustChangePassword, true, 'a reset member must be flagged to change password');

  const forcedSharedRead = await readRtdbWithToken(`${V2_PATH}/shared/members`, member02Token);
  assert.equal(forcedSharedRead.ok, false, 'a reset member must not read shared data before changing their password');
  const forcedPrivateRead = await readRtdbWithToken(`${V2_PATH}/privateData/${member02UidForVersion}`, member02Token);
  assert.equal(forcedPrivateRead.ok, false, 'a reset member must not read private data before changing their password');

  // Match the real client flow: update the password first, then ask the
  // callable to clear the forced-change claim using the signed-in ID token.
  const newPassword = 'Member02-New-Private!123';
  const passwordUpdate = await fetch(
    `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update?key=${API_KEY}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: member02Token, password: newPassword, returnSecureToken: true })
    }
  );
  assert.equal(passwordUpdate.ok, true, await passwordUpdate.clone().text());
  const passwordUpdateBody = await passwordUpdate.json();
  assert.equal(typeof passwordUpdateBody.idToken, 'string', 'Auth Emulator must return a fresh ID token after password update');
  const forcedChange = await callFunction('completeMemberPasswordChange', passwordUpdateBody.idToken);
  assert.equal(forcedChange.response.ok, true, JSON.stringify(forcedChange.body));
  const member02AfterChange = await auth.getUser(member02User.uid);
  assert.equal(member02AfterChange.customClaims?.mustChangePassword, undefined, 'member may clear only their own forced-change flag');

  // The client signs in again after password update; the new token carries
  // the current session version and no longer has the forced-change claim.
  const freshMember02Token = await signIn(member02Email, newPassword);
  assert.equal(decodeIdToken(freshMember02Token).sessionVersion, sessionVersion, 'fresh sign-in must carry the current server session version');

  const storedMappings = JSON.stringify({
    uidMap: (await db.ref(`${V2_PATH}/memberUidMap`).get()).val(),
    userMap: (await db.ref(`${V2_PATH}/userMap`).get()).val()
  });
  assert.equal(storedMappings.includes(firstTemporaryPassword), false);
  assert.equal(storedMappings.includes(secondTemporaryPassword), false, 'plaintext passwords must never be stored in RTDB');

  // Provisioning must not reset the already-existing member01 password.
  const oldPasswordLogin = await fetch(
    `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: member01Email, password: existingPassword, returnSecureToken: true })
    }
  );
  assert.equal(oldPasswordLogin.ok, true, 'member01 existing password must remain valid');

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

  // Verify revocation only after migration has populated real protected records.
  const member02Uid = (await auth.getUserByEmail(member02Email)).uid;
  const serverVersionAfterMigration = (await db.ref(`${V2_PATH}/sessionMetadata/${member02Uid}/sessionVersion`).get()).val();
  assert.equal(serverVersionAfterMigration, sessionVersion, 'migration must preserve server-side session metadata');
  assert.equal(decodeIdToken(oldMember02Token).user_id, member02Uid, 'the saved pre-reset token must belong to member02');
  assert.notEqual(decodeIdToken(oldMember02Token).user_id, ADMIN_UID, 'the saved pre-reset token must not be an admin token');
  const activeRules = await readActiveRules();
  const unauthenticatedSharedRead = await readRtdbWithoutToken(`${V2_PATH}/shared/members`);
  const unauthenticatedSharedBody = await unauthenticatedSharedRead.text();
  const oldSharedRead = await readRtdbWithToken(`${V2_PATH}/shared/members`, oldMember02Token);
  const oldPrivateRead = await readRtdbWithToken(`${V2_PATH}/privateData/${member02Uid}`, oldMember02Token);
  const [oldSharedBody, oldPrivateBody] = await Promise.all([oldSharedRead.text(), oldPrivateRead.text()]);
  assert.equal(
    oldSharedRead.ok,
    false,
    `a pre-reset ID token must not read populated shared member records; auth_time=${decodeIdToken(oldMember02Token).auth_time}; oldTokenVersion=${decodeIdToken(oldMember02Token).sessionVersion ?? 'none'}; serverVersion=${serverVersionAfterMigration}; activeRulesHTTP=${activeRules.status}; activeRules=${activeRules.body.slice(0, 500)}; unauthHTTP=${unauthenticatedSharedRead.status}; unauthBody=${unauthenticatedSharedBody.slice(0, 120)}; oldHTTP=${oldSharedRead.status}; oldBody=${oldSharedBody.slice(0, 300)}`
  );
  assert.equal(
    oldPrivateRead.ok,
    false,
    `a pre-reset ID token must not read the member's private record; HTTP ${oldPrivateRead.status}; body=${oldPrivateBody.slice(0, 300)}`
  );
  const freshSessionRead = await readRtdbWithToken(`${V2_PATH}/shared/members`, freshMember02Token);
  assert.equal(freshSessionRead.ok, true, 'a fresh post-reset sign-in should regain access to populated member records');
  const freshPrivateRead = await readRtdbWithToken(`${V2_PATH}/privateData/${member02Uid}`, freshMember02Token);
  assert.equal(freshPrivateRead.ok, true, 'a fresh post-reset sign-in should regain access to the member\'s own private record');

  // Existing accounts that were not password-reset keep legacy-compatible access.
  // Their UID is mapped during provisioning, but no sessionVersion metadata is created.
  assert.equal((await db.ref(`${V2_PATH}/sessionMetadata/${MEMBER01_UID}/sessionVersion`).get()).exists(), false,
    'an untouched existing member must remain without reset session metadata');
  assert.equal(decodeIdToken(memberToken).sessionVersion, undefined,
    'the pre-existing member token must not require a sessionVersion claim');
  const existingMemberSharedRead = await readRtdbWithToken(`${V2_PATH}/shared/members`, memberToken);
  assert.equal(existingMemberSharedRead.ok, true,
    'an existing member with no session metadata must retain shared-data access after migration');
  const existingMemberPrivateRead = await readRtdbWithToken(`${V2_PATH}/privateData/${MEMBER01_UID}`, memberToken);
  assert.equal(existingMemberPrivateRead.ok, true,
    'an existing member with no session metadata must retain own private-data access after migration');
  const existingMemberMapRead = await readRtdbWithToken(`${V2_PATH}/userMap/${MEMBER01_UID}`, memberToken);
  assert.equal(existingMemberMapRead.ok, true,
    'an existing member with no session metadata must read only their own user mapping');

  assert.ok(nowDhaka.month >= 1 && nowDhaka.month <= 12);
  assert.equal((await db.ref(`${V2_PATH}/migration/status`).get()).val(), 'complete');

  const secondMigration = await callFunction('migrateLegacyData', adminToken);
  assert.equal(secondMigration.response.ok, false, 'a completed migration must not run a second time');
});
