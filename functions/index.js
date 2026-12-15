const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { randomBytes } = require('node:crypto');
const { isPasswordUpdatedAfterReset } = require('./password-reset-guard');
const { getPasswordUpdatedAtFromAuthRest } = require('./auth-password-updated-at');
const { isDefinitePasswordUpdateRejection, restorePasswordResetSessionMetadata } = require('./password-reset-session');

const databaseURL = process.env.FIREBASE_DATABASE_EMULATOR_HOST
  ? `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${process.env.GCLOUD_PROJECT}-default-rtdb`
  : 'https://agrogami-shromik-samity-default-rtdb.firebaseio.com';
initializeApp({ databaseURL });

const ADMIN_UID = 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const KNOWN_MEMBER01_UID = 'l6FoNN6fSuc2cPhXwi6rO9dSNSk2';
const ROOT = 'agrogami_shromik_samity';
const LEGACY_PATH = `${ROOT}/live_data_v1`;
const V2_PATH = `${ROOT}/secure_v2`;
const { FIRST_MONTH_INDEX, buildCompletedMonths, dhakaYearMonth, monthIndexFromKey } = require('./accounting');
const { validateLegacyMembers, validateAndSelectCompletedMonths } = require('./migration-validation');

function requireAdmin(request) {
  if (!request.auth || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError('permission-denied', 'শুধু অনুমোদিত অ্যাডমিন এই কাজ করতে পারবেন।');
  }
}

const PASSWORD_RESET_LOCK_LEASE_MS = 5 * 60 * 1000;

// Serialize admin resets and member completion for the same UID. Every callable
// using this lock has a 120-second runtime limit, shorter than the lease.
async function acquirePasswordResetLock(db, uid) {
  const lockRef = db.ref(`${V2_PATH}/passwordResetLocks/${uid}`);
  const lockOwner = randomBytes(16).toString('hex');
  const lockResult = await lockRef.transaction((current) => {
    const now = Date.now();
    if (current && Number(current.leaseUntil) > now) return;
    return { owner: lockOwner, leaseUntil: now + PASSWORD_RESET_LOCK_LEASE_MS };
  }, undefined, false);
  if (!lockResult.committed) {
    throw new HttpsError('aborted', 'এই সদস্যের পাসওয়ার্ড পরিবর্তনের কাজ ইতিমধ্যে চলছে। কিছুক্ষণ পর আবার চেষ্টা করুন।');
  }
  return async () => {
    try {
      // This callable cannot run longer than 120 seconds and the lease lasts
      // 5 minutes, so no replacement owner can acquire the lock before release.
      const current = (await lockRef.get()).val();
      if (current && current.owner === lockOwner) await lockRef.remove();
    } catch (_) {
      // A failed release is fail-closed; the lease expires automatically.
    }
  };
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// Realtime Database may return object keys in a different order than the uploaded JSON.
// Compare canonical structures so an identical sanitized backup can be staged repeatedly.
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Admin-only staging for an uploaded, sanitized offline JSON backup.
// The function refuses to overwrite any existing legacy source or secure-v2 data.
exports.stageLegacyBackup = onCall({ region: 'us-central1', enforceAppCheck: false }, async (request) => {
  requireAdmin(request);
  const source = request.data && request.data.backup;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new HttpsError('invalid-argument', 'সঠিক JSON ব্যাকআপ ফাইল নির্বাচন করুন।');
  }
  let backup;
  try { backup = JSON.parse(JSON.stringify(source)); }
  catch (_) { throw new HttpsError('invalid-argument', 'JSON ব্যাকআপ পড়া যায়নি।'); }

  if (!Array.isArray(backup.members)) {
    throw new HttpsError('failed-precondition', 'ব্যাকআপে সদস্য তালিকা পাওয়া যায়নি।');
  }
  try { validateLegacyMembers(backup.members); }
  catch (_) { throw new HttpsError('failed-precondition', 'ব্যাকআপে ১–২৭ পর্যন্ত ২৭টি আলাদা সদস্য নম্বর থাকতে হবে।'); }

  let removedPasswordFields = 0;
  for (const member of backup.members) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      throw new HttpsError('failed-precondition', 'সদস্যের রেকর্ডের গঠন সঠিক নয়।');
    }
    if (Object.prototype.hasOwnProperty.call(member, 'password')) {
      delete member.password;
      removedPasswordFields += 1;
    }
    const rentDue = Number(member.rentDue ?? 0);
    if (!Number.isFinite(rentDue) || rentDue < 0) {
      throw new HttpsError('failed-precondition', `সদস্য ${member.id}-এর পুরোনো অফিস বকেয়ার অঙ্ক সঠিক নয়।`);
    }
    if (member.months != null && (typeof member.months !== 'object' || Array.isArray(member.months))) {
      throw new HttpsError('failed-precondition', `সদস্য ${member.id}-এর মাসভিত্তিক হিসাবের গঠন সঠিক নয়।`);
    }
    for (const [key, value] of Object.entries(member.months || {})) {
      const index = monthIndexFromKey(key);
      const amount = Number(value);
      if (index === null || index < FIRST_MONTH_INDEX || !Number.isFinite(amount) || amount < 0) {
        throw new HttpsError('failed-precondition', `সদস্য ${member.id}-এর ${key} মাসের তথ্য সঠিক নয়।`);
      }
    }
  }

  for (const field of ['vehicleCost', 'bankBalance']) {
    const value = Number(backup[field]);
    if (!Number.isFinite(value) || value < 0) {
      throw new HttpsError('failed-precondition', `ব্যাকআপের ${field} অঙ্ক সঠিক নয়।`);
    }
    backup[field] = value;
  }
  if (!Array.isArray(backup.vehicleLogs)) {
    throw new HttpsError('failed-precondition', 'গাড়ির আয়-ব্যয়ের তালিকা সঠিক নয়।');
  }
  for (const [index, log] of backup.vehicleLogs.entries()) {
    if (!log || typeof log !== 'object' || Array.isArray(log)) {
      throw new HttpsError('failed-precondition', `গাড়ির রেকর্ড ${index + 1} সঠিক নয়।`);
    }
    for (const field of ['income', 'expense']) {
      const value = Number(log[field] ?? 0);
      if (!Number.isFinite(value) || value < 0) {
        throw new HttpsError('failed-precondition', `গাড়ির রেকর্ড ${index + 1}-এর ${field} অঙ্ক সঠিক নয়।`);
      }
      log[field] = value;
    }
    if (log.entries != null && (!Number.isInteger(Number(log.entries)) || Number(log.entries) < 0)) {
      throw new HttpsError('failed-precondition', `গাড়ির রেকর্ড ${index + 1}-এর এন্ট্রি সংখ্যা সঠিক নয়।`);
    }
  }

  const db = getDatabase();
  const legacyRef = db.ref(LEGACY_PATH);
  const v2Ref = db.ref(V2_PATH);
  const [legacySnap, v2Snap] = await Promise.all([legacyRef.get(), v2Ref.get()]);
  if (legacySnap.exists()) {
    if (stableJson(legacySnap.val()) !== stableJson(backup)) {
      throw new HttpsError('failed-precondition', 'Firebase-এ আগে থেকেই ভিন্ন পুরোনো হিসাব আছে; সেটি ওভাররাইট করা হয়নি।');
    }
    return { success: true, alreadyStaged: true, memberCount: 27, vehicleLogCount: backup.vehicleLogs.length, removedPasswordFields };
  }
  if (v2Snap.exists()) {
    throw new HttpsError('failed-precondition', 'Secure v2-তে আগে থেকেই তথ্য আছে; নতুন ব্যাকআপ বসানো বন্ধ রাখা হয়েছে।');
  }
  await legacyRef.set(backup);
  return {
    success: true,
    alreadyStaged: false,
    memberCount: 27,
    vehicleLogCount: backup.vehicleLogs.length,
    removedPasswordFields,
    note: 'ব্যাকআপটি পুরোনো ডেটা নোডে রাখা হয়েছে; কোনো সদস্য অ্যাকাউন্ট বা Secure v2 হিসাব এখনো তৈরি হয়নি।'
  };
});

// Creates missing accounts only. Existing users' passwords are NEVER changed.
exports.provisionMembers = onCall({ region: 'us-central1', enforceAppCheck: false }, async (request) => {
  requireAdmin(request);
  const auth = getAuth();
  const db = getDatabase();
  const membersSnap = await db.ref(`${LEGACY_PATH}/members`).get();
  if (!membersSnap.exists() || !Array.isArray(membersSnap.val())) {
    throw new HttpsError('failed-precondition', 'পুরোনো সদস্য তালিকা পাওয়া যায়নি; অ্যাকাউন্ট তৈরি বন্ধ রাখা হয়েছে।');
  }
  const oldMembers = membersSnap.val();
  // Refuse to provision against an incomplete or ambiguous legacy member list.
  const ids = oldMembers.map(m => Number(m && m.id));
  if (oldMembers.length !== 27 || ids.some(id => !Number.isInteger(id) || id < 1 || id > 27) || new Set(ids).size !== 27) {
    throw new HttpsError('failed-precondition', 'পুরোনো সদস্য তালিকায় ১–২৭ পর্যন্ত ২৭টি আলাদা সদস্য নম্বর নেই; কোনো অ্যাকাউন্ট তৈরি করা হয়নি।');
  }
  const results = [];

  for (let n = 1; n <= 27; n++) {
    const loginId = `member${String(n).padStart(2, '0')}`;
    const email = `${loginId}@agrogami-shromik-samity.firebaseapp.com`;
    const memberInfo = oldMembers.find(m => m && Number(m.id) === n) || {};
    let user;
    let created = false;
    let temporaryPassword = null;
    try {
      user = await auth.getUserByEmail(email);
    } catch (err) {
      if (err.code !== 'auth/user-not-found') throw err;
      // member01 already exists and has a confirmed UID; never create a replacement.
      if (n === 1) {
        throw new HttpsError('failed-precondition', 'আগে থেকে থাকা member01 অ্যাকাউন্টটি পাওয়া যায়নি; নতুন অ্যাকাউন্ট তৈরি করা হয়নি।');
      }
      temporaryPassword = randomBytes(24).toString('base64url');
      user = await auth.createUser({
        email,
        password: temporaryPassword,
        displayName: String(memberInfo.name || `সদস্য ${n}`),
        emailVerified: true,
        disabled: false
      });
      created = true;
    }

    // Protect the already-confirmed member01 identity from accidental remapping.
    if (n === 1 && user.uid !== KNOWN_MEMBER01_UID) {
      throw new HttpsError('failed-precondition', 'member01-এর UID মেলেনি; নিরাপত্তার জন্য কাজ বন্ধ।');
    }

    // Do not reset or otherwise modify an existing account's password or disabled state.
    const map = {
      memberId: n,
      loginId,
      displayName: String(memberInfo.name || `সদস্য ${n}`),
      createdByProvisioner: created
    };
    await db.ref(`${V2_PATH}/userMap/${user.uid}`).set(map);
    await db.ref(`${V2_PATH}/memberUidMap/${loginId}`).set(user.uid);
    results.push({ loginId, status: created ? 'created_with_unique_temporary_password' : 'existing_account_preserved', ...(temporaryPassword ? { temporaryPassword } : {}) });
  }

  return {
    success: true,
    count: results.length,
    note: 'আগে থেকে থাকা কোনো সদস্যের পাসওয়ার্ড পরিবর্তন করা হয়নি। নতুন অ্যাকাউন্টের জন্য আলাদা এলোমেলো অস্থায়ী পাসওয়ার্ড সেট করা হয়েছে; নিরাপদে সদস্যকে জানিয়ে প্রথম লগইনের পর বদলাতে হবে।',
    results
  };
});

// Admin-only, repeatable password reset. Plaintext is returned only in this callable response
// and is never written to Realtime Database or logs. Retrying issues a fresh password.
exports.resetMemberPassword = onCall({ region: 'us-central1', enforceAppCheck: false, timeoutSeconds: 120 }, async (request) => {
  requireAdmin(request);
  const loginId = request.data && request.data.loginId;
  if (typeof loginId !== 'string' || !/^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(loginId)) {
    throw new HttpsError('invalid-argument', 'সঠিক সদস্য লগইন আইডি দিন।');
  }

  const auth = getAuth();
  const db = getDatabase();
  const uidSnap = await db.ref(`${V2_PATH}/memberUidMap/${loginId}`).get();
  const uid = uidSnap.val();
  if (typeof uid !== 'string' || !uid.trim()) {
    throw new HttpsError('failed-precondition', 'সদস্যের নিরাপদ UID ম্যাপ পাওয়া যায়নি; পাসওয়ার্ড পরিবর্তন করা হয়নি।');
  }
  if (loginId === 'member01' && uid !== KNOWN_MEMBER01_UID) {
    throw new HttpsError('failed-precondition', 'member01-এর UID মেলেনি; পাসওয়ার্ড পরিবর্তন বন্ধ।');
  }

  const expectedEmail = `${loginId}@agrogami-shromik-samity.firebaseapp.com`;
  let user;
  try {
    user = await auth.getUser(uid);
  } catch (err) {
    throw new HttpsError('failed-precondition', 'সদস্যের Authentication অ্যাকাউন্ট যাচাই করা যায়নি; পাসওয়ার্ড পরিবর্তন করা হয়নি।');
  }
  if (user.email !== expectedEmail) {
    throw new HttpsError('failed-precondition', 'সদস্যের লগইন ইমেইল মেলেনি; পাসওয়ার্ড পরিবর্তন করা হয়নি।');
  }

  const releasePasswordResetLock = await acquirePasswordResetLock(db, uid);

  try {
    // Persist a fresh server-side session version before changing credentials.
    // Previously issued ID tokens lack this version and fail RTDB rules immediately.
    const sessionMetaRef = db.ref(`${V2_PATH}/sessionMetadata/${uid}`);
    const previousSessionMetadata = (await sessionMetaRef.get()).val();
    const sessionVersion = randomBytes(16).toString('hex');
    const preliminaryRevokeTime = Math.floor(Date.now() / 1000);
    const sessionWrite = await sessionMetaRef.transaction((current) => ({
      ...(current || {}),
      sessionVersion,
      revokeTime: preliminaryRevokeTime
    }), undefined, false);
    if (!sessionWrite.committed) {
      throw new HttpsError('aborted', 'সেশন নিরাপত্তা তথ্য সংরক্ষণ করা যায়নি; পাসওয়ার্ড পরিবর্তন করা হয়নি।');
    }

    const temporaryPassword = randomBytes(24).toString('base64url');
    try {
      await auth.updateUser(uid, { password: temporaryPassword });
    } catch (updateError) {
      // A timeout or server/network error may occur AFTER Firebase applied the
      // password change. Never restore old sessions when the outcome is ambiguous.
      if (!isDefinitePasswordUpdateRejection(updateError)) {
        throw new HttpsError('unavailable', 'Firebase পাসওয়ার্ড পরিবর্তনের ফল নিশ্চিত করা যায়নি। নিরাপত্তার জন্য পুরোনো সেশন চালু করা হয়নি; অ্যাডমিনকে সদস্যের অ্যাকাউন্ট যাচাই করে আবার রিসেট করতে হবে।');
      }
      // Explicit validation rejection proves the credential was not changed.
      try {
        await restorePasswordResetSessionMetadata(sessionMetaRef, sessionVersion, previousSessionMetadata);
      } catch (_) {
        throw new HttpsError('internal', 'পাসওয়ার্ড পরিবর্তন হয়নি, তবে আগের সেশন নিরাপত্তা তথ্য ফিরিয়ে আনা যায়নি। অ্যাডমিনকে আবার রিসেট করতে হবে।');
      }
      throw new HttpsError('unavailable', 'Firebase পাসওয়ার্ড পরিবর্তন গ্রহণ করেনি। আগের পাসওয়ার্ড ও সেশন অপরিবর্তিত রাখা হয়েছে; পরে আবার চেষ্টা করুন।');
    }
    await auth.revokeRefreshTokens(uid);
    const revokedUser = await auth.getUser(uid);
    const tokensValidAfterMs = Date.parse(revokedUser.tokensValidAfterTime);
    if (!Number.isFinite(tokensValidAfterMs)) {
      throw new HttpsError('internal', 'পুরোনো লগইন সেশন বাতিলের সময় যাচাই করা যায়নি; নিরাপত্তার জন্য কাজ থামানো হয়েছে।');
    }
    const revokeTime = Math.max(preliminaryRevokeTime, Math.floor(tokensValidAfterMs / 1000));
    await sessionMetaRef.child('revokeTime').set(revokeTime);

    const updatedUser = await auth.getUser(uid);
    // Set the cutoff only AFTER the temporary password update. The member's
    // later password change is verified independently through Auth REST lookup.
    const passwordResetAt = Date.now();
    await auth.setCustomUserClaims(uid, {
      ...(updatedUser.customClaims || {}),
      mustChangePassword: true,
      sessionVersion,
      passwordResetAt
    });
    return {
      success: true,
      loginId,
      temporaryPassword,
      passwordChangeRequired: true,
      note: 'নির্বাচিত সদস্যের জন্য আলাদা অস্থায়ী পাসওয়ার্ড তৈরি হয়েছে। প্রথম লগইনেই ব্যক্তিগত পাসওয়ার্ড না বদলানো পর্যন্ত ড্যাশবোর্ডে প্রবেশ করা যাবে না।'
    };
  } finally {
    await releasePasswordResetLock();
  }
});

// The signed-in member may clear the forced-change flag only after Firebase confirms
// their password was updated after this reset, and only for their own account.
exports.completeMemberPasswordChange = onCall({ region: 'us-central1', enforceAppCheck: false, timeoutSeconds: 120 }, async (request) => {
  if (!request.auth || request.auth.token.mustChangePassword !== true) {
    throw new HttpsError('permission-denied', 'এই পাসওয়ার্ড পরিবর্তনের অনুরোধ অনুমোদিত নয়।');
  }
  const auth = getAuth();
  const db = getDatabase();
  const uid = request.auth.uid;
  const releasePasswordResetLock = await acquirePasswordResetLock(db, uid);
  try {
    const user = await auth.getUser(uid);
    const claims = { ...(user.customClaims || {}) };
    const resetAt = Number(claims.passwordResetAt);
    const tokenVersion = request.auth.token.sessionVersion;
    const tokenResetAt = Number(request.auth.token.passwordResetAt);
    const currentVersionSnap = await db.ref(`${V2_PATH}/sessionMetadata/${uid}/sessionVersion`).get();
    const currentVersion = currentVersionSnap.val();
    const authorization = request.rawRequest?.headers?.authorization;
    let passwordUpdatedAt = Number.NaN;
    try {
      passwordUpdatedAt = await getPasswordUpdatedAtFromAuthRest(authorization, uid);
    } catch (verificationError) {
      console.error('Password timestamp verification failed:', verificationError?.code || 'no-code', verificationError?.message || 'no-message');
      throw new HttpsError('failed-precondition', 'নতুন পাসওয়ার্ডের সময় Firebase থেকে যাচাই করা যায়নি। আবার লগইন করে চেষ্টা করুন।');
    }
    // Only the ID token issued for the CURRENT reset may complete that reset.
    // A token from an earlier reset must never clear a newer forced-change claim.
    if (claims.mustChangePassword !== true || !Number.isFinite(resetAt) ||
        typeof currentVersion !== 'string' || !currentVersion ||
        tokenVersion !== currentVersion || tokenVersion !== claims.sessionVersion ||
        !Number.isFinite(tokenResetAt) || tokenResetAt !== resetAt ||
        !isPasswordUpdatedAfterReset(passwordUpdatedAt, resetAt)) {
      throw new HttpsError('failed-precondition', 'নতুন ব্যক্তিগত পাসওয়ার্ড আগে সংরক্ষণ করতে হবে।');
    }
    delete claims.mustChangePassword;
    delete claims.passwordResetAt;
    await auth.setCustomUserClaims(uid, claims);
    return { success: true };
  } finally {
    await releasePasswordResetLock();
  }
});

// One-time, admin-only migration. Requires all 27 Auth UIDs first.
// It preserves an untouched copy of the legacy node before writing secure_v2.
exports.migrateLegacyData = onCall({ region: 'us-central1', enforceAppCheck: false }, async (request) => {
  requireAdmin(request);
  const db = getDatabase();
  const auth = getAuth();
  const legacyRef = db.ref(LEGACY_PATH);
  const v2Ref = db.ref(V2_PATH);
  const legacySnap = await legacyRef.get();
  if (!legacySnap.exists()) throw new HttpsError('failed-precondition', 'পুরোনো হিসাব পাওয়া যায়নি।');
  const legacy = legacySnap.val();
  try { validateLegacyMembers(legacy.members); } catch (err) { throw new HttpsError('failed-precondition', 'পুরোনো তালিকায় ১–২৭ পর্যন্ত ২৭টি আলাদা সদস্য নিশ্চিত হয়নি; স্থানান্তর বন্ধ।'); }

  const existingStatus = await db.ref(`${V2_PATH}/migration/status`).get();
  if (existingStatus.exists() && existingStatus.val() === 'complete') {
    throw new HttpsError('already-exists', 'স্থানান্তর আগে সম্পন্ন হয়েছে; দ্বিতীয়বার চালানো যাবে না।');
  }

  const uidSnap = await db.ref(`${V2_PATH}/memberUidMap`).get();
  const uidMap = uidSnap.val() || {};
  const missing = [];
  for (let n = 1; n <= 27; n++) {
    if (!uidMap[`member${String(n).padStart(2, '0')}`]) missing.push(`member${String(n).padStart(2, '0')}`);
  }
  if (missing.length) {
    throw new HttpsError('failed-precondition', `সব সদস্যের অ্যাকাউন্ট তৈরি হয়নি: ${missing.join(', ')}`);
  }

  // Validate the complete source and all UID mappings BEFORE creating a backup or writing v2.
  const seenMemberIds = new Set();
  const seenUids = new Set();
  for (const m of legacy.members) {
    const id = Number(m && m.id);
    if (!Number.isInteger(id) || id < 1 || id > 27 || seenMemberIds.has(id)) {
      throw new HttpsError('failed-precondition', 'সদস্য নম্বর অনুপস্থিত, ভুল বা একাধিকবার আছে; স্থানান্তর বন্ধ।');
    }
    seenMemberIds.add(id);
    const loginId = `member${String(id).padStart(2, '0')}`;
    const uid = uidMap[loginId];
    if (typeof uid !== 'string' || !uid.trim() || seenUids.has(uid)) {
      throw new HttpsError('failed-precondition', `${loginId}-এর UID অনুপস্থিত বা অন্য সদস্যের সঙ্গে মিলে গেছে; স্থানান্তর বন্ধ।`);
    }
    let authUser;
    try {
      authUser = await auth.getUser(uid);
    } catch (err) {
      throw new HttpsError('failed-precondition', `${loginId}-এর Firebase Authentication ব্যবহারকারী যাচাই করা যায়নি; স্থানান্তর বন্ধ।`);
    }
    const expectedEmail = `${loginId}@agrogami-shromik-samity.firebaseapp.com`;
    if (authUser.email !== expectedEmail || (id === 1 && uid !== KNOWN_MEMBER01_UID)) {
      throw new HttpsError('failed-precondition', `${loginId}-এর UID বা লগইন ইমেইল মিলছে না; স্থানান্তর বন্ধ।`);
    }
    seenUids.add(uid);
    if (!m || typeof m !== 'object' || (m.months != null && (typeof m.months !== 'object' || Array.isArray(m.months)))) {
      throw new HttpsError('failed-precondition', `${loginId}-এর হিসাবের গঠন সঠিক নয়; স্থানান্তর বন্ধ।`);
    }
  }
  if (seenMemberIds.size !== 27) {
    throw new HttpsError('failed-precondition', '২৭টি আলাদা সদস্য নম্বর পাওয়া যায়নি; স্থানান্তর বন্ধ।');
  }

  const backupRef = db.ref(`${ROOT}/migration_backups/live_data_v1_before_secure_v2`);
  const backupSnap = await backupRef.get();
  if (backupSnap.exists()) {
    const saved = backupSnap.val();
    if (!saved || stableJson(saved.data) !== stableJson(legacy)) {
      throw new HttpsError('failed-precondition', 'আগের ব্যাকআপের সঙ্গে বর্তমান হিসাব মেলেনি; কোনো তথ্য লেখা হয়নি।');
    }
  }

  const members = {};
  const privateData = {};
  let totalPaid = 0;
  let totalSubscriptionDue = 0;
  let totalRentDue = 0;
  // Calculate expected dues from completed contribution months in Bangladesh time.
  // Never trust an outdated expectedPerMember value from legacy metadata.
  const completedMonths = buildCompletedMonths();
  const completedMonthKeys = new Set(completedMonths.map(item => item.key));
  const expectedTotal = completedMonths.reduce((sum, item) => sum + item.amount, 0);
  const currentDhaka = dhakaYearMonth();
  const currentMonthIndex = currentDhaka.year * 12 + currentDhaka.month - 1;
  const expectedPerMemberAmount = expectedTotal;

  for (const m of legacy.members) {
    const id = Number(m.id);
    const loginId = `member${String(id).padStart(2, '0')}`;
    const uid = uidMap[loginId];
    let months;
    try {
      months = validateAndSelectCompletedMonths(m.months, loginId);
    } catch (err) {
      throw new HttpsError('failed-precondition', `${loginId}-এর মাসভিত্তিক হিসাব সঠিক নয়; স্থানান্তর বন্ধ।`);
    }
    const paid = Object.values(months).reduce((sum, v) => sum + v, 0);
    const rentDue = Math.max(0, number(m.rentDue));
    totalPaid += paid;
    totalSubscriptionDue += Math.max(0, expectedPerMemberAmount - paid);
    totalRentDue += rentDue;
    members[String(id)] = {
      id,
      name: String(m.name || `সদস্য ${id}`),
      role: String(m.role || 'সাধারণ সদস্য'),
      phone: String(m.phone || '')
    };
    privateData[uid] = { memberId: id, loginId, months, rentDue };
  }

  const finance = {
    expectedPerMember: expectedPerMemberAmount,
    vehicleCost: number(legacy.vehicleCost),
    bankBalance: number(legacy.bankBalance),
    vehicleLogs: Array.isArray(legacy.vehicleLogs) ? legacy.vehicleLogs : []
  };
  const vehicleIncome = finance.vehicleLogs.reduce((s, v) => s + number(v.income), 0);
  const vehicleExpense = finance.vehicleLogs.reduce((s, v) => s + number(v.expense), 0);
  const summary = {
    memberCount: members ? Object.keys(members).length : 0,
    totalPaid,
    totalSubscriptionDue,
    totalRentDue,
    totalDue: totalSubscriptionDue + totalRentDue,
    totalVehicleIncome: vehicleIncome,
    totalVehicleExpense: vehicleExpense,
    totalVehicleNet: vehicleIncome - vehicleExpense,
    expectedPerMember: expectedPerMemberAmount
  };

  // Create backup only once, after every member and UID has passed validation.
  // If a prior attempt stopped after backup, an identical backup is safely reused.
  if (!backupSnap.exists()) {
    await backupRef.set({ backedUpAt: new Date().toISOString(), data: legacy });
  }

  const updates = {};
  updates[`${V2_PATH}/shared/members`] = members;
  updates[`${V2_PATH}/shared/finance`] = finance;
  updates[`${V2_PATH}/summary`] = summary;
  for (const [uid, data] of Object.entries(privateData)) updates[`${V2_PATH}/privateData/${uid}`] = data;
  updates[`${V2_PATH}/migration/status`] = 'complete';
  updates[`${V2_PATH}/migration/completedAt`] = new Date().toISOString();
  await db.ref().update(updates);

  return {
    success: true,
    memberCount: summary.memberCount,
    totalPaid,
    totalDue: summary.totalDue,
    backupPath: `${ROOT}/migration_backups/live_data_v1_before_secure_v2`,
    legacySourcePreserved: true
  };
});
