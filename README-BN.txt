অগ্রগামী শ্রমিক সমিতি — Secure v2 প্রস্তুতি

প্রকল্পের মূল ফাইল
- index.html: Firebase Authentication-ভিত্তিক ওয়েব অ্যাপ।
- database.rules.json: UID-ভিত্তিক Realtime Database নিরাপত্তা নিয়ম।
- functions/: সদস্য অ্যাকাউন্ট প্রস্তুত ও পুরোনো হিসাব স্থানান্তরের Cloud Functions।
- functions/accounting.js: বাংলাদেশ সময় অনুযায়ী সম্পন্ন মাস ও চাঁদার হিসাব।
- tests/: হিসাব, Database Rules এবং Auth/ডেটা স্থানান্তরের Emulator integration পরীক্ষা।
- preflight-check.js: নিরাপত্তা ও স্থানান্তর-পূর্ব স্থির কোড যাচাই।

গুরুত্বপূর্ণ নিরাপত্তা অবস্থা
- GitHub Actions-এ JavaScript syntax, হিসাবের সীমা, preflight এবং Firebase Realtime Database Rules Emulator পরীক্ষা চালানো হয়।
- Emulator পরীক্ষা সফল হলেও এটি বাস্তব Firebase-এর ২৭টি সদস্য, Auth UID, পুরোনো হিসাব বা লাইভ ব্যাকআপ যাচাই করে না।
- বাস্তব Firebase-এর তথ্য এখনো এই কোড-পর্যালোচনা থেকে যাচাই করা হয়নি।
- Firebase Rules, Cloud Functions বা Hosting-এ কোনো Deploy করার আগে বাস্তব ডেটা ও ব্যাকআপ আলাদাভাবে যাচাই করতে হবে।
- পুরোনো live_data_v1 কখনো মুছবেন না। Migration function সেটি অপরিবর্তিত রেখে আলাদা backup তৈরি করে।
- ব্যবহারকারীর স্পষ্ট অনুমতি ছাড়া Firebase billing plan পরিবর্তন বা কোনো live deployment করা যাবে না।

সদস্য লগইন ও পাসওয়ার্ড
1. সদস্য লগইন আইডি member01 থেকে member27।
2. আগে থেকে থাকা member01-এর UID নির্দিষ্টভাবে যাচাই করা হয়; অ্যাকাউন্টটি না থাকলে নতুন member01 তৈরি করা হয় না।
3. পুরোনো সদস্য তালিকায় ১–২৭ পর্যন্ত ২৭টি আলাদা সদস্য নম্বর না থাকলে provisionMembers বন্ধ থাকে।
4. নতুন সদস্য অ্যাকাউন্টের জন্য প্রত্যেকবার আলাদা random অস্থায়ী পাসওয়ার্ড তৈরি হয়। কোনো সবার-জন্য-একই ডিফল্ট পাসওয়ার্ড নেই।
5. আগে থেকে থাকা অ্যাকাউন্টের পাসওয়ার্ড বা disabled অবস্থা provisionMembers বদলায় না।
6. নতুন পাসওয়ার্ড provisionMembers-এর admin-only callable response-এ ফেরত আসে। Response নিরাপদে সংরক্ষণ করে সংশ্লিষ্ট সদস্যকে ব্যক্তিগতভাবে জানাতে হবে; কোনো গ্রুপে পাসওয়ার্ড পাঠাবেন না।
7. কোনো অস্থায়ী পাসওয়ার্ডের response হারালে অ্যাডমিন resetMemberPassword callable দিয়ে নির্দিষ্ট member01–member27-এর জন্য নতুন অস্থায়ী পাসওয়ার্ড তৈরি করতে পারবেন। আবার চালালে আগের অস্থায়ী পাসওয়ার্ড বাতিল হবে এবং নতুনটি কার্যকর হবে.
8. resetMemberPassword কেবল admin UID-তে চলে; UID mapping ও Firebase Auth email যাচাই করে। পাসওয়ার্ড RTDB-তে লেখা বা লগে রাখা হয় না; শুধু callable response-এ ফেরত আসে।
9. সদস্য প্রথম লগইনের পর অ্যাপের “পাসওয়ার্ড পরিবর্তন” সুবিধা ব্যবহার করতে পারবেন।
10. অ্যাডমিন UID ও member01 UID কোডে নির্দিষ্টভাবে pin করা আছে। এগুলো পরিবর্তন করার আগে পরিচয় যাচাই ও আলাদা পর্যালোচনা আবশ্যক.
7. সদস্য প্রথম লগইনের পর অ্যাপের “পাসওয়ার্ড পরিবর্তন” সুবিধা ব্যবহার করতে পারবেন।
8. অ্যাডমিন UID ও member01 UID কোডে নির্দিষ্টভাবে pin করা আছে। এগুলো পরিবর্তন করার আগে পরিচয় যাচাই ও আলাদা পর্যালোচনা আবশ্যক।

ব্যক্তিগত তথ্যের সুরক্ষা
- ব্যক্তিগত মাসিক চাঁদা ও অফিস ভাড়া বকেয়া privateData/{uid}-তে থাকে।
- সদস্য শুধু নিজের UID-র privateData পড়তে পারেন; অ্যাডমিন সব পড়তে পারেন।
- shared সদস্য তালিকা, finance ও summary পড়তে লগইন আবশ্যক; লিখতে কেবল নির্দিষ্ট অ্যাডমিন UID পারে।
- userMap, memberUidMap, provisioning ও migration নোড অ্যাডমিন-নিয়ন্ত্রিত।
- Rules দুর্বল করে কোনো পরীক্ষা বা Deploy করবেন না।

চাঁদার মাস ও হিসাব
- মাস গণনা Asia/Dhaka সময় অনুযায়ী হয়।
- চলতি মাস শেষ না হওয়া পর্যন্ত সেই মাস চাঁদার সম্পন্ন মাস হিসেবে গণনা হয় না।
- এপ্রিল–অক্টোবর ২০২৫: প্রতি মাস ২০০ টাকা।
- নভেম্বর ২০২৫–মার্চ ২০২৬: প্রতি মাস ১,০০০ টাকা।
- এপ্রিল ২০২৬ থেকে: প্রতি মাস ৫০০ টাকা।
- ২০২৬ সালের ৭ ডিসেম্বর পর্যন্ত নভেম্বর ২০২৬-সহ ২০টি সম্পন্ন মাস; সদস্যপ্রতি প্রত্যাশিত চাঁদা ১০,৪০০ টাকা।
- বাংলাদেশ সময় ১ জানুয়ারি ২০২৭ থেকে ডিসেম্বর ২০২৬-সহ ২১টি সম্পন্ন মাস; সদস্যপ্রতি প্রত্যাশিত চাঁদা ১০,৯০০ টাকা।
- পরবর্তী মাসগুলোও একই নিয়মে স্বয়ংক্রিয়ভাবে যোগ হবে।
- Migration পুরোনো metadata-র fixed expectedPerMember মান ব্যবহার করে না; সম্পন্ন মাসের তালিকা থেকে হিসাব করে।
- চলতি/ভবিষ্যৎ মাসের legacy entry secure_v2-এর সম্পন্ন চাঁদার হিসাবে নেওয়া হয় না; সেগুলো অপরিবর্তিত legacy backup-এ থাকে।

স্থানান্তরের নিরাপদ ক্রম
1. প্রথমে live_data_v1-এর ২৭ সদস্য, প্রতিটি মাসের টাকা, ভাড়া বকেয়া, গাড়ির আয়-ব্যয় ও ব্যাংক ব্যালেন্স আলাদাভাবে মিলিয়ে নিতে হবে।
2. Firebase Authentication-এ member01–member27-এর প্রকৃত UID ও email মিলিয়ে দেখতে হবে।
3. Provisioning-এর আগে অ্যাডমিনকে নিশ্চিত করতে হবে যে callable response নিরাপদে গ্রহণ ও সংরক্ষণ করতে পারবেন।
4. সব ২৭টি UID mapping সম্পূর্ণ ও সঠিক হওয়ার পরেই migrateLegacyData চালানো যাবে।
5. Migration backup তৈরি করে এবং backup-এর সঙ্গে live legacy data মিলে কি না যাচাই করে।
6. Migration-এর পর ২৭ সদস্যের profile, privateData, paid total, due total, rent due এবং vehicle হিসাব পুরোনো হিসাবের সঙ্গে হাতে মিলিয়ে দেখতে হবে।
7. এই সব যাচাই সফল না হওয়া পর্যন্ত Realtime Database Rules প্রকাশ, Cloud Functions deploy বা নতুন ওয়েব অ্যাপ চালু করা যাবে না।

পরীক্ষা চালানো
Node.js 20 বা পরবর্তী সংস্করণে:
  node --check functions/index.js
  node --test tests/accounting.test.cjs
  node preflight-check.js

Database Rules Emulator পরীক্ষা GitHub Actions workflow-তে চালানো হয়:
  .github/workflows/firebase-rules-tests.yml

Preflight হলো স্থির কোড পরীক্ষা; এটি Firebase Emulator-এর বিকল্প নয়। Emulator পরীক্ষাও বাস্তব Firebase data migration-এর বিকল্প নয়।
