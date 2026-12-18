# Staging Password Reset Recovery Design (Review Required)

Status: recovery adapters and orchestration are implemented and wired into the Staging callable source; not deployed. Worker operation-ID/retry/acknowledgement integration remains pending.

## Problem

The current callable Function changes the Firebase Auth password before completing refresh-token revocation and custom-claim updates. If a later step fails, the caller receives an error and the newly generated password is lost. The member can be locked out while the old sessions remain blocked.

## Proposed recovery contract

Use a client-generated, cryptographically random operation ID (at least 128 bits, hex/base64url) and require the caller to reuse that same ID when retrying the same reset. A new reset must use a new ID.

For each member, keep one active operation under an admin-only path such as:

`agrogami_shromik_samity/secure_v2/passwordResetOperations/{uid}/{operationId}`

Persist only:
- operation ID, target UID/login ID, creation/expiry timestamps;
- state: `prepared`, `session_rotated`, `password_updated`, `sessions_revoked`, `completed`, or `needs_review`;
- KMS ciphertext and key version/resource identifier;
- the sessionVersion chosen for this operation;
- non-secret error stage/code for diagnosis.

Never persist plaintext temporary passwords, ID tokens, passwords in logs, or passwords in GitHub Actions artifacts.

## Password protection

The temporary password is short enough for direct Cloud KMS symmetric encryption (well below the documented 64 KiB plaintext limit for software-protected keys). Encrypt it before writing the operation record; store only ciphertext and the exact CryptoKey resource name/version. Decrypt only inside the staging callable after re-checking the exact staging admin UID and fresh authentication. The runtime service account receives `roles/cloudkms.cryptoKeyEncrypterDecrypter` on this one CryptoKey only (not project-wide); if the implementation can cleanly separate calls, prefer separate encrypt-only and decrypt-only roles. Do not put key material in source code, Firebase, GitHub, or environment variables.

Use Cloud KMS Additional Authenticated Data (AAD) containing a canonical encoding of project ID, UID, login ID, operation ID, purpose, and schema version. Supply exactly the same AAD for decryption. Validate all metadata again before decrypting. Pin the key resource to `agrogami-test` and reject any key name outside that project. Verify CRC32C integrity fields when using the Cloud KMS client library.

## Retry and acknowledgement behavior

1. First request validates admin, member mapping, and operation ID; it creates and stores the encrypted credential record before changing Auth.
2. It rotates sessionVersion first (fail closed), then applies the exact same generated password to Auth. A retry for the same operation decrypts and re-applies that same password; it must never generate a different password for an existing operation.
3. It retries refresh-token revocation and custom claims idempotently, advancing the state only after each confirmed step.
4. When all steps are complete, it returns the same temporary password and operation ID for that operation.
5. The admin UI must show the password with an explicit copy/save acknowledgement. A separate admin-only acknowledgement call deletes only the ciphertext and key-version fields while retaining a minimal completed-operation tombstone. Do not delete the whole operation record or delete it merely because the callable response was sent: network delivery can fail, and a full deletion could let a replayed operation ID generate a second password.
6. An expiry cleanup process removes stale encrypted records after a conservative recovery window. Expiry must not silently unlock old sessions or revert a password. Expired incomplete operations become `needs_review` and require a fresh controlled reset.

## Concurrency and integrity

- Transactionally enforce one active operation per member; retain the existing per-UID lock as an additional guard.
- Reject reuse of an operation ID for a different UID/login ID.
- Reject a different operation ID while a non-expired operation is incomplete or awaiting acknowledgement.
- Never roll back sessionVersion after an ambiguous Auth outcome.
- Do not expose operation records to members or ordinary clients; only the pinned staging admin callable can read/decrypt/acknowledge them.
- Add App Check before any real deployment if the client supports it; admin UID and fresh auth remain mandatory.
- Rate-limit attempts and audit metadata only (never secrets).

## Required Worker and admin-page contract changes

The current staging Worker sends only `{ loginId }`, and its staging admin page does not provide an operation ID, retry/resume action, copy control, or acknowledgement. The recovery design is not complete until the Worker and page are updated together:
- Worker creates a cryptographically random operation ID once per user-initiated reset and reuses it on network timeout/retry; it must not silently create a new ID when retrying.
- Callable request and response both bind the operation ID to the exact member UID/login ID.
- Admin page clearly distinguishes a new reset from retrying an existing operation, shows the same recovered password after retry, and provides a copy/save acknowledgement.
- Acknowledgement invokes a separate authenticated endpoint/callable and clears the page's password display only after success.
- Worker response headers remain `no-store`; no password or ciphertext may enter logs, analytics, error text, Durable Object state, or browser storage.
- If the user closes the page before acknowledgement, the admin must be able to resume the same operation ID after a fresh login during the recovery window. The operation ID itself is not a credential, but must not be exposed in logs or URLs.

## Required automated failure-injection tests

Test each boundary with a fake Auth, database, and KMS adapter:
- KMS encrypt fails before any Auth change: no password change and no plaintext persistence.
- operation record write fails: no Auth change.
- process stops after record creation: retry reuses the same decrypted password.
- sessionVersion write fails: no Auth password change.
- Auth password update succeeds but response is simulated as lost: retry safely applies the same password and continues.
- refresh-token revocation fails once: retry completes without generating a new password.
- getUser/tokensValidAfterTime read fails once: retry completes and does not unlock old sessions.
- revokeTime write fails once: retry completes safely.
- custom-claims write fails once: retry completes and still returns the same password.
- callable response is lost after completion: retry returns the same password.
- acknowledgement deletes ciphertext only for the same authenticated admin and matching completed operation.
- wrong admin, stale auth, wrong project, wrong UID/login mapping, malformed operation ID, expired operation, and cross-member operation-ID reuse are rejected.
- concurrent distinct operation IDs for one member cannot both proceed.
- logs and thrown errors never include plaintext password or ciphertext.
- expiry cleanup never changes Auth password or restores old sessions.

## Deployment gates

- Keep all changes confined to the isolated `agrogami-test` project and staging branches.
- Verify the exact KMS API/library and IAM permission names against current Google Cloud documentation before implementation.
- Run unit tests, failure-injection tests, emulator rules tests, and Worker contract tests.
- Do not deploy, grant IAM roles, publish Firebase rules, or change any member password without separate explicit approval.
- Production repositories, Firebase project, accounting data, and existing member credentials remain untouched.


## Implemented isolated KMS adapter (not wired or deployed)

The branch now includes `kms-password-adapter.js` and fake-client tests. The adapter:
- accepts only a CryptoKey resource under `projects/agrogami-test`;
- binds encryption and decryption to the versioned operation AAD;
- supplies CRC32C checksums for plaintext/ciphertext and AAD, then verifies the KMS response integrity flags and returned checksums;
- persists ciphertext as base64 plus the exact CryptoKeyVersion resource name;
- rejects cross-project keys, malformed ciphertext, identity mismatch, and integrity-check failures.

The isolated Functions package uses `@google-cloud/kms` 5.x with Node 20 and `fast-crc32c`. The 6.x KMS client line requires Node 22, so it is not selected for this Node 20 Functions runtime. The official KMS Node sample documents the client, CRC32C and AAD request fields.

Before wiring this adapter into the callable Function, the staging CryptoKey must exist and the staging runtime service account must receive only the required role on that single key. The documented least-privilege role is `roles/cloudkms.cryptoKeyEncrypterDecrypter`, grantable directly on a CryptoKey. No IAM permission has been granted by this work.

This adapter has only been tested with a fake KMS client in CI. It has not called Google Cloud KMS, and it does not prove that the staging project, key, API enablement, billing, or IAM permissions are configured.


## Replay-safe acknowledgement

The recovery contract now treats acknowledgement as a terminal tombstone:
- the completed record keeps project/UID/login ID/operation ID, timestamps, session version and `acknowledgedAt`;
- the ciphertext and key-version fields are removed after the admin confirms they have copied/saved the password;
- a repeated acknowledgement is idempotent;
- the same acknowledged operation ID is rejected for another password reset, preventing a deleted record from being mistaken for a new operation.

The RTDB adapter writes the tombstone in one transaction and then releases the per-member active slot in a separate transaction. If slot release fails, a repeated acknowledgement retries it. It must not remove the entire operation node.


## Implemented per-member active-operation slot (not deployed)

The concrete RTDB adapter now claims `secure_v2/passwordResetActiveOperations/{uid}` transactionally before creating the encrypted operation record. The slot binds the staging project, member UID, login ID and operation ID. A different operation ID for that member is rejected while the slot exists, including while a completed password is awaiting acknowledgement. The slot is released only after the completed record is converted to its replay-preventing tombstone. If the tombstone write succeeds but slot release fails, repeating the acknowledgement safely retries the release. A stale operation ID cannot rotate session metadata while another operation owns the slot.

This is deliberately fail-closed: an expired or `needs_review` operation keeps the active slot until an administrator resolves it through a separately reviewed recovery procedure. The active slot and operation record are two sequential RTDB transactions, not one cross-path atomic transaction; if the second write fails, the slot remains claimed so a retry with the same operation ID can resume, while a different operation ID cannot start.

The latest CI runs (`#655` and `#656`, commit `11fa2aa93967b4abea43e0769224bb3edaf5f2ba`) passed the staging callable syntax/guard tests, callable module-load test with a negative wrong-project check, RTDB adapter tests, recovery contract/orchestrator tests, KMS fake-client tests, combined fake RTDB/KMS/Firebase integration test, Staging Rules emulator, database Rules emulator, and full Auth/Migration emulator tests. This is emulator/fake-client verification only; no live Firebase or Cloud KMS call has been made.


## Callable source wiring (not deployed)

`functions-staging/index.js` now calls the recovery orchestrator rather than the earlier one-shot password update. Both reset and acknowledgement callables require the exact Staging Admin UID and fresh authentication, validate the member mapping, and acquire the per-UID lease lock. Reset additionally requires a canonical 32-byte base64url operation ID and returns the credential only after the operation reaches `completed`. The acknowledgement callable is separate and removes only encrypted fields after confirmation. The KMS CryptoKey resource name is read from `STAGING_PASSWORD_RESET_KMS_KEY`; no key material is stored in source or RTDB.

The Worker PR #3 now sends and validates the canonical operation ID, retains only that opaque ID in tab-scoped session storage for retry/resume, and provides a separate copy/save acknowledgement flow. Worker protocol and UI contract tests have been added. The Worker and callable remain Draft; a deployed Staging end-to-end test is still required before either is deployed or used.
