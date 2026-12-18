'use strict';

const STAGING_PROJECT_ID = 'agrogami-test';
const STAGING_ADMIN_UID = 'atR4dDcwKbOwdIBmu1MbA7jRQhs2';
const STAGING_MEMBER01_UID = 'ae97veFCAlfuCxINMe0scvekALB3';

function isAllowedProject(projectId) {
  return projectId === STAGING_PROJECT_ID;
}

function isAuthorizedAdmin(request, nowSeconds = Date.now() / 1000, maxAgeSeconds = 15 * 60) {
  if (!request || !request.auth || request.auth.uid !== STAGING_ADMIN_UID) return false;
  const authTime = request.auth.token && request.auth.token.auth_time;
  return Number.isFinite(authTime) && Number.isFinite(nowSeconds) &&
    authTime <= nowSeconds + 60 && authTime >= nowSeconds - maxAgeSeconds;
}

function isValidLoginId(loginId) {
  return typeof loginId === 'string' && /^member(?:0[1-9]|1[0-9]|2[0-7])$/.test(loginId);
}

function isExpectedMemberIdentity(loginId, uid, email) {
  if (!isValidLoginId(loginId) || typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return false;
  if (loginId === 'member01' && uid !== STAGING_MEMBER01_UID) return false;
  return email === `${loginId}@agrogami-test.firebaseapp.com`;
}

function isMatchingMemberMap(userMap, loginId) {
  if (!isValidLoginId(loginId) || !userMap || typeof userMap !== 'object' || Array.isArray(userMap)) return false;
  return Number(userMap.memberId) === Number(loginId.slice(6)) && userMap.loginId === loginId;
}

function isDefinitePasswordUpdateRejection(error) {
  return ['auth/invalid-password', 'auth/invalid-argument'].includes(error && error.code);
}

module.exports = {
  STAGING_PROJECT_ID,
  STAGING_ADMIN_UID,
  STAGING_MEMBER01_UID,
  isAllowedProject,
  isAuthorizedAdmin,
  isValidLoginId,
  isExpectedMemberIdentity,
  isMatchingMemberMap,
  isDefinitePasswordUpdateRejection
};
