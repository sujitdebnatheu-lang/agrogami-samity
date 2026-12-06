অগ্রগামী শ্রমিক সমিতি — Secure v2 প্রস্তুতি প্যাকেজ

এই প্যাকেজে আছে:
- index.html: মূল অ্যাপের Secure v2 রূপান্তরিত প্রার্থী ফাইল
- database.rules.json: UID-ভিত্তিক Realtime Database নিরাপত্তা নিয়ম
- functions/: ২৭টি লগইন অ্যাকাউন্ট তৈরির ও পুরোনো হিসাব নিরাপদে স্থানান্তরের Cloud Functions
- preflight-check.js: স্থির নিরাপত্তা শর্ত যাচাই

গুরুত্বপূর্ণ সতর্কতা
এটি এখনো Firebase Emulator বা বাস্তব Firebase-এ end-to-end পরীক্ষা করা হয়নি। তাই এখনই GitHub-এ index.html প্রকাশ করবেন না, database.rules.json Publish করবেন না এবং Cloud Functions Deploy করবেন না। আগের live_data_v1 ডেটা মুছে বা পরিবর্তন করবেন না।

যা কোডে প্রস্তুত করা হয়েছে
1. Firebase Email/Password Authentication; admin এবং member01–member27 লগইন আইডি।
2. আগে থেকে থাকা member01-এর UID নির্দিষ্ট করে যাচাই করা হয়।
3. provisioning function পুরোনো তালিকায় ১–২৭ পর্যন্ত ২৭টি আলাদা সদস্য নম্বর না পেলে কোনো অ্যাকাউন্ট তৈরি করে না।
4. member01 অ্যাকাউন্ট না থাকলে নতুন করে member01 তৈরি করে না।
5. আগে থেকে থাকা কোনো Auth অ্যাকাউন্টের পাসওয়ার্ড বদলায় না। নতুন member02–member27 অ্যাকাউন্টের অস্থায়ী পাসওয়ার্ড Member@12345।
6. প্রথম লগইনের পর অ্যাপ থেকে নিজের পাসওয়ার্ড পরিবর্তনের সুবিধা আছে।
7. ব্যক্তিগত মাসিক চাঁদা ও অফিস ভাড়া বকেয়া privateData/{uid}-তে থাকে। সদস্য কেবল নিজের UID-র তথ্য পড়তে পারে; অ্যাডমিন সব পড়তে পারেন।
8. সব সদস্য summary ও shared finance দেখতে পারেন। অন্য সদস্যের ব্যক্তিগত বকেয়া/মাসিক তথ্য ক্লায়েন্টে পাঠানো হয় না।
9. Migration function পুরোনো live_data_v1 না মুছে আগে backup নেয়; UID ও Auth email যাচাই ছাড়া migration করে না।
10. পুরোনো HTML-এর ডিফল্ট ব্যক্তিগত হিসাব/পাসওয়ার্ড নতুন public HTML-এ রাখা হয়নি।

স্থানান্তর পদ্ধতি
- আগে Cloud Functions/Rules Emulator-এ পরীক্ষা করতে হবে।
- পুরোনো live_data_v1-এ ২৭ সদস্যের প্রকৃত হিসাব আছে কি না যাচাই করতে হবে।
- Cloud Functions deploy করতে Firebase-এর Blaze (pay-as-you-go) plan এবং linked billing account লাগে। ব্যবহার no-cost quota-র মধ্যে থাকলে খরচ নাও হতে পারে, কিন্তু quota ছাড়ালে charge হতে পারে। তাই ব্যবহারকারীর অনুমতি ছাড়া billing upgrade করা হবে না।
- Admin-only provisionMembers চালিয়ে নতুন সদস্য অ্যাকাউন্ট তৈরি করতে হবে। member01-এর পাসওয়ার্ড অপরিবর্তিত থাকবে।
- তারপর migrateLegacyData চালাতে হবে; function নিজে পুরোনো ডেটার ব্যাকআপ তৈরি করে secure_v2-তে কপি করবে।
- Migration সফল এবং যাচাই না হওয়া পর্যন্ত Rules প্রকাশ বা নতুন index.html হোস্টিং-এ চালু করা যাবে না।

লগইন
- অ্যাডমিন ID: admin (অ্যাডমিনের আগে থেকে নির্ধারিত পাসওয়ার্ড)
- সদস্য ID: member01 থেকে member27
- নতুন সদস্যদের অস্থায়ী পাসওয়ার্ড: Member@12345
- আগে থেকে থাকা member01-এর বর্তমান পাসওয়ার্ড অপরিবর্তিত থাকবে।

কোড যাচাই
Node.js 20 বা পরবর্তী সংস্করণে:
  node preflight-check.js
  node --check functions/index.js
  node -e "JSON.parse(require('fs').readFileSync('database.rules.json','utf8')); console.log('Rules JSON OK')"

এই preflight-check কেবল স্থির কোড পরীক্ষা; এটি Firebase Emulator/live Firebase test-এর বিকল্প নয়।

মূল চাঁদার হিসাব (নির্ধারিত ২০ মাস)
- এপ্রিল–অক্টোবর ২০২৫: ৭ × ২০০ = ১,৪০০ টাকা
- নভেম্বর ২০২৫–মার্চ ২০২৬: ৫ × ১,০০০ = ৫,০০০ টাকা
- এপ্রিল–নভেম্বর ২০২৬: ৮ × ৫০০ = ৪,০০০ টাকা
- সর্বমোট: ২০ মাসে সদস্যপ্রতি ১০,৪০০ টাকা। ডিসেম্বর ২০২৬ চাঁদার নির্ধারিত তালিকায় নেই।
- Migration-এর সময় পুরোনো ডেটায় ভুলবশত dec26 থাকলে সেটি secure_v2-এর চাঁদার হিসাবে নেওয়া হবে না; মূল live_data_v1 ব্যাকআপে অপরিবর্তিত থাকবে। পুরোনো expectedPerMember মান ভুল হলেও নতুন হিসাব ১০,৪০০ টাকা ধরে হবে।
