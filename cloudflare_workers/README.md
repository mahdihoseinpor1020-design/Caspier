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
