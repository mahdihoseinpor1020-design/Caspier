# کاسپیر — اپ اندروید (`com.caspier.app`)

پوستهٔ بومی امن با Kotlin و Jetpack Compose (`minSdk 24`، `targetSdk 35`، `versionName 1.0.0`) برای اجرای مستقیم وب‌اپ رسمی کاسپیر (`https://caspier-app.mahdi-hoseinpor1020.workers.dev`).

## ساخت APK امضاشده (Release)

### روش ۱: خودکار با GitHub Actions
با push روی `main` یا اجرای دستی workflow **`Build & Sign Android APK`** در GitHub Actions، فایل امضاشدهٔ `Casper-Release.apk` ساخته و در Release با تگ `latest-apk` منتشر می‌شود.

برای امضای ثابت در تمام آپدیت‌ها، این ۴ راز (Repository Secrets) را در گیت‌هاب تنظیم کنید:
- `ANDROID_KEYSTORE_BASE64`: خروجی `base64 -w0 release.keystore`
- `CASPIER_KEYSTORE_PASSWORD`
- `CASPIER_KEY_ALIAS`
- `CASPIER_KEY_PASSWORD`

### روش ۲: ساخت محلی با Android Studio / Gradle
۱. ساخت کلید امضا (یک‌بار):
```bash
keytool -genkeypair -v -keystore release.keystore -alias caspier \
  -keyalg RSA -keysize 2048 -validity 10000
```
۲. ساخت فایل `android/keystore.properties` (در `.gitignore` قرار دارد و وارد گیت نمی‌شود):
```properties
storeFile=release.keystore
storePassword=YOUR_STORE_PASSWORD
keyAlias=caspier
keyPassword=YOUR_KEY_PASSWORD
```
۳. اجرای بیلد Release:
```bash
cd android
gradle assembleRelease
```
خروجی نهایی در مسیر زیر ساخته می‌شود:
`android/app/build/outputs/apk/release/app-release.apk`

## راهنمای نصب روی گوشی اندروید
۱. فایل `Casper-Release.apk` را از بخش **Releases** گیت‌هاب (`latest-apk`) دانلود و باز کنید (دانلود مستقیم بدون نیاز به اکسترکت از زیپ).
۲. در صورت درخواست سیستم، گزینهٔ **Install unknown apps** (نصب از منابع ناشناس) را برای مرورگر یا مدیر فایل فعال کنید.
۳. روی **Install / نصب** بزنید. اگر Google Play Protect پنجرهٔ «بررسی برنامه / Scan app» یا «نصب در هر صورت / Install anyway» نشان داد، این رفتار طبیعی برای تمام APKهای خارج از Google Play است؛ با زدن **Scan app** یا **Install anyway** نصب تکمیل می‌شود. برای کاهش حداکثری این هشدارها در نسخه‌های بعدی، حتماً کلید امضای دائمی (`ANDROID_KEYSTORE_BASE64`) را یک‌بار در Secrets گیت‌هاب ثبت کنید تا امضای اپ بین نسخه‌ها ثابت بماند.

