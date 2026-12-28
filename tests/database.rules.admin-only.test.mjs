import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import { ref, get, set } from 'firebase/database';

const PROJECT_ID = 'agrogami-shromik-samity-emulator';
const ADMIN_UID = 'atR4dDcwKbOwdIBmu1MbA7jRQhs2';
const MEMBER_UIDS = [
  'staging-member01-test-uid',
  'staging-member02-test-uid',
  ...Array.from({ length: 25 }, (_, i) => `staging-member${String(i + 3).padStart(2, '0')}-test-uid`)
];
const ROOT = 'agrogami_shromik_samity/secure_v2';
let env;

before(async () => {
  const rules = await readFile(resolve(process.cwd(), 'database.rules.staging.json'), 'utf8');
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    database: { rules, host: '127.0.0.1', port: 9000 }
  });
  await env.withSecurityRulesDisabled(async context => {
    const db = context.database();
    await set(ref(db, `${ROOT}/shared/members`), { '1': { name: 'সদস্য ১' } });
    await set(ref(db, `${ROOT}/shared/finance`), { expectedPerMember: 10400 });
    await set(ref(db, `${ROOT}/summary`), { totalDue: 5000 });
    await set(ref(db, `${ROOT}/privateData/${MEMBER_UIDS[0]}`), { memberId: 1 });
    await set(ref(db, `${ROOT}/userMap/${MEMBER_UIDS[0]}`), { memberId: 1, loginId: 'member01' });
    await set(ref(db, `${ROOT}/paymentRequests/${MEMBER_UIDS[0]}/request-1`), { amount: 500, status: 'pending' });
  });
});

after(async () => { if (env) await env.cleanup(); });

test('the configured staging admin can read and write secure_v2', async () => {
  const db = env.authenticatedContext(ADMIN_UID).database();
  await assertSucceeds(get(ref(db, ROOT)));
  await assertSucceeds(get(ref(db, `${ROOT}/shared/finance`)));
  await assertSucceeds(get(ref(db, `${ROOT}/privateData`)));
  await assertSucceeds(set(ref(db, `${ROOT}/admin-only-test`), { ok: true }));
});

test('all 27 member accounts are denied read and write access', async () => {
  for (const uid of MEMBER_UIDS) {
    const db = env.authenticatedContext(uid).database();
    for (const path of [
      ROOT,
      `${ROOT}/shared/members`,
      `${ROOT}/shared/finance`,
      `${ROOT}/summary`,
      `${ROOT}/privateData/${uid}`,
      `${ROOT}/userMap/${uid}`,
      `${ROOT}/paymentRequests/${uid}`
    ]) {
      await assertFails(get(ref(db, path)));
    }
    await assertFails(set(ref(db, `${ROOT}/member-write-test`), { uid }));
  }
});

test('other authenticated users and unauthenticated users are denied', async () => {
  const otherDb = env.authenticatedContext('unmapped-staging-user').database();
  const anonymousDb = env.unauthenticatedContext().database();
  await assertFails(get(ref(otherDb, ROOT)));
  await assertFails(set(ref(otherDb, `${ROOT}/unauthorized-write`), true));
  await assertFails(get(ref(anonymousDb, ROOT)));
  await assertFails(set(ref(anonymousDb, `${ROOT}/anonymous-write`), true));
});
