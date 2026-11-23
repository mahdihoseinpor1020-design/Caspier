# کاسپیر (CASPIER) — ساخت و دریافت نسخهٔ نهایی APK / AAB از گیت‌هاب

این پروژه دارای ورک‌فلو خودکار GitHub Actions است تا نسخهٔ نهایی (**Release**) امضاشده، مبهم‌سازی‌شده با R8 و بهینه‌سازی‌شدهٔ اپلیکیشن کاسپیر (`.apk` و `.aab`) را مستقیماً در گیت‌هاب بسازید.

## مراحل دریافت فایل نصبی روی گوشی

1. **انتقال پروژه به گیت‌هاب:** از منوی بالای محیط گزینهٔ **Push to GitHub** را بزنید.
2. **ثبت کلیدهای ارتباطی در گیت‌هاب (`Settings → Secrets and variables → Actions`):**
   - `CASPER_WORKER_URL` (پیشنهادی برای معماری بدون کلید روی کلاینت با مسیرهای `/api/otp/send`، `/api/otp/verify`، `/api/waitlist` و `/api/optout`)
   - `CASPER_BOT_USERNAME`
   - در صورت استفاده از حالت مستقیم بدون Worker اختصاصی: `SUPABASE_URL`، `SUPABASE_KEY` و `TELEGRAM_BOT_TOKEN`
   - *(اختیاری برای به‌روزرسانی یکپارچه و انتشار در گوگل‌پلی)*: `RELEASE_KEYSTORE_BASE64`، `STORE_PASSWORD` و `KEY_PASSWORD` (با alias برابر `upload`)
3. **اجرای ساخت:** در تب **Actions** مخزن، ورک‌فلو **Build Casper Release APK & AAB** اجرا می‌شود و خروجی **`Casper-Waitlist-Release.apk`** (برای نصب مستقیم) و **`Casper-Waitlist.aab`** (برای Google Play Console) را تولید می‌کند.
4. **دانلود مستقیم:** از بخش **Releases** در صفحهٔ مخزن گیت‌هاب، فایل **`Casper-Waitlist-Release.apk`** را دریافت و نصب کنید.
