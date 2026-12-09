# অগ্রগামী সমিতি — Cloudflare পাসওয়ার্ড রিসেট সার্ভার

এই Worker কেবল অ্যাডমিনের Firebase ID token যাচাই করে এবং \`secure_v2/memberUidMap\`-এ আগে থেকে থাকা UID ব্যবহার করে নির্দিষ্ট সদস্যের পাসওয়ার্ড বদলায়। এটি কোনো সদস্য অ্যাকাউন্ট তৈরি, মুছে ফেলা, UID বদলানো বা RTDB হিসাব সম্পাদনা করে না।

## গুরুত্বপূর্ণ নিরাপত্তা

- Worker কেবল নির্দিষ্ট GitHub Pages origin থেকে অনুরোধ গ্রহণ করে।
- Firebase ID token-এর স্বাক্ষর, issuer, audience, অ্যাডমিন UID এবং সাম্প্রতিক লগইন যাচাই করা হয়।
- পাসওয়ার্ড ১০–১২৮ অক্ষরের হতে হবে।
- UID ম্যাপ ও Auth account email মিলিয়ে না পেলে কাজ বন্ধ হয়।
- পাসওয়ার্ড, Firebase service-account key বা access token কোনো লগে বা ডেটাবেসে লেখা হয় না।
- পাসওয়ার্ড বদলানোর সময় নির্বাচিত সদস্যের আগের refresh-token session বাতিল করা হয়।
- Worker কোনো পাসওয়ার্ড response-এ ফেরত দেয় না।
- এই Worker এখনো deploy করা হয়নি এবং অ্যাপের UI-তে যুক্ত করা হয়নি।

## Cloudflare-এ সেটআপের আগে

1. Cloudflare account-এ Workers ব্যবহার করার অনুমতি ও account access থাকতে হবে।
2. Firebase/Google Cloud-এ একটি আলাদা service account তৈরি করতে হবে।
3. সেই service account-কে শুধু প্রয়োজনীয় permission দিন:
   - Firebase Authentication Admin (অ্যাকাউন্ট যাচাই ও পাসওয়ার্ড পরিবর্তনের জন্য)
   - Firebase Realtime Database Admin (UID map পড়ার জন্য; এই ভূমিকার অনুমতি তুলনামূলক বিস্তৃত হতে পারে)
4. Service-account JSON key কখনো GitHub, এই চ্যাট, বা ওয়েব অ্যাপের HTML/JavaScript-এ দেবেন না। Cloudflare Worker-এর Secret হিসেবে সরাসরি সেট করতে হবে।
5. Secret name হবে \`FIREBASE_SERVICE_ACCOUNT_JSON\`; value হবে সম্পূর্ণ service-account JSON।
6. Secret সেট করার আগে Google Cloud IAM permission এবং Firebase project ID যাচাই করতে হবে।

## Deploy

এই ফোল্ডারে Node.js/npm দিয়ে:

\`\`\`sh
npm install
npx wrangler login
npx wrangler deploy
\`\`\`

Secret তৈরি করতে:

\`\`\`sh
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON
\`\`\`

Secret-এর value terminal output বা chat-এ কপি করবেন না। Cloudflare Dashboard থেকেও Workers & Pages → Worker → Settings → Variables and Secrets → Add → Secret দিয়ে সরাসরি সেট করা যায়।

## API

\`POST /admin/reset-member-password\`

Headers:
- \`Authorization: Bearer <Firebase ID token>\`
- \`Content-Type: application/json\`
- Origin অবশ্যই \`https://sujitdebnatheu-lang.github.io\`

Body:

\`\`\`json
{
  "loginId": "member02",
  "newPassword": "একটি-নতুন-শক্তিশালী-পাসওয়ার্ড"
}
\`\`\`

এই API production-এ ব্যবহার করার আগে frontend integration, Cloudflare secret setup, IAM role verification এবং test account দিয়ে পরীক্ষা আবশ্যক। প্রথমে কোনো বাস্তব সদস্যের পাসওয়ার্ড বদলে পরীক্ষা করবেন না।
