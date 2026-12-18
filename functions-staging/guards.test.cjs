'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STAGING_PROJECT_ID,
  STAGING_ADMIN_UID,
  STAGING_MEMBER01_UID,
  isAllowedProject,
  isAuthorizedAdmin,
  isValidLoginId,
  isExpectedMemberIdentity,
  isMatchingMemberMap,
  isDefinitePasswordUpdateRejection
} = require('./guards');

test('project guard accepts only the staging Firebase project', () => {
  assert.equal(isAllowedProject(STAGING_PROJECT_ID), true);
  assert.equal(isAllowedProject('agrogami-shromik-samity'), false);
  assert.equal(isAllowedProject(undefined), false);
});

test('admin guard requires the exact staging UID and fresh authentication', () => {
  const now = 1_800_000_000;
  assert.equal(isAuthorizedAdmin({ auth: { uid: STAGING_ADMIN_UID, token: { auth_time: now - 60 } } }, now), true);
  assert.equal(isAuthorizedAdmin({ auth: { uid: 'production-admin-uid', token: { auth_time: now - 60 } } }, now), false);
  assert.equal(isAuthorizedAdmin({ auth: { uid: STAGING_ADMIN_UID, token: { auth_time: now - 901 } } }, now), false);
  assert.equal(isAuthorizedAdmin({ auth: { uid: STAGING_ADMIN_UID, token: { auth_time: now + 61 } } }, now), false);
  assert.equal(isAuthorizedAdmin({ auth: { uid: STAGING_ADMIN_UID } }, now), false);
  assert.equal(isAuthorizedAdmin({}, now), false);
});

test('login ID guard accepts only member01 through member27', () => {
  for (const id of ['member01', 'member09', 'member10', 'member27']) assert.equal(isValidLoginId(id), true);
  for (const id of ['member00', 'member28', 'member1', 'admin', '../member01', null]) assert.equal(isValidLoginId(id), false);
});

test('member identity guard pins member01 and requires staging email domain', () => {
  assert.equal(isExpectedMemberIdentity('member01', STAGING_MEMBER01_UID, 'member01@agrogami-test.firebaseapp.com'), true);
  assert.equal(isExpectedMemberIdentity('member01', 'other-uid', 'member01@agrogami-test.firebaseapp.com'), false);
  assert.equal(isExpectedMemberIdentity('member02', 'member02-uid', 'member02@agrogami-test.firebaseapp.com'), true);
  assert.equal(isExpectedMemberIdentity('member02', 'member02/child', 'member02@agrogami-test.firebaseapp.com'), false);
  assert.equal(isExpectedMemberIdentity('member02', 'member02-uid', 'member02@agrogami-shromik-samity.firebaseapp.com'), false);
});


test('member map must match both login ID and member number', () => {
  assert.equal(isMatchingMemberMap({ loginId: 'member01', memberId: 1 }, 'member01'), true);
  assert.equal(isMatchingMemberMap({ loginId: 'member01', memberId: 2 }, 'member01'), false);
  assert.equal(isMatchingMemberMap({ loginId: 'member02', memberId: 2 }, 'member01'), false);
  assert.equal(isMatchingMemberMap({ loginId: 'member02', memberId: 2 }, 'member02'), true);
  assert.equal(isMatchingMemberMap(null, 'member02'), false);
  assert.equal(isMatchingMemberMap({ loginId: 'member28', memberId: 28 }, 'member28'), false);
});

test('only explicit password validation errors are treated as definite rejections', () => {
  assert.equal(isDefinitePasswordUpdateRejection({ code: 'auth/invalid-password' }), true);
  assert.equal(isDefinitePasswordUpdateRejection({ code: 'auth/invalid-argument' }), true);
  assert.equal(isDefinitePasswordUpdateRejection({ code: 'auth/internal-error' }), false);
  assert.equal(isDefinitePasswordUpdateRejection(new Error('timeout')), false);
});
