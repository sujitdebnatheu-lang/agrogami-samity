const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const rules = JSON.parse(fs.readFileSync(path.join(root, 'database.rules.json'), 'utf8'));
const fn = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const secure = rules.rules.agrogami_shromik_samity.secure_v2;
const admin = 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const checks = [
  ['RTDB rules JSON parses', !!rules.rules],
  ['legacy live_data_v1 has no public grant', !JSON.stringify(rules.rules.agrogami_shromik_samity.live_data_v1 || {}).includes('true')],
  ['privateData parent read is admin-only', secure.privateData['.read'] === `auth != null && auth.uid === '${admin}'`],
  ['member privateData read is own UID or admin', secure.privateData.$uid['.read'].includes('auth.uid === $uid') && secure.privateData.$uid['.read'].includes(admin)],
  ['privateData writes are admin-only', secure.privateData.$uid['.write'] === `auth != null && auth.uid === '${admin}'`],
  ['shared data read requires authentication', secure.shared.members['.read'] === 'auth != null' && secure.shared.finance['.read'] === 'auth != null'],
  ['summary read requires authentication', secure.summary['.read'] === 'auth != null'],
  ['provisioner validates 27 unique legacy member IDs', fn.includes('oldMembers.length !== 27') && fn.includes('new Set(ids).size !== 27')],
  ['member01 cannot be recreated if missing', fn.includes('আগে থেকে থাকা member01 অ্যাকাউন্টটি পাওয়া যায়নি')],
  ['existing account passwords are not reset', !/updateUser\s*\([^)]*password/.test(fn)],
  ['member01 UID is pinned', fn.includes('user.uid !== KNOWN_MEMBER01_UID')],
  ['migration verifies mapped Auth emails', fn.includes('authUser.email !== expectedEmail')],
  ['migration creates a legacy backup before writing v2', fn.indexOf('await backupRef.set') < fn.indexOf('await db.ref().update(updates)')],
  ['migration does not delete legacy data', !/legacyRef\.remove\s*\(/.test(fn)],
  ['client uses Firebase Authentication', html.includes('signInWithEmailAndPassword')],
  ['client does not contain old plaintext passwords', !html.includes('admin123') && !html.includes('1234')],
  ['client DEFAULT_DATA contains no member identities or private dues', (() => { const block = html.match(/const DEFAULT_DATA = \{([\s\S]*?)\n  \};/); return !!block && !block[1].includes('Anggur miha') && !block[1].includes('rentDue') && !block[1].includes('months:') && !block[1].includes('password'); })()],
  ['client does not read/write the old live_data_v1 path', !html.includes('live_data_v1')],
  ['client member data reads are scoped by UID', html.includes('privateData/${user.uid}')],
  ['client admin writes are role-gated', html.includes("session.role !== 'admin' || !secureReady")],
  ['client includes password change flow', html.includes('updatePassword(auth.currentUser')],
  ['client has exactly 20 contribution months', (() => { const block = html.match(/const MONTHS_CONFIG = \[([\s\S]*?)\n  \];/); return !!block && (block[1].match(/\{ key:/g) || []).length === 20 && !block[1].includes("key: 'dec26'"); })()],
  ['monthly contribution rates total 10400', (() => { const block = html.match(/const MONTHS_CONFIG = \[([\s\S]*?)\n  \];/); return !!block && [...block[1].matchAll(/rate: (\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0) === 10400; })()],
  ['migration pins the approved 20-month total at 10400', fn.includes('const expectedPerMember = EXPECTED_PER_MEMBER') && fn.includes('const EXPECTED_PER_MEMBER = 10400')],
  ['migration excludes stray December 2026 contribution data', fn.includes("if (key === 'dec26') continue")],
  ['client aggregate totals only the configured 20 months', html.includes('MONTHS_CONFIG.reduce((sum, month) => sum + Number(member.months[month.key] || 0), 0)')],
  ['backup restore filters out months outside the approved schedule', html.includes('Object.entries(m.months||{}).filter(([key])=>VALID_MONTH_KEYS.has(key))')]
];
let failed = false;
for (const [name, ok] of checks) {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}\n`);
  if (!ok) failed = true;
}
if (failed) process.exit(1);
