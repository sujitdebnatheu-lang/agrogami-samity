# পাসওয়ার্ড রিসেট Worker — নিরাপদ পরীক্ষার পরিকল্পনা

## বর্তমান সীমা

- Worker এখনো deploy করা হয়নি।
- বাস্তব Firebase সদস্যের পাসওয়ার্ড পরিবর্তন বা বাস্তব সদস্য দিয়ে API পরীক্ষা করা হবে না।
- এই পরিকল্পনা সম্পন্ন করতে আলাদা Firebase staging/test project এবং আলাদা Cloudflare test Worker প্রয়োজন। Production project-এ পরীক্ষার জন্য ভুয়া member mapping যোগ করা যাবে না।
- Production project-এর RTDB rules, সদস্যদের UID, পাসওয়ার্ড, হিসাব বা admin account পরীক্ষার জন্য পরিবর্তন করা যাবে না।

## ধাপ ১ — আলাদা staging পরিবেশ

1. Production থেকে সম্পূর্ণ আলাদা একটি Firebase test project তৈরি করুন; billing enable করবেন না।
2. সেখানে Realtime Database-এর প্রয়োজনীয় secure_v2 কাঠামো ও সীমিত test rules তৈরি করুন।
3. শুধু test admin এবং test member account তৈরি করুন। Production UID বা password পুনর্ব্যবহার করবেন না।
4. test member-এর synthetic email, UID, memberUidMap এবং userMap—সবগুলো staging project-এর মধ্যেই তৈরি করুন।
5. Worker-এর staging configuration-এ test project ID, test admin UID, test database URL এবং test app origin ব্যবহার করুন। Production constants বা secret staging-এ কপি করবেন না।
6. আলাদা test service account-কে কেবল Firebase Authentication Admin permission দিন। তার key শুধু test Worker Secret-এ দিন।

## ধাপ ২ — staging-এ কার্যকরী পরীক্ষা

- বৈধ test admin-এর সাম্প্রতিক login token দিয়ে test member-এর password reset সফল হয়।
- response-এ অস্থায়ী password কেবল একবার আসে; Worker logs-এ password বা token থাকে না।
- পুরোনো password দিয়ে test member login করতে পারে না।
- নতুন অস্থায়ী password দিয়ে login করতে পারে।
- সদস্য অ্যাপের password-change সুবিধা দিয়ে নিজের password বদলাতে পারে।
- reset-এর পর আগের session/refresh token আর নতুন session তৈরি করতে পারে না।
- ভুল admin UID, পুরোনো auth_time, invalid token, ভুল origin, ভুল member ID, missing UID map, mismatch userMap, disabled account এবং ভুল service-account configuration—সব ক্ষেত্রে request প্রত্যাখ্যাত হয়।
- কোনো test-এ RTDB-এর আর্থিক হিসাব বা production data লেখা/পরিবর্তন হয় না।

## ধাপ ৩ — Production প্রকাশের আগে

1. staging-এর সব পরীক্ষা সফল ও নথিভুক্ত হতে হবে।
2. Cloudflare-এ endpoint-এর জন্য rate limiting/abuse protection চালু করতে হবে।
3. Production service account-এর IAM permission পুনরায় যাচাই করতে হবে; Realtime Database Admin permission দেবেন না।
4. Secret শুধু Cloudflare Worker Secret হিসেবে সেট করতে হবে।
5. Production Worker প্রকাশের পর URL অ্যাপের branch-এ বসিয়ে syntax ও CI পরীক্ষা করতে হবে।
6. Admin UI-এর reset button তখনও disabled থাকবে যতক্ষণ URL সঠিকভাবে বসানো ও যাচাই না হয়।
7. Production-এ প্রথম কার্যকরী পরীক্ষা করার আগে আলাদা অনুমোদিত test account ও লিখিত rollback পদ্ধতি থাকতে হবে। কোনো বাস্তব সদস্যকে পরীক্ষার লক্ষ্য করা যাবে না।

## থামার শর্ত

Staging project, পৃথক test account, rate limiting, এবং পূর্ণ পরীক্ষার ফল প্রস্তুত না থাকলে Production Worker deploy বা কোনো সদস্যের password reset করবেন না। Firebase Spark plan বজায় রাখুন; Cloud Functions deploy বা billing upgrade করবেন না।
