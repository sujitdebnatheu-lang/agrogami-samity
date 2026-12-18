'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { randomBytes } = require('node:crypto');
const { KeyManagementServiceClient } = require('@google-cloud/kms');
const crc32c = require('fast-crc32c');
const {
  STAGING_PROJECT_ID,
  isAllowedProject,
  isAuthorizedAdmin,
  isValidLoginId,
  isExpectedMemberIdentity,
  isMatchingMemberMap
} = require('./guards');
const { isValidOperationId } = require('./recovery-contract');
const { createKmsPasswordAdapter } = require('./kms-password-adapter');
const { createRtdbRecoveryAdapter } = require('./rtdb-recovery-adapter');
const {
  runPasswordResetRecovery,
  acknowledgePasswordReset
} = require('./recovery-orchestrator');

const DATABASE_URL = 'https://agrogami-test-default-rtdb.firebaseio.com';
const ROOT = 'agrogami_shromik_samity/secure_v2';
const LOCK_LEASE_MS = 5 * 60 * 1000;
const FUNCTION_TIMEOUT_SECONDS = 120;
const KMS_KEY_ENV = 'STAGING_PASSWORD_RESET_KMS_KEY';

// This source is deliberately deployable only to the isolated staging project.
if (!isAllowedProject(process.env.GCLOUD_PROJECT)) {
  throw new Error('Staging password reset function refuses to initialize outside agrogami-test.');
}

const app = initializeApp({
  projectId: STAGING_PROJECT_ID,
  databaseURL: DATABASE_URL
}, 'agrogami-staging-password-reset');

let kmsClient;

function getRecoveryAdapters(db, auth) {
  const keyName = process.env[KMS_KEY_ENV];
  if (typeof keyName !== 'string' || !keyName.trim()) {
    throw new HttpsError('failed-precondition', 'Staging Cloud KMS key is not configured.');
  }
  try {
    if (!kmsClient) kmsClient = new KeyManagementServiceClient();
    const kms = createKmsPasswordAdapter({ client: kmsClient, crc32c, keyName });
    return createRtdbRecoveryAdapter({ db, auth, kms });
  } catch (_) {
    throw new HttpsError('failed-precondition', 'Staging password-reset recovery dependencies are not configured.');
  }
}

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
      // Release atomically: never delete a newer owner's lock.
      await ref.transaction((current) => {
        if (!current || current.owner !== owner) return;
        return null;
      }, undefined, false);
    } catch (_) {
      // The lease expires automatically; never remove another operation's lock.
    }
  };
}

async function resolveStagingMember(loginId, auth, db) {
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
  return uid;
}

function assertResetRequest(request) {
  if (!isAuthorizedAdmin(request)) {
    throw new HttpsError('permission-denied', 'শুধু Staging অ্যাডমিন এই কাজ করতে পারবেন।');
  }
  const data = request.data && typeof request.data === 'object' ? request.data : {};
  if (!isValidLoginId(data.loginId)) {
    throw new HttpsError('invalid-argument', 'member01 থেকে member27 পর্যন্ত সঠিক লগইন আইডি দিন।');
  }
  if (!isValidOperationId(data.operationId)) {
    throw new HttpsError('invalid-argument', 'একটি বৈধ ৩২-বাইট operation ID দিন; retry-তে একই ID ব্যবহার করতে হবে।');
  }
  return { loginId: data.loginId, operationId: data.operationId };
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

  const { loginId, operationId } = assertResetRequest(request);
  const auth = getAuth(app);
  const db = getDatabase(app);
  const uid = await resolveStagingMember(loginId, auth, db);
  const releaseLock = await acquireLock(db, uid);

  try {
    const adapters = getRecoveryAdapters(db, auth);
    const result = await runPasswordResetRecovery({
      identity: { projectId: STAGING_PROJECT_ID, uid, loginId },
      operationId,
      now: Date.now(),
      generatePassword: () => randomBytes(24).toString('base64url'),
      adapters
    });
    return { ...result, operationId };
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    // Do not return or log any credential on an incomplete/ambiguous operation.
    throw new HttpsError(
      'failed-precondition',
      'Reset operation এখনো সম্পূর্ণ হয়নি। একই operation ID দিয়ে retry করুন; নতুন ID দিয়ে আরেকটি reset শুরু করবেন না।'
    );
  } finally {
    await releaseLock();
  }
});

exports.acknowledgeStagingMemberPasswordReset = onCall({
  region: 'us-central1',
  serviceAccount: 'agrogami-test-worker@agrogami-test.iam.gserviceaccount.com',
  enforceAppCheck: false,
  timeoutSeconds: FUNCTION_TIMEOUT_SECONDS
}, async (request) => {
  if (!isAllowedProject(process.env.GCLOUD_PROJECT)) {
    throw new HttpsError('failed-precondition', 'এই Function শুধু Staging প্রকল্পে চলতে পারবে।');
  }

  const { loginId, operationId } = assertResetRequest(request);
  const auth = getAuth(app);
  const db = getDatabase(app);
  const uid = await resolveStagingMember(loginId, auth, db);
  const releaseLock = await acquireLock(db, uid);

  try {
    const adapters = getRecoveryAdapters(db, auth);
    return await acknowledgePasswordReset({
      identity: { projectId: STAGING_PROJECT_ID, uid, loginId },
      operationId,
      now: Date.now(),
      adapters
    });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError(
      'failed-precondition',
      'অস্থায়ী পাসওয়ার্ডের acknowledgement সম্পন্ন হয়নি। একই operation ID দিয়ে আবার চেষ্টা করুন।'
    );
  } finally {
    await releaseLock();
  }
});
