package com.caspier.app.security

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

data class PlatformAuthCredentials(
    val baseUrl: String,
    val token: String,
    val csrf: String,
    val owner: String,
)

class SessionVault(context: Context) {
    private val appContext = context.applicationContext

    private val prefs: SharedPreferences? = try {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            "caspier_secure_vault",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    } catch (_: Throwable) {
        null
    }

    @Volatile
    private var memBotToken: String = ""
    @Volatile
    private var memPlatformUrl: String = ""
    @Volatile
    private var memPlatformToken: String = ""
    @Volatile
    private var memPlatformCsrf: String = ""
    @Volatile
    private var memPlatformOwner: String = ""
    @Volatile
    private var memDailyGoalMin: Int = 90

    var botToken: String
        get() = prefs?.getString(KEY_BOT_TOKEN, null) ?: memBotToken
        set(value) {
            memBotToken = value
            prefs?.edit()?.putString(KEY_BOT_TOKEN, value)?.apply()
        }

    var savedPhoneMask: String
        get() = prefs?.getString(KEY_PHONE_MASK, null) ?: ""
        set(value) {
            prefs?.edit()?.putString(KEY_PHONE_MASK, value)?.apply()
        }

    var dailyGoalMinutes: Int
        get() = (prefs?.getInt(KEY_DAILY_GOAL, memDailyGoalMin) ?: memDailyGoalMin).coerceIn(15, 480)
        set(value) {
            val clean = value.coerceIn(15, 480)
            memDailyGoalMin = clean
            prefs?.edit()?.putInt(KEY_DAILY_GOAL, clean)?.apply()
        }

    fun getPlatformCredentials(): PlatformAuthCredentials? {
        val url = (prefs?.getString(KEY_PLAT_URL, null) ?: memPlatformUrl).trim()
        val tok = (prefs?.getString(KEY_PLAT_TOKEN, null) ?: memPlatformToken).trim()
        val csrf = (prefs?.getString(KEY_PLAT_CSRF, null) ?: memPlatformCsrf).trim()
        val owner = (prefs?.getString(KEY_PLAT_OWNER, null) ?: memPlatformOwner).trim()
        if (!url.startsWith("https://") || tok.length < 16 || csrf.length < 16) return null
        return PlatformAuthCredentials(baseUrl = url, token = tok, csrf = csrf, owner = owner)
    }

    fun savePlatformCredentials(creds: PlatformAuthCredentials) {
        memPlatformUrl = creds.baseUrl
        memPlatformToken = creds.token
        memPlatformCsrf = creds.csrf
        memPlatformOwner = creds.owner
        prefs?.edit()
            ?.putString(KEY_PLAT_URL, creds.baseUrl)
            ?.putString(KEY_PLAT_TOKEN, creds.token)
            ?.putString(KEY_PLAT_CSRF, creds.csrf)
            ?.putString(KEY_PLAT_OWNER, creds.owner)
            ?.apply()
    }

    fun wipePlatformCredentials() {
        memPlatformUrl = ""
        memPlatformToken = ""
        memPlatformCsrf = ""
        memPlatformOwner = ""
        prefs?.edit()
            ?.remove(KEY_PLAT_URL)
            ?.remove(KEY_PLAT_TOKEN)
            ?.remove(KEY_PLAT_CSRF)
            ?.remove(KEY_PLAT_OWNER)
            ?.apply()
    }

    fun wipeAll() {
        memBotToken = ""
        wipePlatformCredentials()
        prefs?.edit()?.clear()?.apply()
    }

    private companion object {
        const val KEY_BOT_TOKEN = "b_tok"
        const val KEY_PHONE_MASK = "b_phone"
        const val KEY_PLAT_URL = "p_url"
        const val KEY_PLAT_TOKEN = "p_tok"
        const val KEY_PLAT_CSRF = "p_csrf"
        const val KEY_PLAT_OWNER = "p_owner"
        const val KEY_DAILY_GOAL = "u_goal_min"
    }
}
