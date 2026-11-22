# کاسپیر (CASPIER) — ساخت و دریافت خودکار APK از گیت‌هاب

این پروژه دارای ورک‌فلو خودکار GitHub Actions است تا بدون نیاز به Android Studio یا کامپیوتر، فایل نصبی `.apk` را مستقیماً در گیت‌هاب بسازید و روی گوشی دانلود کنید.

## مراحل دریافت فایل APK روی گوشی

1. **انتقال پروژه به گیت‌هاب:** از منوی بالای محیط AI Studio گزینهٔ **Push to GitHub** (یا Export و آپلود در یک مخزن جدید گیت‌هاب) را بزنید.
2. **ثبت کلیدها در گیت‌هاب (فقط یک‌بار):**
   در صفحهٔ مخزن گیت‌هاب خود وارد مسیر زیر شوید:
   `Settings → Secrets and variables → Actions → New repository secret`
   و این ۵ کلید را دقیقاً با همین نام‌ها بسازید:
   - `SUPABASE_URL`
   - `SUPABASE_KEY`
   - `CASPER_WORKER_URL`
   - `CASPER_BOT_USERNAME`
   - `TELEGRAM_BOT_TOKEN`
3. **اجرای ساخت APK:**
   در تب **Actions** مخزن، گزینهٔ **Build Casper Waitlist APK** را باز کرده و دکمهٔ **Run workflow** را بزنید (حدود ۲ تا ۴ دقیقه طول می‌کشد).
4. **دانلود مستقیم روی گوشی:**
   پس از سبز شدن تیک بیلد، وارد بخش **Releases** در صفحهٔ اصلی مخزن گیت‌هاب شوید و فایل **`Casper-Waitlist.apk`** را با یک لمس دانلود و نصب کنید.
