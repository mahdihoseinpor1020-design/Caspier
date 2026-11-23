# منظومهٔ سرور کاسپیر (Cloudflare Workers + Supabase)

این پوشه شامل نسخهٔ کامل، امن و آمادهٔ استقرارِ سرویس‌های **ربات تلگرام و مینی‌اپ (`2_bot_worker`)**، **پنل مدیریت ادمین (`3_admin_worker`)** و **اسکریپت پایگاه‌داده (`RUN_THIS_IN_SUPABASE.sql`)** است.

## ۱. آماده‌سازی پایگاه‌داده (Supabase)

1. وارد **Supabase SQL Editor** شوید.
2. محتویات فایل `RUN_THIS_IN_SUPABASE.sql` را اجرا کنید (کاملاً امن و قابل تکرار است؛ جداول `maz_waitlist`, `maz_kv`, `maz_broadcasts`, `maz_broadcast_targets`, `maz_audit_log` و قفل دسترسی‌های عمومی را می‌سازد).

## ۲. روش اول: استقرار خودکار از طریق GitHub Actions

در بخش **Settings → Secrets and variables → Actions** مخزن گیت‌هاب، مقادیر زیر را ثبت کنید:

- `CLOUDFLARE_API_TOKEN` و `CLOUDFLARE_ACCOUNT_ID`
- `TELEGRAM_BOT_TOKEN`, `SUPABASE_URL`, `SUPABASE_KEY`
- `WEBHOOK_SECRET` (رشتهٔ تصادفی حداقل ۳۲ کاراکتر)
- `ADMIN_SESSION_SECRET` (رشتهٔ تصادفی حداقل ۳۲ کاراکتر — مشترک بین ورکر ربات و ادمین)
- `APP_SESSION_SECRET` و `CASPER_OTP_PEPPER` (رشته‌های تصادفی حداقل ۳۲ کاراکتر برای توکن نشست اندروید و نمک هش کد یک‌بارمصرف)
- `ADMIN_TELEGRAM_IDS` (شناسهٔ عددی تلگرام مدیران، جداشده با کاما)
- `ADMIN_URL` (آدرس ورکر ادمین پس از اولین ساخت) و `CASPER_WORKER_URL` (آدرس ورکر ربات برای بیلد بدون‌کلید اندروید)

لینک دانلود APK به‌طور خودکار به آخرین انتشار `Casper-Waitlist-Release.apk` متصل می‌شود (یا با `APP_DOWNLOAD_URL` یا داخل تنظیمات پنل ادمین قابل تغییر است).

## ۳. روش دوم: بارگذاری دستی در Cloudflare / Wrangler CLI

```bash
# ساخت مجدد خروجی‌های نهایی در صورت ویرایش _work
python3 cloudflare_workers/_work/build.py

# استقرار ورکر ربات و مینی‌اپ
cd cloudflare_workers/2_bot_worker && npx wrangler deploy

# استقرار ورکر پنل ادمین
cd ../3_admin_worker && npx wrangler deploy
```

> برای هر دو ورکر مطمئن شوید **Cron Trigger** دقیقه‌ای (`* * * * *`) در Cloudflare فعال است تا دریافت پیام‌های ربات و ارسال زمان‌بندی‌شده پیام‌ها بدون وقفه انجام شود.

## ۴. حالت امن حداکثری اپلیکیشن اندروید (بدون کلید در APK)

اگر تنها `CASPER_WORKER_URL` و `CASPER_BOT_USERNAME` را در Secrets بیلد اندروید بگذارید (و `SUPABASE_KEY` و `TELEGRAM_BOT_TOKEN` را فقط در Cloudflare Workers قرار دهید)، فایل APK بدون هیچ کلید محرمانه‌ای ساخته می‌شود و تمام ورودها از طریق مسیرهای `/api/otp/send`, `/api/otp/verify`, `/api/waitlist` و `/api/optout` انجام می‌گیرد.
