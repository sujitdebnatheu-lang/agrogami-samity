'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { randomBytes } = require('node:crypto');
const {
  STAGING_PROJECT_ID,
  isAllowedProject,
  isAuthorizedAdmin,
  isValidLoginId,
  isExpectedMemberIdentity,
  isMatchingMemberMap,
  isDefinitePasswordUpdateRejection
} = require('./guards');

const DATABASE_URL = 'https://agrogami-test-default-rtdb.firebaseio.com';
const ROOT = 'agrogami_shromik_samity/secure_v2';
const LOCK_LEASE_MS = 5 * 60 * 1000;
const FUNCTION_TIMEOUT_SECONDS = 120;

// This source is deliberately deployable only to the isolated staging project.
if (!isAllowedProject(process.env.GCLOUD_PROJECT)) {
  throw new Error('Staging password reset function refuses to initialize outside agrogami-test.');
}

const app = initializeApp({
  projectId: STAGING_PROJECT_ID,
  databaseURL: DATABASE_URL
}, 'agrogami-staging-password-reset');

async function acquireLock(db, uid) {
  const ref = db.ref(`${ROOT}/passwordResetLocks/${uid}`);
  const owner = randomBytes(16).toString('hex');
  const result = await ref.transaction((current) => {
    if (current && Number(current.leaseUntil) > Date.now()) return;
    return { owner, leaseUntil: Date.now() + LOCK_LEASE_MS };
  }, undefined, false);
  if (!result.committed) {
    throw new HttpsError('aborted', 'এই সদস্যের পাসওয়ার্ড পরিবর্তনের কাজ ইতিমধ্যে চলছে।');
  }
  return async () => {
    try {
      // Release atomically: a read followed by remove could delete a newer owner's lock.
      await ref.transaction((current) => {
        if (!current || current.owner !== owner) return;
        return null;
      }, undefined, false);
    } catch (_) {
      // The lease expires automatically; never remove another operation's lock.
    }
  };
}

exports.resetStagingMemberPassword = onCall({
  region: 'us-central1',
  serviceAccount: 'agrogami-test-worker@agrogami-test.iam.gserviceaccount.com',
  enforceAppCheck: false,
  timeoutSeconds: FUNCTION_TIMEOUT_SECONDS
}, async (request) => {
  if (!isAllowedProject(process.env.GCLOUD_PROJECT)) {
    throw new HttpsError('failed-precondition', 'এই Function শুধু Staging প্রকল্পে চলতে পারবে।');
  }
  if (!isAuthorizedAdmin(request)) {
    throw new HttpsError('permission-denied', 'শুধু Staging অ্যাডমিন এই কাজ করতে পারবেন।');
  }

  const loginId = request.data && request.data.loginId;
  if (!isValidLoginId(loginId)) {
    throw new HttpsError('invalid-argument', 'member01 থেকে member27 পর্যন্ত সঠিক লগইন আইডি দিন।');
  }

  const auth = getAuth(app);
  const db = getDatabase(app);
  const uidSnapshot = await db.ref(`${ROOT}/memberUidMap/${loginId}`).get();
  const uid = uidSnapshot.val();
  if (typeof uid !== 'string' || !uid.trim()) {
    throw new HttpsError('failed-precondition', 'Staging সদস্য UID ম্যাপ পাওয়া যায়নি।');
  }
  const userMapSnapshot = await db.ref(`${ROOT}/userMap/${uid}`).get();
  if (!isMatchingMemberMap(userMapSnapshot.val(), loginId)) {
    throw new HttpsError('failed-precondition', 'Staging সদস্যের UID ও login ID mapping মেলেনি।');
  }

  let user;
  try {
    user = await auth.getUser(uid);
  } catch (_) {
    throw new HttpsError('failed-precondition', 'Staging সদস্য Authentication অ্যাকাউন্ট যাচাই করা যায়নি।');
  }
  if (!isExpectedMemberIdentity(loginId, uid, user.email) || user.disabled) {
    throw new HttpsError('failed-precondition', 'সদস্যের Staging পরিচয় বা অ্যাকাউন্টের অবস্থা মেলেনি।');
  }

  const releaseLock = await acquireLock(db, uid);
  try {
    const sessionRef = db.ref(`${ROOT}/sessionMetadata/${uid}`);
    const previousMetadata = (await sessionRef.get()).val();
    const sessionVersion = randomBytes(16).toString('hex');
    const preliminaryRevokeTime = Math.floor(Date.now() / 1000);
    const sessionWrite = await sessionRef.transaction((current) => ({
      ...(current || {}),
      sessionVersion,
      revokeTime: preliminaryRevokeTime
    }), undefined, false);
    if (!sessionWrite.committed) {
      throw new HttpsError('aborted', 'সেশন নিরাপত্তা তথ্য সংরক্ষণ করা যায়নি।');
    }

    const temporaryPassword = randomBytes(24).toString('base64url');
    try {
      await auth.updateUser(uid, { password: temporaryPassword });
    } catch (error) {
      if (isDefinitePasswordUpdateRejection(error)) {
        const rollback = await sessionRef.transaction((current) => {
          if (!current || current.sessionVersion !== sessionVersion) return;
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
        if (!rollback.committed) {
          throw new HttpsError('internal', 'পাসওয়ার্ড পরিবর্তন ব্যর্থ; সেশন rollback নিরাপদে সম্পন্ন হয়নি।');
        }
        throw new HttpsError('invalid-argument', 'Firebase পাসওয়ার্ড পরিবর্তন গ্রহণ করেনি; আগের সেশন ফিরিয়ে দেওয়া হয়েছে।');
      }
      // An ambiguous network error may mean Firebase already changed the password.
      // Keep old sessions blocked and require an administrator to verify/retry.
      throw new HttpsError('unavailable', 'Staging Firebase পাসওয়ার্ড পরিবর্তনের ফল নিশ্চিত করা যায়নি; পুরোনো সেশন চালু করা হয়নি।');
    }

    await auth.revokeRefreshTokens(uid);
    const revokedUser = await auth.getUser(uid);
    const validAfter = Date.parse(revokedUser.tokensValidAfterTime);
    if (!Number.isFinite(validAfter)) {
      throw new HttpsError('internal', 'পুরোনো সেশন বাতিলের সময় যাচাই করা যায়নি।');
    }
    await sessionRef.child('revokeTime').set(
      Math.max(preliminaryRevokeTime, Math.floor(validAfter / 1000))
    );

    const latestUser = await auth.getUser(uid);
    const passwordResetAt = Date.now();
    await auth.setCustomUserClaims(uid, {
      ...(latestUser.customClaims || {}),
      mustChangePassword: true,
      sessionVersion,
      passwordResetAt
    });

    return {
      success: true,
      loginId,
      temporaryPassword,
      passwordChangeRequired: true
    };
  } finally {
    await releaseLock();
  }
});
