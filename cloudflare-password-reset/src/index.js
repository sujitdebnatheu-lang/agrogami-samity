import { createRemoteJWKSet, jwtVerify } from "jose";
import { isValidMemberLoginId, isMatchingMemberMap, parseAndCleanCustomClaims, makeTemporaryPassword, isRecentAuthTime } from "./validation.js";

function getConfig(env) {
  const config = {
    projectId: env.FIREBASE_PROJECT_ID,
    adminUid: env.FIREBASE_ADMIN_UID,
    member01Uid: env.FIREBASE_MEMBER01_UID || "",
    databaseUrl: env.FIREBASE_DATABASE_URL,
    appOrigin: env.APP_ORIGIN,
    authDomain: env.FIREBASE_AUTH_DOMAIN,
    rtdbRootPath: env.FIREBASE_RTDB_ROOT_PATH || "agrogami_shromik_samity"
  };
  if (!config.projectId || !config.adminUid || !config.databaseUrl || !config.appOrigin || !config.authDomain ||
      !/^[a-z0-9-]+$/.test(config.projectId) || !/^https:\/\//.test(config.databaseUrl) ||
      !/^https:\/\//.test(config.appOrigin) || !/^[a-z0-9-]+\.firebaseapp\.com$/.test(config.authDomain) ||
      !/^[A-Za-z0-9_-]+$/.test(config.rtdbRootPath)) throw new Error("server_configuration_error");
  return config;
}
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const IDENTITY_SCOPE = "https://www.googleapis.com/auth/identitytoolkit";
const JWKS = createRemoteJWKSet(new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
));

let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

function json(data, status, origin, appOrigin) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "vary": "Origin"
  };
  if (origin === appOrigin) {
    headers["access-control-allow-origin"] = appOrigin;
    headers["access-control-allow-methods"] = "POST, OPTIONS";
    headers["access-control-allow-headers"] = "Authorization, Content-Type";
    headers["access-control-max-age"] = "600";
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function base64url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function pemToDer(pem) {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

async function getGoogleAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && cachedAccessTokenExpiresAt > now + 60) return cachedAccessToken;

  const header = { alg: "RS256", typ: "JWT", kid: serviceAccount.private_key_id };
  const claims = {
    iss: serviceAccount.client_email,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
    scope: IDENTITY_SCOPE
  };
  const unsigned = base64url(JSON.stringify(header)) + "." + base64url(JSON.stringify(claims));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned)
  );
  const assertion = unsigned + "." + base64url(new Uint8Array(signature));
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!response.ok) throw new Error("google_auth_failed");
  const tokenData = await response.json();
  if (typeof tokenData.access_token !== "string" || !Number.isFinite(Number(tokenData.expires_in))) {
    throw new Error("google_auth_failed");
  }
  cachedAccessToken = tokenData.access_token;
  cachedAccessTokenExpiresAt = now + Number(tokenData.expires_in);
  return cachedAccessToken;
}

async function verifyAdminToken(request, config) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("unauthorized");
  const token = authorization.slice(7).trim();
  if (!token || token.length > 8192) throw new Error("unauthorized");

  let payload;
  try {
    ({ payload } = await jwtVerify(token, JWKS, {
      issuer: "https://securetoken.google.com/" + config.projectId,
      audience: config.projectId,
      clockTolerance: 5
    }));
  } catch {
    // Invalid, expired, or unverifiable Firebase tokens are authentication failures,
    // not server errors. Keep cryptographic details out of the response.
    throw new Error("unauthorized");
  }
  if (payload.sub !== config.adminUid || payload.user_id !== config.adminUid) throw new Error("forbidden");
  if (!isRecentAuthTime(payload.auth_time, Date.now() / 1000)) {
    throw new Error("recent_login_required");
  }
  return token;
}

async function googleApi(path, accessToken, body, config) {
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/projects/" + config.projectId + "/" + path, {
    method: "POST",
    headers: {
      authorization: "Bearer " + accessToken,
      "content-type": "application/json"
    },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("identity_api_failed");
  return data;
}

async function resetMemberPassword(request, env, config) {
  const adminToken = await verifyAdminToken(request, config);
  // Fail closed if the Cloudflare rate-limit binding is missing.
  // The binding is scoped to this authenticated admin and is checked before any account lookup or mutation.
  if (!env.MEMBER_PASSWORD_RESET_LIMITER || typeof env.MEMBER_PASSWORD_RESET_LIMITER.limit !== "function") {
    throw new Error("server_configuration_error");
  }
  const rateLimit = await env.MEMBER_PASSWORD_RESET_LIMITER.limit({ key: config.adminUid });
  if (!rateLimit || rateLimit.success !== true) {
    return { status: 429, body: { error: "rate_limited" } };
  }

  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return { status: 415, body: { error: "json_required" } };
  }
  let rawBody;
  try { rawBody = await request.text(); }
  catch { return { status: 400, body: { error: "invalid_json" } }; }
  if (new TextEncoder().encode(rawBody).byteLength > 2048) {
    return { status: 413, body: { error: "request_too_large" } };
  }
  let input;
  try { input = JSON.parse(rawBody); }
  catch { return { status: 400, body: { error: "invalid_json" } }; }

  const loginId = input && input.loginId;
  if (!isValidMemberLoginId(loginId)) {
    return { status: 400, body: { error: "invalid_member" } };
  }

  let serviceAccount;
  try { serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON); }
  catch { throw new Error("server_configuration_error"); }
  if (serviceAccount.project_id !== config.projectId ||
      typeof serviceAccount.client_email !== "string" ||
      typeof serviceAccount.private_key !== "string" ||
      typeof serviceAccount.private_key_id !== "string") {
    throw new Error("server_configuration_error");
  }

  // Read both identity maps under the signed-in administrator's Firebase rules.
  // Never use a service-account database token, which would bypass RTDB rules.
  const mapBase = config.databaseUrl.replace(/\/$/, "") + "/" + config.rtdbRootPath + "/secure_v2";
  const authQuery = "?auth=" + encodeURIComponent(adminToken);
  const [uidResponse] = await Promise.all([
    fetch(mapBase + "/memberUidMap/" + loginId + ".json" + authQuery, {
      headers: { accept: "application/json" }
    })
  ]);
  if (!uidResponse.ok) throw new Error("member_map_unavailable");
  const uid = await uidResponse.json();
  if (typeof uid !== "string" || !uid.trim()) {
    return { status: 409, body: { error: "member_uid_not_mapped" } };
  }
  if (loginId === "member01" && config.member01Uid && uid !== config.member01Uid) {
    return { status: 409, body: { error: "member_identity_mismatch" } };
  }

  const userMapResponse = await fetch(mapBase + "/userMap/" + encodeURIComponent(uid) + ".json" + authQuery, {
    headers: { accept: "application/json" }
  });
  if (!userMapResponse.ok) throw new Error("user_map_unavailable");
  const userMap = await userMapResponse.json();
  if (!isMatchingMemberMap(userMap, loginId)) {
    return { status: 409, body: { error: "user_map_identity_mismatch" } };
  }

  const accessToken = await getGoogleAccessToken(serviceAccount);
  const accountInfo = await googleApi("accounts:lookup", accessToken, { localId: [uid] }, config);
  const user = Array.isArray(accountInfo.users) ? accountInfo.users[0] : null;
  const expectedEmail = loginId + "@" + config.authDomain;
  if (!user || user.localId !== uid || user.email !== expectedEmail || user.disabled === true) {
    return { status: 409, body: { error: "member_account_verification_failed" } };
  }

  // Create a one-time random password; it is returned only in this authenticated response.
  const random = new Uint8Array(24);
  crypto.getRandomValues(random);
  const temporaryPassword = makeTemporaryPassword(random);

  // Clear only the obsolete forced-change claims from any earlier Cloud Functions reset,
  // preserving every other custom claim. The member can then use the in-app change-password action.
  const customClaims = parseAndCleanCustomClaims(user.customAttributes);

  await googleApi("accounts:update", accessToken, {
    localId: uid,
    password: temporaryPassword,
    validSince: String(Math.floor(Date.now() / 1000)),
    customAttributes: JSON.stringify(customClaims)
  }, config);

  return {
    status: 200,
    body: {
      success: true,
      loginId,
      temporaryPassword,
      sessionsRevoked: true,
      passwordChangeRequired: false,
      message: "অস্থায়ী পাসওয়ার্ড তৈরি হয়েছে। সদস্যকে নিরাপদে দিন; লগইন করে অ্যাপের ‘পাসওয়ার্ড পরিবর্তন’ সুবিধা থেকে নিজের পাসওয়ার্ড সেট করতে হবে।"
    }
  };
}

export default {
  async fetch(request, env) {
    let config;
    try { config = getConfig(env); }
    catch { return json({ error: "server_configuration_error" }, 500, ""); }
    const origin = request.headers.get("origin") || "";
    if (request.method === "OPTIONS") {
      if (origin !== config.appOrigin) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": config.appOrigin,
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type",
          "access-control-max-age": "600",
          "vary": "Origin"
        }
      });
    }
    if (origin !== config.appOrigin) return json({ error: "origin_not_allowed" }, 403, "", config.appOrigin);
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/admin/reset-member-password") {
      return json({ error: "not_found" }, 404, origin, config.appOrigin);
    }
    try {
      const result = await resetMemberPassword(request, env, config);
      return json(result.body, result.status, origin, config.appOrigin);
    } catch (error) {
      const message = error && error.message;
      const status = message === "unauthorized" || message === "recent_login_required" ? 401 :
        message === "forbidden" ? 403 : 500;
      const code = message === "recent_login_required" ? "admin_relogin_required" :
        status === 401 ? "unauthorized" :
        status === 403 ? "forbidden" : "password_reset_failed";
      return json({ error: code }, status, origin, config.appOrigin);
    }
  }
};
