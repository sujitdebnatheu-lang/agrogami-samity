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

## Deploy অবস্থা

এই ফাইলগুলো কেবল Draft PR-এর source। কোনো Function deploy করা হয়নি, Firebase rules publish করা হয়নি এবং কোনো সদস্যের পাসওয়ার্ড পরিবর্তন করা হয়নি।

Deploy করার আগে Firebase Functions runtime service identity-র Authentication Admin ও Realtime Database access যাচাই করতে হবে। প্রয়োজন হলে সর্বনিম্ন অনুমতি নির্ধারণ করে আলাদা অনুমোদন নিতে হবে। Worker-কে এই callable endpoint-এ সংযুক্ত করার পরিবর্তনও আলাদা করে পরীক্ষা করতে হবে।
