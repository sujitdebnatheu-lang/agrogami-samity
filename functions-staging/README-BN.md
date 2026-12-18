# Staging Password Reset Function

এই আলাদা Firebase Function কেবল `agrogami-test` প্রকল্পের জন্য।

## নিরাপত্তা সীমা

- Production Admin UID, Production Database URL বা Production data path ব্যবহার করে না।
- Staging Admin UID এবং পরিচিত Staging member01 UID নির্দিষ্টভাবে যাচাই করে।
- `member01`–`member27` ছাড়া অন্য login ID গ্রহণ করে না।
- সদস্যের Auth email অবশ্যই `@agrogami-test.firebaseapp.com` ডোমেইনের হতে হবে।
- পাসওয়ার্ড Realtime Database-এ বা log-এ লেখা হয় না; অস্থায়ী পাসওয়ার্ড শুধু অনুমোদিত callable response-এ ফেরত যায়।
- reset lock, sessionVersion rotation, refresh-token revocation এবং `mustChangePassword` claim ব্যবহার করে।
- Function source নিজেই `GCLOUD_PROJECT` `agrogami-test` না হলে initialize হতে অস্বীকার করে।
- Runtime service account হিসেবে নির্দিষ্ট `agrogami-test-worker@agrogami-test.iam.gserviceaccount.com` ব্যবহার করে; Compute default service account অনুপস্থিত বলে default identity-র ওপর নির্ভর করে না।

## Deploy অবস্থা

এই ফাইলগুলো কেবল Draft PR-এর source। কোনো Function deploy করা হয়নি, Firebase rules publish করা হয়নি এবং কোনো সদস্যের পাসওয়ার্ড পরিবর্তন করা হয়নি।

বর্তমান `agrogami-test-worker` service account-এর `Firebase Authentication Admin` role আছে, কিন্তু `Firebase Realtime Database Admin` role নেই। Function deploy করার আগে শুধু এই Staging service account-এ Realtime Database access role যোগ করার অনুমোদন প্রয়োজন; এখনো কোনো IAM role যোগ করা হয়নি। Worker PR #3-এ canonical `operationId`, একই ID দিয়ে retry/resume, আলাদা acknowledgement route এবং copy/save confirmation UI যুক্ত হয়েছে। সর্বশেষ Worker push ও pull-request CI উভয়ই সফল; এতে protocol tests, browser-script syntax এবং Wrangler dry-run আছে। deployed callable-এর সঙ্গে live end-to-end পরীক্ষা এখনো বাকি। PR-টি Draft এবং deploy করা হয়নি।


## Staging RTDB/KMS recovery (wired into callable source, not deployed)

- `rtdb-recovery-adapter.js` কেবল নির্দিষ্ট `agrogami-test` RTDB URL গ্রহণ করে।
- Recovery operation রেকর্ড `secure_v2/passwordResetOperations/{uid}/{operationId}` পথে transaction দিয়ে create-if-absent হয়।
- State পরিবর্তনে compare-and-set ব্যবহার হয়; identity, ciphertext, KMS key version, expiry এবং session version অপরিবর্তিত থাকে।
- Session version একই operation ID-তে পুনরায় চেষ্টা করলে একই মান ফেরত দেয়; revoke-time update-ও একই operation ID ও session version-এর সঙ্গে বাঁধা।
- Acknowledgement ciphertext ও key-version মুছে, completed tombstone রেখে এবং matching active slot release করে; retry-তে slot release আবার চেষ্টা হয়। পুরোনো operation ID দিয়ে নতুন password তৈরি করা যায় না।
- `index.js`-এর `resetStagingMemberPassword` ও `acknowledgeStagingMemberPasswordReset` callable এখন recovery orchestrator, RTDB adapter এবং KMS adapter ব্যবহার করে। Reset request-এ canonical 32-byte base64url `operationId` বাধ্যতামূলক; retry-তে একই ID দিতে হবে।
- Runtime configuration-এ `STAGING_PASSWORD_RESET_KMS_KEY` নামে শুধু Staging CryptoKey resource path দিতে হবে (এটি key material নয়)। Key/API/IAM প্রস্তুত না থাকলে callable fail-closed থাকে।
- Fake RTDB/Auth/KMS ও combined integration tests যোগ হয়েছে। GitHub Actions Runs #655 ও #656 সফল; callable module load ও wrong-project rejection test-ও সফল; বাস্তব Firebase বা KMS-এ কোনো কল করা হয়নি।


## বর্তমান নিরাপত্তা-পর্যালোচনা (২০২৬-১২-১৯)

- Firebase Function PR #33-এর সর্বশেষ commit `801d5e11aeeba2bb053387ff70cb3d06f13ee17d`-এ GitHub Actions run `50355922100` সফল হয়েছে। এতে Staging Rules Emulator, recovery orchestration, fake KMS/RTDB/Auth integration এবং Auth/Migration emulator tests অন্তর্ভুক্ত।
- Worker PR #3-এর সর্বশেষ commit `f4def1f08ba1fd035df56d1b294df95e2656485b`-এর push ও pull-request checks সফল হয়েছে। Wrangler dry-run deploy করে না।
- উভয় PR এখনো Draft; কোনো live end-to-end reset test বা deployment হয়নি।
- **App Check এখনো বন্ধ:** উভয় callable-এ `enforceAppCheck: false`। Worker-এর server-side ID-token verification, admin UID pin এবং fresh-auth check আছে; তবু App Check-কে deployment gate হিসেবে আলাদা করে সমাধান/অনুমোদন করতে হবে। Worker-mediated client থেকে App Check token নিরাপদে forward করা যাবে কি না তা যাচাই ছাড়া `enforceAppCheck: true` করে দেওয়া যাবে না।
- Staging rules-এ recovery operation/lock paths-এর জন্য কোনো client read/write grant নেই; এগুলো Admin SDK service account দিয়ে পরিচালিত হবে। সে কারণে নির্দিষ্ট runtime service account-এর RTDB IAM permission বাস্তবে পরীক্ষা করা আবশ্যক।
- Worker-এর acknowledgement route-এ Worker rate-limit binding reset route-এর মতো প্রয়োগ করা হয়নি; callable-এর fresh-auth, admin UID, operation ID, RTDB lock ও idempotent tombstone checks আছে। Live deploy-এর আগে acknowledgement abuse/rate-limit আচরণ আলাদা করে পর্যালোচনা করতে হবে।

## Staging প্রস্তুতির ক্রম (কোনো secret এখানে পাঠাবেন না)

1. Google Cloud Console-এ project selector থেকে নিশ্চিত করুন প্রকল্পটি `agrogami-test`; Production project নয়।
2. Cloud KMS API enabled আছে কি না দেখুন; billing/API setup অসম্পূর্ণ থাকলে আগে তা সম্পন্ন করতে হবে।
3. একটি symmetric encrypt/decrypt CryptoKey তৈরি করুন। Key-এর নাম/পুরো resource path লিখে রাখুন; key material বা কোনো credential কপি করবেন না।
4. শুধুমাত্র `agrogami-test-worker@agrogami-test.iam.gserviceaccount.com`-কে ওই নির্দিষ্ট CryptoKey-তে `roles/cloudkms.cryptoKeyEncrypterDecrypter` দেওয়ার প্রস্তাব যাচাই করুন; project-wide grant দেবেন না।
5. একই service account-কে Staging RTDB access দেওয়ার প্রয়োজনীয় role নির্ধারণ করে scope যাচাই করুন। Production service account বা project-এ কোনো role দেবেন না।
6. KMS key resource path-টি non-secret Function configuration `STAGING_PASSWORD_RESET_KMS_KEY` হিসেবে বসাতে হবে। এটি এখনো configure করা হয়নি।
7. App Check flow এবং acknowledgement rate limiting সমাধান/পর্যালোচনা না হওয়া পর্যন্ত deploy নয়।
8. সব IAM/configuration পরিবর্তন আলাদা করে অনুমোদিত ও যাচাই হওয়ার পরই Staging deploy এবং পরীক্ষামূলক member01 end-to-end test বিবেচনা করা যাবে। Production-এ কোনো পদক্ষেপ নয়।
