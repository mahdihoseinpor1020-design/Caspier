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

📱 اپلیکیشن اندروید فعلاً «به‌زودی» است: ربات، مینی‌اپ و پنل هیچ لینک دانلودی نشان نمی‌دهند و به کاربر «اپلیکیشن هنوز آماده نیست؛ به‌زودی.» گفته می‌شود. (برای فعال‌سازی دوباره در آینده: متغیر `APP_DOWNLOAD_ENABLED=1` روی ورکر ربات.)

## کپچای عضویت کانال («من ربات نیستم ✅»)

راهنمای قدم‌به‌قدم برای صاحب کانال: [`CAPTCHA_SETUP_FA.md`](CAPTCHA_SETUP_FA.md). متغیرهای اختیاری ورکر ربات: `CAPTCHA_ENABLED`، `CAPTCHA_CHANNEL_IDS`، `CAPTCHA_FAIL_ACTION` (`decline`/`keep`)، `CAPTCHA_WHEN_OFF` (`approve`/`manual`)، `CAPTCHA_TTL_MIN` (۵ تا ۱۰)، `CAPTCHA_MAX_ATTEMPTS` (۱ تا ۵)، `TURNSTILE_SITEKEY` + `TURNSTILE_SECRET` (لایه‌ی اضافه‌ی رایگان). SQL اختیاری: `RUN_THIS_CAPTCHA_IN_SUPABASE.sql`.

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


## ۴. پیام همگانی (Broadcast) — چه خراب بود و حالا چطور کار می‌کند

**علت خرابی (بازتولید شده در `_work/broadcast.test.mjs`):**
1. جدول زندهٔ `casper_broadcasts` همان جدول قدیمی `maz_broadcasts` است که فقط تغییر نام داده شده؛ چون اسکریپت SQL از `create table if not exists` استفاده می‌کند، ستون‌های `html`، `started_at` و `updated_at` هیچ‌وقت اضافه نشدند. پنل با هر «ارسال آزمایشی/نهایی» ستون `html` را می‌فرستاد → Supabase خطای `PGRST204` می‌داد و چون مسیرهای API بدون `await` برگردانده می‌شدند، خطا از try/catch فرار می‌کرد و Worker کرش می‌کرد (صفحهٔ خطای 1101) → «اصلاً کار نمی‌کند».
2. حتی با جدول سالم، هر «تیک» ارسال ۳۰ پیام + ۳۰ به‌روزرسانی جداگانه (≈۶۴ درخواست) می‌فرستاد؛ پلن رایگان فقط ۵۰ درخواست در هر اجرا اجازه می‌دهد → اجرا وسط کار قطع می‌شد، حلقهٔ پنل بی‌صدا متوقف می‌شد و بعضی‌ها پیام تکراری می‌گرفتند.

**اکنون:** ساخت پیام با هر دو شکل جدول کار می‌کند (ستون ناشناخته حذف و دوباره تلاش می‌شود). ارسال به صف اولویت‌دار ربات (Durable Object، لایه P3) سپرده می‌شود که در برش‌های ۲۰تایی (≤ ۲۹ درخواست در هر اجرا، ≈۲۰ پیام در ثانیه) و با قفل اتمی هر گیرنده می‌فرستد؛ 429 با `retry_after` رعایت می‌شود، 403/مسدود «blocked» ثبت می‌شود، پیشرفت زنده در پنل دیده می‌شود و «لغو/توقف/ادامه/تلاش دوباره» کار می‌کند. اگر ربات در دسترس نباشد، خود پنل و Cron همان برش‌ها را می‌فرستند.

*(اختیاری)* برای کامل‌کردن ستون‌های جدول: `RUN_THIS_BROADCAST_FIX.sql` را در Supabase اجرا کنید (فقط ستون اضافه می‌کند؛ امن و قابل تکرار).

## ۵. ربات حرفه‌ای (Pro)

- منوی اصلی با دکمه‌های شیشه‌ای امضاشده و ناوبری بدون پیام اضافه (`/menu`)؛ دکمهٔ منوی چت برای دارندگان دسترسی، پلتفرم یادگیری را باز می‌کند.
- تمرین هوشمند (`/practice`) و آزمون کوتاه (`/exam`) از همان بانک سؤال پلتفرم (`learn_*`)، تصحیح روی سرور، پیشرفت مشترک با پلتفرم (`/progress`).
- دستیار هوشمند Gemini برای دارندگان دسترسی (متن و صوت) با همان سهمیه‌های پلتفرم؛ انجام کار با پیام («یه آزمون زیست ۱۰ سؤالی بگیر»، «پیشرفتم رو نشون بده»، «پرمیوم بخرم»، «اپ رو باز کن») فقط از فهرست مجاز.
- حالت Inline برای اشتراک دعوت‌نامه و یک سؤال تمرینی (بدون پاسخ) — پس از فعال‌سازی در BotFather.
- منطق یادگیری ربات (`_work/learn_port.js`) کپی عینی توابع پلتفرم است؛ پس از تغییر پلتفرم: `python3 cloudflare_workers/_work/gen_learn_port.py platform/caspier-server/worker/parts/57-learn.mjs cloudflare_workers/_work/learn_port.js`.

### کارهای دستی در BotFather (یک‌بار)
1. در تلگرام @BotFather را باز کنید و `/setinline` را بفرستید، ربات کاسپیر را انتخاب کنید و یک متن راهنما مثل «نام درس را بنویسید…» بفرستید (برای فعال شدن حالت Inline).
2. (اختیاری) `/setinlinefeedback` → ربات → `Disabled` (نیازی نیست).
3. دستورات، توضیحات و دکمهٔ منو را لازم نیست دستی وارد کنید: ربات خودش در اولین Cron بعد از استقرار تنظیم می‌کند (یا پنل ادمین ← تنظیمات ← «تنظیم دکمه منو و دستورات»).

## Admin Pro («میز مدیریت کاسپیر»)

- `/` is the new panel (mobile-first, RTL): dashboard, users (search + full profile + actions), usage & limits, content
  (bank, error reports, coverage), payments (refunds), broadcast segments + scheduling, system health, audit log, roles.
  The previous desk (admission/curation, bot settings) is still at `/classic`.
- Roles: **owner** = `ADMIN_OWNER_ID` (optional variable), else the first id in `ADMIN_TELEGRAM_IDS`; other ids there are
  **admin**. The owner adds admins / **support** (read-only + feedback/messages) in «نقش‌ها» and sends them a one-time
  login link (30 min). Every route is checked on the server; every write is in the audit log.
- Knobs the owner sets in «مصرف» are stored in `casper_kv` (`admin_overrides`, `ulim_map`, `ban_list`) and read by the bot
  (~30 s) and the platform (after `RUN_THIS_ADMIN_IN_SUPABASE.sql`). Never secrets.
- Optional SQL: `RUN_THIS_ADMIN_IN_SUPABASE.sql` (idempotent; functions + indexes only). Sources: `_work/admin_pro.js`,
  `_work/admin_pro_ui.html`, `_work/admin_overrides.js`; tests `_work/admin_pro*.test.mjs`, `_work/admin_sql_check.sh`.
