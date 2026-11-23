package com.example.security

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Debug
import com.example.BuildConfig
import java.security.MessageDigest

object SecurityShield {

    private val botTokenRegex = Regex("bot\\d+:[A-Za-z0-9_-]{8,}")
    private val supabaseSecretRegex = Regex("sb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}")
    private val jwtRegex = Regex("eyJ[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{6,}")
    private val basicAuthUrlRegex = Regex("(https?://)[^/\\s:]+:[^@\\s]+@")

    fun assertSafeEnvironment(context: Context?) {
        if (BuildConfig.DEBUG) return

        if (Debug.isDebuggerConnected() || Debug.waitingForDebugger()) {
            throw SecurityException("اجرای برنامه در محیط اشکال‌زدایی مسدود شده است.")
        }

        if (context != null) {
            val isAppDebuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
            if (isAppDebuggable) {
                throw SecurityException("امضای امنیتی بسته معتبر نیست.")
            }
        }
    }

    @Suppress("DEPRECATION")
    fun signingCertificateSha256(context: Context): String? = runCatching {
        val pm = context.packageManager
        val pkgName = context.packageName
        val certBytes: ByteArray? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val info = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNING_CERTIFICATES)
            val signingInfo = info.signingInfo
            val sig = if (signingInfo?.hasMultipleSigners() == true) {
                signingInfo.apkContentsSigners.firstOrNull()
            } else {
                signingInfo?.signingCertificateHistory?.firstOrNull()
                    ?: signingInfo?.apkContentsSigners?.firstOrNull()
            }
            sig?.toByteArray()
        } else {
            val info = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNATURES)
            info.signatures?.firstOrNull()?.toByteArray()
        }
        certBytes?.let { bytes ->
            MessageDigest.getInstance("SHA-256")
                .digest(bytes)
                .joinToString(":") { "%02X".format(it) }
        }
    }.getOrNull()

    fun redactSensitive(raw: String?): String {
        var text = raw.orEmpty()
        if (text.isBlank()) return ""
        text = botTokenRegex.replace(text, "[REDACTED]")
        text = supabaseSecretRegex.replace(text, "[REDACTED]")
        text = jwtRegex.replace(text, "[REDACTED]")
        text = basicAuthUrlRegex.replace(text, "$1[REDACTED]@")

        val secretKey = runCatching { CompiledSecrets.supabaseKey() }.getOrDefault("").trim()
        if (secretKey.length >= 8) {
            text = text.replace(secretKey, "[REDACTED]")
        }
        val botTok = runCatching { CompiledSecrets.telegramBotToken() }.getOrDefault("").trim()
        if (botTok.length >= 8) {
            text = text.replace(botTok, "[REDACTED]")
        }
        return text
    }
}
