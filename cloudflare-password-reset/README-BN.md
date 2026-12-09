# অগ্রগামী সমিতি — Cloudflare পাসওয়ার্ড রিসেট সার্ভার

এই Worker কেবল অনুমোদিত অ্যাডমিনের সাম্প্রতিক Firebase ID token যাচাই করে। তারপর Firebase Realtime Database-এর বিদ্যমান `secure_v2/memberUidMap` এবং `secure_v2/userMap`-এর তথ্য মিলিয়ে নির্দিষ্ট সদস্যের Firebase Authentication পাসওয়ার্ড পরিবর্তন করে।

## নিরাপত্তা নীতি

- কেবল নির্দিষ্ট GitHub Pages origin থেকে POST অনুরোধ গ্রহণ করে।
- Firebase ID token-এর স্বাক্ষর, issuer, audience, অ্যাডমিন UID এবং গত ১৫ মিনিটের মধ্যে করা লগইন যাচাই করে।
- UID map ও user map-এ সদস্য নম্বর এবং login ID না মিললে কাজ বন্ধ করে।
- Firebase Auth-এ UID, synthetic email এবং disabled অবস্থা মিলিয়ে দেখে।
- RTDB পড়ার সময় অ্যাডমিনের Firebase ID token `auth=` query parameter-এ ব্যবহার করে; service-account token দিয়ে RTDB rules bypass করে না।
- Service account কেবল Firebase Authentication Admin API-এর জন্য ব্যবহৃত হয়।
- ২৪ random byte থেকে অস্থায়ী পাসওয়ার্ড তৈরি হয়; সেটি শুধু সফল authenticated response-এ একবার ফেরত আসে। কোনো লগে লেখা হয় না।
- আগের reset থেকে থাকা `mustChangePassword` ও `passwordResetAt` claim সরানো হয়, অন্য custom claims অক্ষত রেখে। কারণ Cloud Functions/Spark callable flow এখানে ব্যবহার করা হয় না।
- পুরোনো refresh-token session বাতিল করতে `validSince` আপডেট করা হয়। আগে ইস্যু হওয়া ID token স্বাভাবিক মেয়াদ (সাধারণত সর্বোচ্চ ১ ঘণ্টা) শেষ না হওয়া পর্যন্ত কিছু ক্ষেত্রে চলতে পারে।
- Worker কোনো সদস্য অ্যাকাউন্ট তৈরি/মুছে না, UID বদলায় না, এবং RTDB হিসাব লেখে না।
- Firebase অ্যাডমিন যাচাইয়ের পর Cloudflare Rate Limiting binding দিয়ে প্রতি Cloudflare লোকেশনে প্রতি মিনিটে সর্বোচ্চ ৩টি রিসেট অনুরোধ অনুমোদন করা হয়। এটি approximate limit; একে strict global limit মনে করা যাবে না। Binding না থাকলে Worker fail-closed করে।
- অ্যাপের অ্যাডমিন UI-তে রিসেট বাটন ও API সংযোগের কোড প্রস্তুত আছে; কিন্তু Worker URL এখনো খালি, তাই বাটনটি disabled। Worker প্রকাশ ও পরীক্ষা না হওয়া পর্যন্ত এটি ব্যবহার করা যাবে না।

## গুরুত্বপূর্ণ ব্যবহারবিধি

অস্থায়ী পাসওয়ার্ড সদস্যকে নিরাপদে দিতে হবে। সদস্য লগইন করার পর অ্যাপের **পাসওয়ার্ড পরিবর্তন** সুবিধা ব্যবহার করে নিজের ব্যক্তিগত পাসওয়ার্ড সেট করবেন। এই Worker নিজে থেকে প্রথম লগইনে পরিবর্তন বাধ্যতামূলক করে না।

## Cloudflare-এ সেটআপের আগে

1. Cloudflare account-এ Worker তৈরি ও deploy করার অনুমোদিত access থাকতে হবে।
2. Google Cloud-এ আলাদা service account তৈরি করতে হবে।
3. Service account-কে শুধু **Firebase Authentication Admin** (`roles/firebaseauth.admin`) দিতে হবে। Realtime Database Admin role প্রয়োজন নেই।
4. Service-account JSON key কখনো GitHub, এই চ্যাট, বা ওয়েব অ্যাপের HTML/JavaScript-এ দেবেন না।
5. Cloudflare Worker Secret হিসেবে `FIREBASE_SERVICE_ACCOUNT_JSON` নাম দিয়ে সম্পূর্ণ JSON সরাসরি সেট করতে হবে।
6. Google Cloud IAM permission, project ID, এবং test account দিয়ে সব পরীক্ষা শেষ না হওয়া পর্যন্ত বাস্তব সদস্যের পাসওয়ার্ড বদলাবেন না।
7. প্রকাশের আগে Worker endpoint-এর জন্য Cloudflare-এ উপযুক্ত rate-limiting/abuse protection চালু করুন; শুধু CORS-কে নিরাপত্তা-নিয়ন্ত্রণ মনে করবেন না।

## Deploy

এই ফোল্ডারে Node.js/npm দিয়ে:

```sh
npm install
npx wrangler login
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON
npx wrangler deploy
```

Secret-এর value terminal output বা chat-এ কপি করবেন না। Cloudflare Dashboard থেকেও Workers & Pages → Worker → Settings → Variables and Secrets → Add → Secret দিয়ে সরাসরি সেট করা যায়।

## API

`POST /admin/reset-member-password`

Headers:
- `Authorization: Bearer <Firebase ID token>`
- `Content-Type: application/json`
- Origin অবশ্যই `https://sujitdebnatheu-lang.github.io`

Body:

```json
{
  "loginId": "member02"
}
```

সফল response-এ অস্থায়ী পাসওয়ার্ড একবার ফেরত আসে। API endpoint ও frontend integration-এর URL Cloudflare deploy হওয়ার পরেই নির্ধারণ করা যাবে। Production ব্যবহারের আগে test account-এ যাচাই আবশ্যক।
