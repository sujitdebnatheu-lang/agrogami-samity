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

বর্তমান `agrogami-test-worker` service account-এর `Firebase Authentication Admin` role আছে, কিন্তু `Firebase Realtime Database Admin` role নেই। Function deploy করার আগে শুধু এই Staging service account-এ Realtime Database access role যোগ করার অনুমোদন প্রয়োজন; এখনো কোনো IAM role যোগ করা হয়নি। Worker-কে এই callable endpoint-এ সংযুক্ত করার পরিবর্তন আলাদা Draft PR-এ আছে এবং সেটিও deploy করা হয়নি।


## Staging RTDB recovery adapter (implemented, not connected)

- `rtdb-recovery-adapter.js` কেবল নির্দিষ্ট `agrogami-test` RTDB URL গ্রহণ করে।
- Recovery operation রেকর্ড `secure_v2/passwordResetOperations/{uid}/{operationId}` পথে transaction দিয়ে create-if-absent হয়।
- State পরিবর্তনে compare-and-set ব্যবহার হয়; identity, ciphertext, KMS key version, expiry এবং session version অপরিবর্তিত থাকে।
- Session version একই operation ID-তে পুনরায় চেষ্টা করলে একই মান ফেরত দেয়; revoke-time update-ও একই operation ID ও session version-এর সঙ্গে বাঁধা।
- Acknowledgement ciphertext ও key-version মুছে, completed tombstone রেখে এবং matching active slot release করে; retry-তে slot release আবার চেষ্টা হয়। পুরোনো operation ID দিয়ে নতুন password তৈরি করা যায় না।
- Firebase Auth update/revoke/claims এবং KMS encrypt/decrypt adapter-এর সঙ্গে যুক্ত করার interface আছে; কিন্তু এই adapter এখনো `index.js`-এ wire করা হয়নি।
- Fake RTDB/Auth/KMS ও combined integration tests যোগ হয়েছে। GitHub Actions Run #636 সফল; বাস্তব Firebase বা KMS-এ কোনো কল করা হয়নি।
