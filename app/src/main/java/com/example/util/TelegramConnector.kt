package com.example.util

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri

object TelegramConnector {

    private val telegramPackages = listOf(
        "org.telegram.messenger",
        "org.telegram.messenger.web",
        "org.thunderdog.challegram",
    )

    fun isTelegramInstalled(context: Context): Boolean {
        val pm = context.packageManager
        val hasPackage = telegramPackages.any { pkg ->
            runCatching { pm.getPackageInfo(pkg, 0) }.isSuccess
        }
        if (hasPackage) return true
        val tgIntent = Intent(Intent.ACTION_VIEW, Uri.parse("tg://resolve?domain=telegram"))
        return tgIntent.resolveActivity(pm) != null
    }

    fun openTelegramUrl(
        context: Context,
        urlOrPath: String,
        onInfo: (String) -> Unit = {},
    ) {
        val httpsUrl = when {
            urlOrPath.startsWith("https://") || urlOrPath.startsWith("http://") -> urlOrPath
            urlOrPath.startsWith("/") -> "https://t.me$urlOrPath"
            urlOrPath.startsWith("tg://") -> urlOrPath
            else -> "https://t.me/${urlOrPath.removePrefix("@")}"
        }

        val tgDeepLink = toTgDeepLink(httpsUrl)
        if (tgDeepLink != null) {
            for (pkg in telegramPackages) {
                val targeted = Intent(Intent.ACTION_VIEW, Uri.parse(tgDeepLink)).apply {
                    setPackage(pkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                if (targeted.resolveActivity(context.packageManager) != null) {
                    runCatching {
                        context.startActivity(targeted)
                        return
                    }
                }
            }
            val genericTg = Intent(Intent.ACTION_VIEW, Uri.parse(tgDeepLink)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (genericTg.resolveActivity(context.packageManager) != null) {
                runCatching {
                    context.startActivity(genericTg)
                    return
                }
            }
        }

        // Fallback to https://t.me/... in browser if Telegram app isn't installed on this device
        val fallbackUri = if (httpsUrl.startsWith("tg://")) {
            val domain = Uri.parse(httpsUrl).getQueryParameter("domain") ?: "telegram"
            "https://t.me/$domain"
        } else {
            httpsUrl
        }
        try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(fallbackUri)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            )
            if (!isTelegramInstalled(context)) {
                onInfo("اپ تلگرام روی این گوشی/شبیه‌ساز نصب نیست؛ لینک در مرورگر باز شد.")
            }
        } catch (_: ActivityNotFoundException) {
            onInfo("اپ تلگرام یا مرورگر برای باز کردن لینک پیدا نشد.")
        }
    }

    private fun toTgDeepLink(url: String): String? {
        if (url.startsWith("tg://")) return url
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (host != "t.me" && host != "telegram.me") return null

        val segments = uri.pathSegments
        if (segments.isEmpty()) return "tg://resolve?domain=telegram"
        val first = segments[0]
        if (first.equals("share", ignoreCase = true)) {
            val sharedUrl = uri.getQueryParameter("url").orEmpty()
            val text = uri.getQueryParameter("text").orEmpty()
            return Uri.parse("tg://msg_url").buildUpon()
                .appendQueryParameter("url", sharedUrl)
                .appendQueryParameter("text", text)
                .build()
                .toString()
        }
        val builder = Uri.parse("tg://resolve").buildUpon()
            .appendQueryParameter("domain", first)
        uri.getQueryParameter("start")?.let { builder.appendQueryParameter("start", it) }
        uri.getQueryParameter("startapp")?.let { builder.appendQueryParameter("startapp", it) }
        return builder.build().toString()
    }
}
