# کاسپیر — اپلیکیشن بومی اندروید (`com.caspier.app`)

نسخهٔ **کاملاً نیتیو** (Kotlin + Jetpack Compose، بدون WebView و بدون اجرای مینی‌اپ، `minSdk 24`، `targetSdk 35`، `versionName 1.0.0`).

## ویژگی‌های امنیتی و معماری
- **جداسازی کامل لیست انتظار:** تا زمانی که دسترسی عضو تأیید نشود (`main_app_unlocked == true`) و منشور را امضا نکند، هیچ توکن یا محتوایی از محیط اصلی یادگیری به دستگاه ارسال نمی‌شود.
- **نبود هیچ کلید یا آدرس آشکار در سورس‌کد:** آدرس ورکر ربات و نام کاربری ربات از طریق GitHub Secrets در زمان ساخت به صورت جدول بایتی رمزنگاری‌شده (`SealedRuntimeConfig`) وارد باینری شده و با R8 Full Mode کوچک‌سازی و مبهم‌سازی می‌شوند.
- **ذخیره‌سازی امن:** توکن‌های نشست در `EncryptedSharedPreferences` (AES-256-GCM در Keystore سخت‌افزاری اندروید) نگهداری می‌شوند.

---

## رازهای مورد نیاز در گیت‌هاب (Repository Secrets)
در مسیر **Settings → Secrets and variables → Actions** این موارد را اضافه کنید:

1. **برای اتصال سرور (اجباری):**
   - `CASPER_WORKER_URL` — آدرس کامل `https://...` ورکر ربات کاسپیر
   - `TELEGRAM_BOT_USERNAME` — نام کاربری ربات تلگرام (بدون `@`)
   - `CASPIER_PLATFORM_URL` *(اختیاری)* — آدرس پشتیبانی محیط یادگیری
2. **برای امضای دائمی APK و کاهش هشدار Play Protect (توصیه‌شده):**
   - `ANDROID_KEYSTORE_BASE64` — خروجی `base64 -w0 release.keystore`
   - `CASPIER_KEYSTORE_PASSWORD`
   - `CASPIER_KEY_ALIAS`
   - `CASPIER_KEY_PASSWORD`

---

## دانلود و نصب APK پس از پوش (خیلی ساده)

1. وارد مخزن گیت‌هاب خود شوید و به تب **Actions** بروید.
2. آخرین اجرای موفق **`Build & Sign Android APK`** را باز کنید و پایین صفحه فایل **`Casper-Release-APK`** را دانلود کنید (یا مستقیماً از تب **Releases ← `latest-apk`** فایل **`Casper-Release.apk`** را بدون نیاز به زیپ دانلود کنید).
3. فایل را روی گوشی باز کنید؛ اگر سیستم اجازه نصب خواست گزینهٔ **نصب از این منبع (Install unknown apps)** را فعال کنید و اگر Play Protect پیام «بررسی برنامه / Scan app» داد، گزینهٔ **Scan app** یا **Install anyway** را بزنید.
