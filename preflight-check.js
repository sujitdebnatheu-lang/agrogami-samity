const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const rules = JSON.parse(read('database.rules.json'));
const functions = read('functions/index.js');
const stageFunction = functions.split('exports.stageLegacyBackup')[1]?.split('// Creates missing accounts only')[0] || '';
const resetFunction = functions.split('exports.resetMemberPassword')[1]?.split('// One-time, admin-only migration')[0] || '';
const resetWritesOnlySessionCutoff =
  resetFunction.includes('sessionMetaRef.transaction((current) =>') &&
  resetFunction.includes('sessionVersion,') &&
  resetFunction.includes('revokeTime: preliminaryRevokeTime') &&
  resetFunction.includes("sessionMetaRef.child('revokeTime').set(revokeTime)") &&
  !resetFunction.includes("sessionMetaRef.set(");
const accounting = read('functions/accounting.js');
const officeLedger = read('functions/office-ledger.js');
const html = read('index.html');
const readme = read('README-BN.txt');
const firebaseConfig = JSON.parse(read('firebase.json'));
const firebaseTestConfig = JSON.parse(read('firebase.test.json'));
const secure = rules.rules?.agrogami_shromik_samity?.secure_v2;
const admin = 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const adminRule = "auth != null && auth.uid === '" + admin + "'";
const defaultData = html.match(/const DEFAULT_DATA = \{([\s\S]*?)\n  \};/);
const checks = [
  ['RTDB rules JSON parses', !!rules.rules],
  ['production Firebase config does not deploy Cloud Functions', !firebaseConfig.functions],
  ['Cloud Functions are isolated to the emulator-only config', firebaseTestConfig.functions?.[0]?.source === 'functions' && firebaseTestConfig.emulators?.functions?.port === 5001],
  ['legacy staging and migration backups are admin-only', rules.rules.agrogami_shromik_samity?.live_data_v1?.['.read'] === adminRule && rules.rules.agrogami_shromik_samity.live_data_v1['.write'] === adminRule && rules.rules.agrogami_shromik_samity?.migration_backups?.['.read'] === adminRule && rules.rules.agrogami_shromik_samity.migration_backups['.write'] === adminRule],
  ['privateData parent read is admin-only', secure?.privateData?.['.read'] === adminRule],
  ['member privateData read is own UID, admin, and current session version only', secure?.privateData?.$uid?.['.read']?.includes('auth.uid === $uid') && secure.privateData.$uid['.read'].includes(admin) && secure.privateData.$uid['.read'].includes('auth.token.sessionVersion') && secure.sessionMetadata?.$uid?.['.read'] === false && secure.sessionMetadata.$uid['.write'] === false],
  ['privateData writes are admin-only', secure?.privateData?.$uid?.['.write'] === adminRule],
  ['shared profiles and summary require authentication and block forced-change members; finance is admin-only', secure?.shared?.members?.['.read']?.includes('auth != null') && secure.shared.members['.read'].includes('auth.token.mustChangePassword !== true') && secure.shared.members['.read'].includes("child('userMap')") && secure.shared.members['.read'].includes(admin) && secure.shared.finance['.read'] === adminRule && secure.summary?.['.read']?.includes('auth != null') && secure.summary['.read'].includes('auth.token.mustChangePassword !== true') && secure.summary['.read'].includes("child('userMap')") && secure.summary['.read'].includes(admin)],
  ['member UID map is admin-only', secure?.memberUidMap?.['.read'] === adminRule && secure.memberUidMap['.write'] === adminRule],
  ['admin-only JSON staging validates 27 unique members', !!stageFunction && stageFunction.includes('requireAdmin(request)') && stageFunction.includes('validateLegacyMembers(backup.members)')],
  ['JSON staging removes plaintext member passwords', !!stageFunction && stageFunction.includes("delete member.password")],
  ['JSON staging refuses to overwrite different legacy data', !!stageFunction && stageFunction.includes('Firebase-এ আগে থেকেই ভিন্ন পুরোনো হিসাব আছে')],
  ['setup page exposes the authenticated JSON staging step', read('setup.html').includes("httpsCallable(functions, 'stageLegacyBackup')") && read('setup.html').includes('backupFile')],
  ['Spark setup uses browser Firebase SDK without Cloud Functions', read('setup-free.html').includes('createUserWithEmailAndPassword') && read('setup-free.html').includes('migration_backups/live_data_v1_before_secure_v2') && !read('setup-free.html').includes('httpsCallable')],
  ['provisioner requires 27 distinct member IDs', functions.includes('oldMembers.length !== 27') && functions.includes('new Set(ids).size !== 27')],
  ['member01 cannot be recreated if missing', functions.includes('আগে থেকে থাকা member01 অ্যাকাউন্টটি পাওয়া যায়নি')],
  ['new accounts get random unique temporary passwords', functions.includes("randomBytes(24).toString('base64url')")],
  ['member password reset is admin-only and repeatable', !!resetFunction && resetFunction.includes('requireAdmin(request)') && resetFunction.includes('auth.updateUser(uid, { password: temporaryPassword })')],
  ['reset rotates a server-side session version and revokes refresh tokens without storing the temporary password', !!resetFunction && resetWritesOnlySessionCutoff && resetFunction.includes('auth.revokeRefreshTokens(uid)') && resetFunction.includes('tokensValidAfterTime') && resetFunction.includes('sessionVersion')],
  ['forced password change verifies passwordUpdatedAt through Auth REST lookup, not unsupported Admin metadata', functions.includes('getPasswordUpdatedAtFromAuthRest(authorization, uid)') && !functions.includes('user.metadata.passwordUpdatedAt') && read('functions/auth-password-updated-at.js').includes('accounts:lookup')],
  ['failed credential update restores only its own session metadata', functions.includes('restorePasswordResetSessionMetadata(sessionMetaRef, sessionVersion, previousSessionMetadata)') && functions.includes('isDefinitePasswordUpdateRejection(updateError)') && read('functions/password-reset-session.js').includes('current.sessionVersion !== ownedSessionVersion')],
  ['member01 UID is pinned', functions.includes('user.uid !== KNOWN_MEMBER01_UID') && functions.includes('uid !== KNOWN_MEMBER01_UID')],
  ['migration verifies mapped Auth emails', functions.includes('authUser.email !== expectedEmail')],
  ['migration backs up legacy data before writing v2', functions.indexOf('await backupRef.set') >= 0 && functions.indexOf('await backupRef.set') < functions.indexOf('await db.ref().update(updates)')],
  ['migration does not delete legacy data', !/legacyRef\.remove\s*\(/.test(functions)],
  ['migration calculates dues from completed months', functions.includes('buildCompletedMonths()') && functions.includes('completedMonthKeys')],
  ['accounting helper uses Bangladesh time', accounting.includes("timeZone: 'Asia/Dhaka'") && accounting.includes('function buildCompletedMonths')],
  ['office bill ledger allocates actual monthly bills by member count', officeLedger.includes('function allocateOfficeBill') && officeLedger.includes('memberShares')],
  ['office arrears calculation subtracts only actual office collections', officeLedger.includes('function calculateOfficeRentDue') && officeLedger.includes('collected')],
  ['office arrears are not treated as a cash expense', !html.includes('allSubPaid - allRentDue') && html.includes('পাওনা; নগদ ব্যয় নয়')],
  ['cashier cash is kept separate and unknown until entered', html.includes('treasurerCash: null') && html.includes('treasurerCash === null')],
  ['total cash is only bank balance plus separately entered cashier cash', html.includes('const totalCash = treasurerCash === null ? null : bankCash + treasurerCash') && html.includes('treasurerCash === null ? \'হিসাব যোগ হয়নি\' : fmt(totalCash)')],
  ['subscription and office arrears do not calculate or reduce cash-on-hand', !html.includes('allSubPaid - allRentDue') && html.includes('const totalCash = treasurerCash === null ? null : bankCash + treasurerCash')],
  ['individual office collections are stored under each member privateData node', html.includes('officePayments:appData.officePayments.filter') && html.includes('privateData/\${uid}')],
  ['shared finance does not expose individual office payment records', !html.includes('officePayments:appData.officePayments,') && html.includes('officeBills:appData.officeBills.map')],
  ['office bill shares are calculated from the recorded member list', html.includes('bill.memberIds.map(Number)') && html.includes('const totalPaisa=Math.round((rent+electricity+other)*100)')],
  ['office arrears include member-specific private collections', html.includes('const collected = appData.officePayments.filter(p => Number(p.memberId) === id)')],
  ['office ledger UI is rendered only for admins', html.includes("if (session.role !== 'admin') { card.classList.add('hidden'); return; }")],
  ['actual office bill payments are separately recorded with date and source', html.includes('window.addOfficeBillPayment') && html.includes('officeBillPaymentSource') && html.includes('officeBillPayments')],
  ['app builds its month list dynamically', html.includes('let MONTHS_CONFIG = buildCompletedMonths()') && html.includes("timeZone: 'Asia/Dhaka'")],
  ['client uses Firebase Authentication', html.includes('signInWithEmailAndPassword')],
  ['client has no embedded member/private account data', !!defaultData && !/months\s*:|rentDue|password|member0[1-9]/.test(defaultData[1])],
  ['client does not read/write the old live_data_v1 path', !html.includes('live_data_v1')],
  ['client reads private data scoped to the signed-in UID', html.includes('privateData/\${user.uid}')],
  ['client includes a password change flow', html.includes('updatePassword(auth.currentUser')],
  ['README no longer documents a shared default password', !readme.includes('Member@12345') && readme.includes('প্রত্যেকবার আলাদা random অস্থায়ী পাসওয়ার্ড')],
  ['README documents dynamic completed-month totals', readme.includes('চলতি মাস শেষ না হওয়া পর্যন্ত') && readme.includes('১০,৪০০') && readme.includes('১০,৯০০')]
];
let failed = false;
for (const [name, ok] of checks) {
  process.stdout.write((ok ? 'PASS ' : 'FAIL ') + name + '\n');
  if (!ok) failed = true;
}
if (failed) process.exit(1);

// Finance access is administrator-only; member clients do not read this node.
