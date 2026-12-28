import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import { ref, get, set, update } from 'firebase/database';

const PROJECT_ID = 'agrogami-shromik-samity-emulator';
const ADMIN_UID = process.env.RTDB_TEST_ADMIN_UID || 'YdEMR2gv1GMOrSHwQBb4AiupwXp1';
const RULES_FILE = process.env.RTDB_RULES_FILE || 'database.rules.json';
const MEMBER01_UID = 'l6FoNN6fSuc2cPhXwi6rO9dSNSk2';
const MEMBER02_UID = 'emulator-member02-uid';
const ROOT = 'agrogami_shromik_samity/secure_v2';
let env;

before(async () => {
  const rules = await readFile(resolve(process.cwd(), RULES_FILE), 'utf8');
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    database: { rules, host: '127.0.0.1', port: 9000 }
  });
  await env.withSecurityRulesDisabled(async context => {
    const db = context.database();
    await set(ref(db, `${ROOT}/shared/members`), { '1': { name: 'সদস্য ১' }, '2': { name: 'সদস্য ২' } });
    await set(ref(db, `${ROOT}/shared/finance`), { expectedPerMember: 10400 });
    await set(ref(db, `${ROOT}/summary`), { totalDue: 5000 });
    await set(ref(db, `${ROOT}/privateData/${MEMBER01_UID}`), { memberId: 1, months: { apr25: 200 }, rentDue: 0 });
    await set(ref(db, `${ROOT}/privateData/${MEMBER02_UID}`), { memberId: 2, months: { apr25: 400 }, rentDue: 100 });
    await set(ref(db, `${ROOT}/userMap/${MEMBER01_UID}`), { memberId: 1, loginId: 'member01' });
    await set(ref(db, `${ROOT}/userMap/${MEMBER02_UID}`), { memberId: 2, loginId: 'member02' });
    await set(ref(db, `${ROOT}/sessionMetadata/${MEMBER02_UID}/sessionVersion`), 'version-2');
  });
});

after(async () => { if (env) await env.cleanup(); });

test('members can read shared profiles and aggregate summary but not finance', async () => {
  const db = env.authenticatedContext(MEMBER01_UID).database();
  await assertSucceeds(get(ref(db, `${ROOT}/shared/members`)));
  await assertFails(get(ref(db, `${ROOT}/shared/finance`)));
  await assertSucceeds(get(ref(db, `${ROOT}/summary`)));
});

test('authenticated accounts not mapped to a samity member cannot read shared data', async () => {
  const db = env.authenticatedContext('unmapped-auth-user').database();
  await assertFails(get(ref(db, `${ROOT}/shared/members`)));
  await assertFails(get(ref(db, `${ROOT}/summary`)));
});

test('a member can read their own private data', async () => {
  const db = env.authenticatedContext(MEMBER01_UID).database();
  const snap = await assertSucceeds(get(ref(db, `${ROOT}/privateData/${MEMBER01_UID}`)));
  assert.equal(snap.val().memberId, 1);
});

test('a member cannot read another member private data or privateData parent', async () => {
  const db = env.authenticatedContext(MEMBER01_UID).database();
  await assertFails(get(ref(db, `${ROOT}/privateData/${MEMBER02_UID}`)));
  await assertFails(get(ref(db, `${ROOT}/privateData`)));
});

test('a member can read only their own user mapping', async () => {
  const db = env.authenticatedContext(MEMBER01_UID).database();
  await assertSucceeds(get(ref(db, `${ROOT}/userMap/${MEMBER01_UID}`)));
  await assertFails(get(ref(db, `${ROOT}/userMap/${MEMBER02_UID}`)));
  await assertFails(get(ref(db, `${ROOT}/userMap`)));
});

test('members cannot write shared data, summary, or private data', async () => {
  const db = env.authenticatedContext(MEMBER01_UID).database();
  await assertFails(set(ref(db, `${ROOT}/shared/finance/expectedPerMember`), 1));
  await assertFails(set(ref(db, `${ROOT}/summary/totalDue`), 1));
  await assertFails(set(ref(db, `${ROOT}/privateData/${MEMBER01_UID}/rentDue`), 1));
});

test('admin can read all private data and write protected records', async () => {
  const db = env.authenticatedContext(ADMIN_UID).database();
  await assertSucceeds(get(ref(db, `${ROOT}/privateData`)));
  await assertSucceeds(get(ref(db, `${ROOT}/shared/finance`)));
  await assertSucceeds(get(ref(db, `${ROOT}/userMap`)));
  await assertSucceeds(set(ref(db, `${ROOT}/shared/finance/expectedPerMember`), 10400));
  await assertSucceeds(set(ref(db, `${ROOT}/privateData/${MEMBER02_UID}/rentDue`), 100));
});


test('forced password change blocks member data access until claim is cleared', async () => {
  const db = env.authenticatedContext(MEMBER01_UID, { mustChangePassword: true }).database();
  await assertFails(get(ref(db, `${ROOT}/shared/members`)));
  await assertFails(get(ref(db, `${ROOT}/summary`)));
  await assertFails(get(ref(db, `${ROOT}/privateData/${MEMBER01_UID}`)));
  await assertFails(get(ref(db, `${ROOT}/userMap/${MEMBER01_UID}`)));
  await assertFails(get(ref(db, `${ROOT}/paymentRequests/${MEMBER01_UID}`)));
  await assertFails(set(ref(db, `${ROOT}/paymentRequests/${MEMBER01_UID}/forced-change-blocked`), {
    memberId: 1, memberName: 'সদস্য ১', amount: 100, method: 'বিকাশ',
    transactionId: 'TXN-BLOCKED', paymentDate: '2026-12-08', status: 'pending', submittedAt: Date.now()
  }));
});

test('old session versions are denied while the current version is allowed', async () => {
  const staleDb = env.authenticatedContext(MEMBER02_UID, { sessionVersion: 'version-1' }).database();
  await assertFails(get(ref(staleDb, `${ROOT}/privateData/${MEMBER02_UID}`)));
  await assertFails(get(ref(staleDb, `${ROOT}/shared/members`)));
  const unversionedDb = env.authenticatedContext(MEMBER02_UID).database();
  await assertFails(get(ref(unversionedDb, `${ROOT}/shared/members`)));
  const freshDb = env.authenticatedContext(MEMBER02_UID, { sessionVersion: 'version-2' }).database();
  await assertSucceeds(get(ref(freshDb, `${ROOT}/privateData/${MEMBER02_UID}`)));
  await assertSucceeds(get(ref(freshDb, `${ROOT}/shared/members`)));
  await assertFails(get(ref(freshDb, `${ROOT}/sessionMetadata/${MEMBER02_UID}`)));
  await assertFails(set(ref(freshDb, `${ROOT}/sessionMetadata/${MEMBER02_UID}/revokeTime`), 1));
});

test('admin access is preserved even if the forced-change claim is present', async () => {
  const db = env.authenticatedContext(ADMIN_UID, { mustChangePassword: true }).database();
  await assertSucceeds(get(ref(db, `${ROOT}/shared/members`)));
  await assertSucceeds(get(ref(db, `${ROOT}/summary`)));
  await assertSucceeds(get(ref(db, `${ROOT}/privateData`)));
});

test('unauthenticated users cannot read protected data', async () => {
  const db = env.unauthenticatedContext().database();
  await assertFails(get(ref(db, `${ROOT}/shared/members`)));
  await assertFails(get(ref(db, `${ROOT}/summary`)));
  await assertFails(get(ref(db, `${ROOT}/privateData/${MEMBER01_UID}`)));
});


test('a member can create and read only their own chanda payment request', async () => {
  const db = env.authenticatedContext(MEMBER01_UID).database();
  const request = {
    memberId: 1, memberName: 'সদস্য ১', amount: 500, method: 'বিকাশ',
    transactionId: 'TXN-12345', paymentDate: '2026-12-08',
    status: 'pending', submittedAt: Date.now()
  };
  await assertSucceeds(set(ref(db, `${ROOT}/paymentRequests/${MEMBER01_UID}/request-001`), request));
  await assertSucceeds(get(ref(db, `${ROOT}/paymentRequests/${MEMBER01_UID}/request-001`)));
  await assertFails(get(ref(db, `${ROOT}/paymentRequests`)));
  await assertFails(get(ref(db, `${ROOT}/paymentRequests/${MEMBER02_UID}`)));
});

test('a member cannot create a request for another member or change an existing request', async () => {
  const db = env.authenticatedContext(MEMBER01_UID).database();
  const other = {
    memberId: 2, memberName: 'সদস্য ২', amount: 500, method: 'বিকাশ',
    transactionId: 'TXN-OTHER', paymentDate: '2026-12-08',
    status: 'pending', submittedAt: Date.now()
  };
  await assertFails(set(ref(db, `${ROOT}/paymentRequests/${MEMBER02_UID}/forged`), other));
  await assertFails(set(ref(db, `${ROOT}/paymentRequests/${MEMBER01_UID}/request-001`), {...other, memberId:1}));
});

test('only the admin can approve or reject a payment request', async () => {
  const memberDb = env.authenticatedContext(MEMBER01_UID).database();
  await assertFails(update(ref(memberDb, `${ROOT}/paymentRequests/${MEMBER01_UID}/request-001`), {status:'approved', receiptNo:'FAKE'}));
  const adminDb = env.authenticatedContext(ADMIN_UID).database();
  await assertSucceeds(get(ref(adminDb, `${ROOT}/paymentRequests`)));
  await assertSucceeds(update(ref(adminDb, `${ROOT}/paymentRequests/${MEMBER01_UID}/request-001`), {status:'approved', receiptNo:'AGS-TEST'}));
});

test('only the admin can read and write the legacy staging node and migration backups', async () => {
  const adminDb = env.authenticatedContext(ADMIN_UID).database();
  const memberDb = env.authenticatedContext(MEMBER01_UID).database();
  const legacyPath = 'agrogami_shromik_samity/live_data_v1';
  const backupPath = 'agrogami_shromik_samity/migration_backups/live_data_v1_before_secure_v2';
  await assertSucceeds(set(ref(adminDb, legacyPath), { members: [] }));
  await assertSucceeds(get(ref(adminDb, legacyPath)));
  await assertFails(get(ref(memberDb, legacyPath)));
  await assertFails(set(ref(memberDb, legacyPath), { members: [] }));
  await assertSucceeds(set(ref(adminDb, backupPath), { backedUpAt: 'test', data: { members: [] } }));
  await assertSucceeds(get(ref(adminDb, backupPath)));
  await assertFails(get(ref(memberDb, backupPath)));
  await assertFails(set(ref(memberDb, backupPath), { data: {} }));
});

test('unauthenticated users cannot access legacy staging or migration backups', async () => {
  const db = env.unauthenticatedContext().database();
  await assertFails(get(ref(db, 'agrogami_shromik_samity/live_data_v1')));
  await assertFails(get(ref(db, 'agrogami_shromik_samity/migration_backups')));
});
