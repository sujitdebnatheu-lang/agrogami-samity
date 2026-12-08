অগ্রগামী শ্রমিক সমিতি — Secure v2 প্রস্তুতি

প্রকল্পের মূল ফাইল
- index.html: Firebase Authentication-ভিত্তিক ওয়েব অ্যাপ।
- database.rules.json: UID-ভিত্তিক Realtime Database নিরাপত্তা নিয়ম।
- setup-free.html: Spark plan-এ Cloud Functions ছাড়াই ব্রাউজার থেকে নিরাপদ সেটআপ ও স্থানান্তর।
- functions/: কেবল Emulator integration test ও রেফারেন্সের জন্য; বাস্তবে deploy করা হবে না।
- firebase.json: শুধু Realtime Database rules; production config-এ Cloud Functions নেই।
- firebase.test.json: CI/Emulator-এর জন্য আলাদা Functions test config।
- functions/accounting.js: বাংলাদেশ সময় অনুযায়ী সম্পন্ন মাস ও চাঁদার হিসাব।
- tests/: হিসাব, Database Rules এবং Auth/ডেটা স্থানান্তরের Emulator integration পরীক্ষা।
- preflight-check.js: নিরাপত্তা ও স্থানান্তর-পূর্ব স্থির কোড যাচাই।

গুরুত্বপূর্ণ নিরাপত্তা অবস্থা
- GitHub Actions-এ JavaScript syntax, হিসাবের সীমা, preflight এবং Firebase Realtime Database Rules Emulator পরীক্ষা চালানো হয়।
- Emulator পরীক্ষা সফল হলেও এটি বাস্তব Firebase-এর ২৭টি সদস্য, Auth UID, পুরোনো হিসাব বা লাইভ ব্যাকআপ যাচাই করে না।
- বাস্তব Firebase-এর তথ্য এখনো এই কোড-পর্যালোচনা থেকে যাচাই করা হয়নি।
- ব্যবহারকারীর বিনামূল্যের পরিকল্পনা বজায় রাখতে Cloud Functions deploy করা হবে না; Spark browser setup ব্যবহার হবে।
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
7. কোনো অস্থায়ী পাসওয়ার্ডের response হারালে অ্যাডমিন resetMemberPassword callable দিয়ে নির্দিষ্ট member01–member27-এর জন্য নতুন অস্থায়ী পাসওয়ার্ড তৈরি করতে পারবেন। আবার চালালে আগের অস্থায়ী পাসওয়ার্ড বাতিল হবে এবং নতুনটি কার্যকর হবে।
8. resetMemberPassword কেবল admin UID-তে চলে; UID mapping ও Firebase Auth email যাচাই করে। পাসওয়ার্ড RTDB-তে লেখা বা লগে রাখা হয় না; শুধু callable response-এ ফেরত আসে।
9. সদস্য প্রথম লগইনের পর অ্যাপের “পাসওয়ার্ড পরিবর্তন” সুবিধা ব্যবহার করতে পারবেন।
10. অ্যাডমিন UID ও member01 UID কোডে নির্দিষ্টভাবে pin করা আছে। এগুলো পরিবর্তন করার আগে পরিচয় যাচাই ও আলাদা পর্যালোচনা আবশ্যক।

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
- ২০২৬ সালের ৮ ডিসেম্বর পর্যন্ত নভেম্বর ২০২৬-সহ ২০টি সম্পন্ন মাস; সদস্যপ্রতি প্রত্যাশিত চাঁদা ১০,৪০০ টাকা।
- বাংলাদেশ সময় ১ জানুয়ারি ২০২৭ থেকে ডিসেম্বর ২০২৬-সহ ২১টি সম্পন্ন মাস; সদস্যপ্রতি প্রত্যাশিত চাঁদা ১০,৯০০ টাকা।
- পরবর্তী মাসগুলোও একই নিয়মে স্বয়ংক্রিয়ভাবে যোগ হবে।
- Migration পুরোনো metadata-র fixed expectedPerMember মান ব্যবহার করে না; সম্পন্ন মাসের তালিকা থেকে হিসাব করে।
- চলতি/ভবিষ্যৎ মাসের legacy entry secure_v2-এর সম্পন্ন চাঁদার হিসাবে নেওয়া হয় না; সেগুলো অপরিবর্তিত legacy backup-এ থাকে।

স্থানান্তরের নিরাপদ ক্রম
1. প্রথমে Firebase Console > Realtime Database > Rules-এ repository-র database.rules.json-এর সম্পূর্ণ নিয়ম বসিয়ে Publish করতে হবে। এতে পুরোনো live_data_v1 ও migration_backups কেবল অ্যাডমিন UID পড়তে/লিখতে পারবেন।
2. GitHub Pages-এর setup-free.html খুলে অ্যাডমিন হিসেবে প্রবেশ করুন।
3. পরিষ্কার করা JSON ব্যাকআপ নির্বাচন করে ধাপ ১ চালান। পাসওয়ার্ড ক্ষেত্র বাদ যাবে; আগে থেকে ভিন্ন backup থাকলে ওভাররাইট হবে না।
4. ধাপ ২ চালালে member01-এর পরিচিত UID যুক্ত হবে এবং member02–member27-এর জন্য আলাদা random অস্থায়ী পাসওয়ার্ডে নতুন Auth account তৈরি হবে। আগে থেকে থাকা UID mapping অপরিবর্তিত থাকবে।
5. CSV পাসওয়ার্ড তালিকা ডাউনলোড করে নিরাপদে রাখুন। কোনো সদস্যের পাসওয়ার্ড হারাবেন না।
6. সব ২৭টি UID mapping সম্পূর্ণ হওয়ার পরেই ধাপ ৩ চালান। এটি প্রথমে পূর্ণ backup তৈরি করে; তারপর এক atomic Realtime Database update-এ secure_v2 লিখে। পুরোনো live_data_v1 মুছে না।
7. Migration-এর পর ২৭ সদস্যের profile, privateData, paid total, due total, rent due এবং vehicle হিসাব পুরোনো backup-এর সঙ্গে হাতে মিলিয়ে দেখতে হবে।
8. Cloud Functions deploy করবেন না এবং Firebase billing plan পরিবর্তন করবেন না। GitHub Pages-এ setup-free.html প্রকাশ ও Realtime Database rules প্রকাশ আলাদা কাজ।

পরীক্ষা চালানো
Node.js 20 বা পরবর্তী সংস্করণে:
  node --check functions/index.js
  node --test tests/accounting.test.cjs tests/office-ledger.test.cjs
  node preflight-check.js

Database Rules Emulator পরীক্ষা GitHub Actions workflow-তে চালানো হয়:
  .github/workflows/firebase-rules-tests.yml

Preflight হলো স্থির কোড পরীক্ষা; এটি Firebase Emulator-এর বিকল্প নয়। Emulator পরীক্ষাও বাস্তব Firebase data migration-এর বিকল্প নয়।


অফিস ভাড়া ও বিদ্যুৎ বিলের পৃথক হিসাব
- মাস শেষে প্রকৃত অফিস ভাড়া, বিদ্যুৎ বিল এবং প্রয়োজনে অন্যান্য অফিস খরচ লিখতে হবে।
- ঐ মাসে যাদের ওপর খরচ ভাগ প্রযোজ্য, তাদের সংখ্যা দিয়ে প্রকৃত মোট বিল ভাগ হবে। ভাগের পয়সার অবশিষ্টও সংরক্ষিত থাকবে।
- অফিস খরচের বরাদ্দ মাসভিত্তিক এবং চাঁদা থেকে আলাদা থাকবে। সদস্যের অফিস খরচ বকেয়া = প্রারম্ভিক বকেয়া + মাসভিত্তিক বরাদ্দ - বাস্তবে আদায়।
- সদস্যের অফিস খরচ বকেয়া পাওনা; এটি নিজে নগদ খরচ নয়। বিল পরিশোধ হলে প্রকৃত ব্যয় একবার, সদস্যের কাছ থেকে আদায় হলে প্রকৃত জমা একবার লিখতে হবে।
- ব্যাংক ব্যালেন্স এবং কোষাধ্যক্ষের হাতে থাকা নগদ আলাদা। ক্যাশের অঙ্ক না থাকলে অ্যাপ অনুমান করে মোট নগদ দেখাবে না; পরে খাতা দেখে প্রকৃত অঙ্ক বসানো যাবে।
- office-ledger.js ও তার পরীক্ষা হলো হিসাবের ভিত্তি; মাসিক বিল/আদায় প্রবেশের পূর্ণ UI এবং migration validation সম্পন্ন না হওয়া পর্যন্ত এটি Firebase-এ ব্যবহার বা Deploy করা যাবে না।
