package com.example.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.casperPrefsDataStore by preferencesDataStore(name = "casper_user_prefs")

data class StoredSession(
    val telegramUserId: String? = null,
    val phoneNumber: String? = null,
    val sessionToken: String? = null,
)

class UserPreferencesRepository(private val context: Context) {

    private object Keys {
        val ACTIVE_TELEGRAM_USER_ID = stringPreferencesKey("active_telegram_user_id")
        val ACTIVE_PHONE_NUMBER = stringPreferencesKey("active_phone_number")
        val WORKER_SESSION_TOKEN = stringPreferencesKey("worker_session_token")
        val REVEALED_INVITE_IDS = stringSetPreferencesKey("revealed_invite_ids")
    }

    val storedSession: Flow<StoredSession> = context.casperPrefsDataStore.data.map { prefs ->
        StoredSession(
            telegramUserId = prefs[Keys.ACTIVE_TELEGRAM_USER_ID]?.takeIf { it.isNotBlank() },
            phoneNumber = prefs[Keys.ACTIVE_PHONE_NUMBER]?.takeIf { it.isNotBlank() },
            sessionToken = prefs[Keys.WORKER_SESSION_TOKEN]?.takeIf { it.isNotBlank() },
        )
    }

    suspend fun getSessionToken(): String? =
        context.casperPrefsDataStore.data.first()[Keys.WORKER_SESSION_TOKEN]?.takeIf { it.isNotBlank() }

    suspend fun saveSession(
        telegramUserId: String,
        phoneNumber: String?,
        sessionToken: String? = null,
    ) {
        context.casperPrefsDataStore.edit { prefs ->
            prefs[Keys.ACTIVE_TELEGRAM_USER_ID] = telegramUserId.trim()
            if (!phoneNumber.isNullOrBlank()) {
                prefs[Keys.ACTIVE_PHONE_NUMBER] = phoneNumber.trim()
            } else {
                prefs.remove(Keys.ACTIVE_PHONE_NUMBER)
            }
            if (!sessionToken.isNullOrBlank()) {
                prefs[Keys.WORKER_SESSION_TOKEN] = sessionToken.trim()
            } else {
                prefs.remove(Keys.WORKER_SESSION_TOKEN)
            }
        }
    }

    suspend fun clearSession() {
        context.casperPrefsDataStore.edit { prefs ->
            prefs.remove(Keys.ACTIVE_TELEGRAM_USER_ID)
            prefs.remove(Keys.ACTIVE_PHONE_NUMBER)
            prefs.remove(Keys.WORKER_SESSION_TOKEN)
        }
    }

    suspend fun isInviteRevealed(userId: String): Boolean {
        val set = context.casperPrefsDataStore.data.first()[Keys.REVEALED_INVITE_IDS].orEmpty()
        return userId.trim() in set
    }

    suspend fun markInviteRevealed(userId: String) {
        val clean = userId.trim()
        if (clean.isEmpty()) return
        context.casperPrefsDataStore.edit { prefs ->
            val current = prefs[Keys.REVEALED_INVITE_IDS].orEmpty()
            prefs[Keys.REVEALED_INVITE_IDS] = current + clean
        }
    }
}
