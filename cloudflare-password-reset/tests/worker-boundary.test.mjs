import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const APP_ORIGIN = "https://sujitdebnatheu-lang.github.io";
const TEST_ENV = {
  FIREBASE_PROJECT_ID: "agrogami-shromik-samity",
  FIREBASE_ADMIN_UID: "YdEMR2gv1GMOrSHwQBb4AiupwXp1",
  FIREBASE_MEMBER01_UID: "l6FoNN6fSuc2cPhXwi6rO9dSNSk2",
  FIREBASE_DATABASE_URL: "https://agrogami-shromik-samity-default-rtdb.firebaseio.com",
  APP_ORIGIN,
  FIREBASE_AUTH_DOMAIN: "agrogami-shromik-samity.firebaseapp.com"
};

test("allows CORS preflight only from the configured app origin", async () => {
  const allowed = await worker.fetch(new Request("https://worker.example/admin/reset-member-password", {
    method: "OPTIONS",
    headers: { Origin: "https://sujitdebnatheu-lang.github.io" }
  }), TEST_ENV);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://sujitdebnatheu-lang.github.io");

  const denied = await worker.fetch(new Request("https://worker.example/admin/reset-member-password", {
    method: "OPTIONS",
    headers: { Origin: "https://attacker.example" }
  }), TEST_ENV);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
});

test("rejects requests from an untrusted origin before authentication", async () => {
  const response = await worker.fetch(new Request("https://worker.example/admin/reset-member-password", {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: JSON.stringify({ loginId: "member01" })
  }), TEST_ENV);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "origin_not_allowed" });
});

test("returns not found for unsupported methods and paths", async () => {
  const methodResponse = await worker.fetch(new Request("https://worker.example/admin/reset-member-password", {
    method: "GET",
    headers: { Origin: "https://sujitdebnatheu-lang.github.io" }
  }), TEST_ENV);
  assert.equal(methodResponse.status, 404);

  const pathResponse = await worker.fetch(new Request("https://worker.example/other", {
    method: "POST",
    headers: { Origin: "https://sujitdebnatheu-lang.github.io" }
  }), TEST_ENV);
  assert.equal(pathResponse.status, 404);
});

test("rejects a missing bearer token with 401 and does not call upstream services", async () => {
  const response = await worker.fetch(new Request("https://worker.example/admin/reset-member-password", {
    method: "POST",
    headers: {
      Origin: "https://sujitdebnatheu-lang.github.io",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ loginId: "member01" })
  }), TEST_ENV);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});

test("maps malformed Firebase bearer tokens to 401 rather than 500", async () => {
  const response = await worker.fetch(new Request("https://worker.example/admin/reset-member-password", {
    method: "POST",
    headers: {
      Origin: "https://sujitdebnatheu-lang.github.io",
      Authorization: "Bearer not-a-valid-jwt",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ loginId: "member01" })
  }), TEST_ENV);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});
