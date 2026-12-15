# Staging Firebase Rules — নিরাপত্তা নোট

এই কনফিগারেশনটি শুধুমাত্র Firebase project `agrogami-test`-এর জন্য প্রস্তুত।

- `firebase.staging.json` কেবল `database.rules.staging.json` নির্বাচন করে।
- Staging Admin UID: `atR4dDcwKbOwdIBmu1MbA7jRQhs2`
- Production Admin UID এই staging rules ফাইলে নেই।
- Rules-এ সদস্যের নিজস্ব private data, roster mapping, forced password change, sessionVersion এবং payment request সীমাবদ্ধতা রাখা হয়েছে।
- Worker-এর Admin ID token দিয়ে `memberUidMap` ও `userMap` পড়ার জন্য Staging Admin-কে অনুমতি দেওয়া আছে।
- `sessionMetadata` client থেকে পড়া/লেখা নিষিদ্ধ।

## গুরুত্বপূর্ণ

এই PR কোনো Firebase Rules publish বা deploy করে না। Live Staging Rules বর্তমানে অসম্পূর্ণ বলে দেখা গেছে। এই ফাইলগুলো কেবল আলাদা, পর্যালোচনাযোগ্য staging configuration প্রস্তুত করে।

প্রকাশ করার আগে:
1. PR review ও CI সম্পন্ন করতে হবে।
2. Firebase Console-এ সঠিক project `agrogami-test` নিশ্চিত করতে হবে।
3. ব্যবহারকারীর নির্দিষ্ট অনুমতি ছাড়া deploy করা যাবে না।

Production `firebase.json` এবং `database.rules.json` অপরিবর্তিত।
