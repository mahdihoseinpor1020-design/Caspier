# زیرساخت سرور کاسپیر (Cloudflare Workers + Supabase)

این پوشه شامل نسخهٔ کامل، امن و آمادهٔ استقرارِ سرویس‌های **ربات تلگرام، موتور گزینش و مینی‌اپ (`2_bot_worker`)**، **پنل گزینش و مدیریت ادمین (`3_admin_worker`)** و **اسکریپت پایگاه‌داده (`RUN_THIS_IN_SUPABASE.sql`)** است.

## ۱. آماده‌سازی پایگاه‌داده (Supabase)

1. وارد **Supabase SQL Editor** شوید.
2. محتویات کامل فایل `RUN_THIS_IN_SUPABASE.sql` را اجرا کنید (کاملاً امن و قابل تکرار است؛ جداول و ستون‌های `casper_members`, `casper_kv`, `casper_outbox`, `casper_member_notes`, `casper_relay_messages`, `casper_broadcasts`, `casper_broadcast_targets`, `casper_audit_log` و قفل دسترسی‌های عمومی را ایجاد و به‌روزرسانی می‌کند).

## ۲. متغیرها و کلیدهای محیطی (Cloudflare / GitHub Secrets)

در بخش **Settings → Secrets and variables → Actions** مخزن گیت‌هاب (و یا Secrets هر Worker در کلودفلر)، مقادیر زیر را ثبت کنید:

- `CLOUDFLARE_API_TOKEN` و `CLOUDFLARE_ACCOUNT_ID`
- `TELEGRAM_BOT_TOKEN`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`
- `WEBHOOK_SECRET` (رشتهٔ تصادفی حداقل ۳۲ کاراکتر)
- `ADMIN_SESSION_SECRET` (رشتهٔ تصادفی حداقل ۳۲ کاراکتر — مشترک بین ورکر ربات و ادمین)
- `APP_SESSION_SECRET` و `CASPER_OTP_PEPPER` (رشته‌های تصادفی حداقل ۳۲ کاراکتر برای توکن نشست اندروید و نمک هش کد یک‌بارمصرف)
- `ADMIN_TELEGRAM_IDS` (شناسهٔ عددی تلگرام مدیران، جداشده با کاما)
- `ADMIN_URL` (آدرس ورکر ادمین پس از اولین ساخت) و `CASPER_WORKER_URL` (آدرس ورکر ربات برای بیلد بدون‌کلید اندروید)
- `BOT_PUBLIC_URL` روی ورکر ادمین (آدرس ورکر ربات برای همگام‌سازی فوری صف)
- `GEMINI_API_KEY` *(اختیاری — توصیه‌شده)*: برای فعال‌سازی ارزیابی دوگانه (امتیاز کیفیت پاسخ + تحلیل متنی Gemini 2.5 Flash) در مرحله گزینش و تحلیل هوشمند یادداشت‌ها در کارپوشه اصلی.

لینک دانلود APK به‌طور خودکار به آخرین انتشار `Casper-Release.apk` متصل می‌شود (یا با `APP_DOWNLOAD_URL` یا داخل تنظیمات پنل ادمین قابل تغییر است).

## ۳. بیلد و استقرار دستی (Wrangler CLI)

```bash
# بازتولید خروجی‌های نهایی در صورت ویرایش _work
python3 cloudflare_workers/_work/build.py

# اجرای تست‌های جامع ربات، گزینش، صف پیام و پنل مدیریت
node --test cloudflare_workers/_work/worker.test.mjs

# استقرار ورکر ربات، موتور گزینش و مینی‌اپ
cd cloudflare_workers/2_bot_worker && npx wrangler deploy

# استقرار ورکر پنل مدیریت
cd ../3_admin_worker && npx wrangler deploy
```

> برای هر دو ورکر مطمئن شوید **Cron Trigger** دقیقه‌ای (`* * * * *`) در Cloudflare فعال است تا همگام‌سازی مداوم بدون وب‌هوک، صف تضمین ارسال (`casper_outbox`) و ارسال‌های زمان‌بندی‌شده بدون وقفه اجرا شوند.

## ۴. زیرساخت لبه نسخه ۲ (Edge Runtime v2) — سریع، چندوظیفه‌ای، اولویت‌دار

این نسخه روی **پلن رایگان Cloudflare Workers** کار می‌کند (Durable Objects مبتنی بر SQLite) و ساختار پروژه را تغییر نمی‌دهد.

| بخش | قبل | بعد |
| --- | --- | --- |
| دریافت پیام از تلگرام | Polling با کرون دقیقه‌ای (فقط ~۱۸ ثانیه از هر دقیقه) | **Webhook** لحظه‌ای؛ کرون فقط نگهبان وب‌هوک |
| هم‌زمانی | حلقهٔ polling مشترک با سقف ۵۰ زیردرخواست | **یک Actor برای هر کاربر** (`CasperUserActor`)؛ کاربرها کاملاً موازی، پیام‌های هر کاربر به ترتیب |
| بات / مینی‌اپ / اپ اندروید | مسیرهای جدا | همه برای هر کاربر از همان Actor عبور می‌کنند (بدون تداخل و رقابت نوشتن) |
| دیتابیس | خواندن ردیف کاربر در هر درخواست | کش داغ ردیف کاربر داخل Actor (۸ ثانیه، با ابطال خودکار پس از هر نوشتن) |
| صف ارسال | پول کردن جدول Supabase | **Dispatcher اولویت‌دار** (`CasperDispatcher`): P1 کد OTP، P2 اعلان‌ها، P3 برودکست؛ سقف ۲۵ پیام در ثانیه، فاصلهٔ هر چت، رعایت 429 |

### استقرار

1. همین شاخه را با `main` ادغام کنید؛ ورک‌فلو **Build & Deploy** خودکار تست می‌گیرد و هر دو ورکر را منتشر می‌کند (کلاس‌های Durable Object با مهاجرت `v2-edge-runtime` ساخته می‌شوند).
2. Secret اختیاری `CASPER_WORKER_URL` (آدرس ورکر بات) را در گیت‌هاب ثبت کنید تا `PUBLIC_URL` ست شود؛ در غیر این صورت کافی است یک‌بار آدرس ورکر بات را در مرورگر باز کنید.
3. حداکثر یک دقیقه بعد، کرون وب‌هوک را خودکار روی `https://<bot-worker>/` با `max_connections=100` تنظیم می‌کند. وضعیت: `GET /health` → `runtime: "edge-v2"` و `mode: "webhook"`.
4. دکمهٔ «Polling» در پنل ادمین همچنان کار می‌کند و حالت را قفل می‌کند؛ با دکمهٔ «Webhook» قفل باز می‌شود.

### تست و بنچمارک

```bash
node --test _work/worker.test.mjs                     # مسیر قدیمی
CASPER_TEST_EDGE=1 node --test _work/worker.test.mjs  # همان تست‌ها روی زیرساخت جدید
node --test _work/edge.test.mjs                       # ترتیب، اولویت، 429، کش، ۱۰۰ کاربر هم‌زمان
node _work/bench.mjs 60 90                            # مقایسهٔ قبل/بعد با تأخیر شبیه‌سازی‌شده
```
