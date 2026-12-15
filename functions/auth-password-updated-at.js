'use strict';

const DEFAULT_FIREBASE_WEB_API_KEY = 'AIzaSyCYwdrCWqs8Ww1tGZa_d_Fj2sUsHxagEUg';

/**
 * Read the authenticated account's authoritative passwordUpdatedAt timestamp.
 *
 * The Admin Node.js SDK UserMetadata does not expose passwordUpdatedAt.
 * Identity Toolkit's accounts:lookup response does, and accepts the caller's
 * already-verified Firebase ID token. Never accept a UID or timestamp supplied
 * by the client as proof of a password change.
 */
async function getPasswordUpdatedAtFromAuthRest(authorizationHeader, expectedUid, emulatorUser = null) {
  const match = typeof authorizationHeader === 'string'
    ? authorizationHeader.match(/^Bearer\s+(.+)$/i)
    : null;
  if (!match || !match[1]) throw new Error('Missing Firebase ID token');

  const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (emulatorHost) {
    // The Functions Emulator blocks outbound HTTP from its runtime. Integration
    // tests therefore inject a privileged marker into this emulator-only user
    // record AFTER changing the password. This branch is impossible in production.
    if (!emulatorUser || emulatorUser.uid !== expectedUid) {
      throw new Error('Missing verified Auth Emulator test user');
    }
    const emulatorTimestamp = Number(emulatorUser.customClaims?.emulatorTestPasswordUpdatedAt);
    if (!Number.isFinite(emulatorTimestamp) || emulatorTimestamp <= 0) {
      throw new Error('Auth Emulator test password timestamp is missing');
    }
    return emulatorTimestamp;
  }
  const endpoint = emulatorHost
    ? `http://${emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:lookup`
    : 'https://identitytoolkit.googleapis.com/v1/accounts:lookup';
  const apiKey = process.env.FIREBASE_WEB_API_KEY || DEFAULT_FIREBASE_WEB_API_KEY;

  const response = await fetch(`${endpoint}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idToken: match[1] }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Firebase Auth lookup failed: HTTP ${response.status}`);

  const payload = await response.json();
  if (!Array.isArray(payload.users) || payload.users.length !== 1) {
    throw new Error('Firebase Auth lookup returned an unexpected user count');
  }
  const user = payload.users[0];
  if (user.localId !== expectedUid) throw new Error('Firebase Auth lookup UID mismatch');

  const passwordUpdatedAt = Number(user.passwordUpdatedAt);
  if (!Number.isFinite(passwordUpdatedAt) || passwordUpdatedAt <= 0) {
    throw new Error('Firebase Auth did not return a valid passwordUpdatedAt timestamp');
  }
  return passwordUpdatedAt;
}

module.exports = { getPasswordUpdatedAtFromAuthRest };
