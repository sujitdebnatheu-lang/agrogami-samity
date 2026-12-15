const fs = require('node:fs');
const rules = JSON.parse(fs.readFileSync('database.rules.staging.json', 'utf8'));
const root = rules.rules?.agrogami_shromik_samity;
const secure = root?.secure_v2;
const stagingAdmin = 'atR4dDcwKbOwdIBmu1MbA7jRQhs2';
const productionAdmin = 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const adminRule = "auth != null && auth.uid === '" + stagingAdmin + "'";
const checks = [
  ['Staging rules JSON parses', !!root],
  ['Staging admin UID is used for legacy paths', root?.live_data_v1?.['.read'] === adminRule && root.live_data_v1['.write'] === adminRule && root.migration_backups?.['.read'] === adminRule && root.migration_backups['.write'] === adminRule],
  ['Production admin UID is absent from staging rules', !fs.readFileSync('database.rules.staging.json','utf8').includes(productionAdmin)],
  ['Members and summary require roster mapping and block forced-change sessions', secure?.shared?.members?.['.read']?.includes("child('userMap')") && secure.shared.members['.read'].includes('auth.token.mustChangePassword !== true') && secure.summary?.['.read']?.includes("child('userMap')") && secure.summary['.read'].includes('auth.token.mustChangePassword !== true')],
  ['Private data and user mapping are member-scoped and session-version checked', secure?.privateData?.$uid?.['.read']?.includes('auth.token.sessionVersion') && secure.userMap?.$uid?.['.read']?.includes('auth.token.sessionVersion')],
  ['Member UID mapping remains admin-only for Worker lookups', secure?.memberUidMap?.['.read'] === adminRule && secure.memberUidMap['.write'] === adminRule],
  ['Session metadata is server-only', secure?.sessionMetadata?.$uid?.['.read'] === false && secure.sessionMetadata.$uid['.write'] === false],
  ['Payment request writes require member ownership, current session, and pending status', secure?.paymentRequests?.$uid?.$requestId?.['.write']?.includes('auth.token.sessionVersion') && secure.paymentRequests.$uid.$requestId['.write'].includes("newData.child('status').val() === 'pending'")]
];
let failed = false;
for (const [name, ok] of checks) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failed = true; }
if (failed) process.exit(1);
