const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { randomBytes } = require('node:crypto');

initializeApp({ databaseURL: 'https://agrogami-shromik-samity-default-rtdb.firebaseio.com' });

const ADMIN_UID = 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const KNOWN_MEMBER01_UID = 'l6FoNN6fSuc2cPhXwi6rO9dSNSk2';
const ROOT = 'agrogami_shromik_samity';
const LEGACY_PATH = `${ROOT}/live_data_v1`;
const V2_PATH = `${ROOT}/secure_v2`;
const FIRST_MONTH_INDEX = 2025 * 12 + 3; // Apr 2025
const MONTH_CODES = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const MONTH_CODE_TO_NUMBER = Object.fromEntries(MONTH_CODES.map((code, index) => [code, index]));
function dhakaYearMonth(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka', year: 'numeric', month: 'numeric'
  }).formatToParts(date);
  return {
    year: Number(parts.find(p => p.type === 'year').value),
    month: Number(parts.find(p => p.type === 'month').value)
  };
}
function buildCompletedMonths(date = new Date()) {
  const { year, month } = dhakaYearMonth(date);
  const currentIndex = year * 12 + month - 1;
  const months = [];
  for (let index = FIRST_MONTH_INDEX; index < currentIndex; index++) {
    const y = Math.floor(index / 12);
    const m = index % 12;
    const amount = index < 2025 * 12 + 10 ? 200 : index < 2026 * 12 + 3 ? 1000 : 500;
    months.push({ key: MONTH_CODES[m] + String(y).slice(-2), amount });
  }
  return months;
}
function expectedPerMember(date = new Date()) {
  return buildCompletedMonths(date).reduce((sum, item) => sum + item.amount, 0);
}
function monthIndexFromKey(key) {
  const match = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(\d{2})$/.exec(key);
  if (!match) return null;
  const year = 2000 + Number(match[2]);
  return year * 12 + MONTH_CODE_TO_NUMBER[match[1]];
}

function requireAdmin(request) {
  if (!request.auth || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError('permission-denied', 'শুধু অনুমোদিত অ্যাডমিন এই কাজ করতে পারবেন।');
  }
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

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
  if (!Array.isArray(legacy.members) || legacy.members.length !== 27) {
    throw new HttpsError('failed-precondition', 'পুরোনো তালিকায় ২৭ জন সদস্য নিশ্চিত হয়নি; স্থানান্তর বন্ধ।');
  }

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
    if (!saved || JSON.stringify(saved.data) !== JSON.stringify(legacy)) {
      throw new HttpsError('failed-precondition', 'আগের ব্যাকআপের সঙ্গে বর্তমান হিসাব মেলেনি; কোনো তথ্য লেখা হয়নি।');
    }
  }

  const members = {};
  const privateData = {};
  let totalPaid = 0;
  let totalSubscriptionDue = 0;
  let totalRentDue = 0;
  // The approved contribution schedule is fixed at 20 months / ৳10,400.
  // Never import an outdated 21-month total from legacy metadata.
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
    const sourceMonths = (m.months && typeof m.months === 'object') ? m.months : {};
    // Only completed contribution months are migrated. Current/future entries remain in the untouched legacy backup.
    const months = {};
    for (const [key, value] of Object.entries(sourceMonths)) {
      const sourceMonthIndex = monthIndexFromKey(key);
      if (sourceMonthIndex === null || sourceMonthIndex < FIRST_MONTH_INDEX) {
        throw new HttpsError('failed-precondition', `${loginId}-এর ${key} মাসের হিসাবের মাস-চাবি সঠিক নয়; স্থানান্তর বন্ধ।`);
      }
      // Future/current-month entries remain in the untouched legacy backup and are not imported as completed dues.
      if (sourceMonthIndex >= currentMonthIndex) continue;
      if (!completedMonthKeys.has(key)) {
        throw new HttpsError('failed-precondition', `${loginId}-এর ${key} মাসের হিসাব নির্ধারিত সম্পন্ন মাসের তালিকায় নেই; স্থানান্তর বন্ধ।`);
      }
      const amount = Number(value);
      if (!Number.isFinite(amount) || amount < 0) {
        throw new HttpsError('failed-precondition', `${loginId}-এর ${key} মাসের টাকার অঙ্ক সঠিক নয়; স্থানান্তর বন্ধ।`);
      }
      months[key] = amount;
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
