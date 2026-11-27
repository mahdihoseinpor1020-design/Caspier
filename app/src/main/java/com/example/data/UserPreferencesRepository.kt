package com.example.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.squareup.moshi.Moshi
import com.squareup.moshi.Types
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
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

    private val moshi: Moshi = Moshi.Builder()
        .addLast(KotlinJsonAdapterFactory())
        .build()

    private val waitlistAdapter = moshi.adapter(WaitlistState::class.java)
    private val notesListAdapter = moshi.adapter<List<MemberNoteItem>>(
        Types.newParameterizedType(List::class.java, MemberNoteItem::class.java)
    )
    private val relayListAdapter = moshi.adapter<List<RelayMessageItem>>(
        Types.newParameterizedType(List::class.java, RelayMessageItem::class.java)
    )

    private object Keys {
        val ACTIVE_TELEGRAM_USER_ID = stringPreferencesKey("active_telegram_user_id")
        val ACTIVE_PHONE_NUMBER = stringPreferencesKey("active_phone_number")
        val WORKER_SESSION_TOKEN = stringPreferencesKey("worker_session_token")
        val REVEALED_INVITE_IDS = stringSetPreferencesKey("revealed_invite_ids")
        val CACHED_WAITLIST_USER_ID = stringPreferencesKey("cached_waitlist_user_id")
        val CACHED_WAITLIST_JSON = stringPreferencesKey("cached_waitlist_json")
        val CACHED_NOTES_USER_ID = stringPreferencesKey("cached_notes_user_id")
        val CACHED_NOTES_JSON = stringPreferencesKey("cached_notes_json")
        val CACHED_RELAY_USER_ID = stringPreferencesKey("cached_relay_user_id")
        val CACHED_RELAY_JSON = stringPreferencesKey("cached_relay_json")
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

    suspend fun saveWaitlistSnapshot(state: WaitlistState) {
        val cleanId = state.telegramUserId.trim()
        if (cleanId.isEmpty() || state.channelRequired) return
        val slim = state.copy(phoneNumber = null)
        val json = runCatching { waitlistAdapter.toJson(slim) }.getOrNull() ?: return
        context.casperPrefsDataStore.edit { prefs ->
            prefs[Keys.CACHED_WAITLIST_USER_ID] = cleanId
            prefs[Keys.CACHED_WAITLIST_JSON] = json
        }
    }

    suspend fun getCachedWaitlistSnapshot(telegramUserId: String): WaitlistState? {
        val cleanId = telegramUserId.trim()
        if (cleanId.isEmpty()) return null
        val prefs = context.casperPrefsDataStore.data.first()
        if (prefs[Keys.CACHED_WAITLIST_USER_ID] != cleanId) return null
        val json = prefs[Keys.CACHED_WAITLIST_JSON]?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { waitlistAdapter.fromJson(json) }.getOrNull()
    }

    suspend fun saveNotesSnapshot(telegramUserId: String, notes: List<MemberNoteItem>) {
        val cleanId = telegramUserId.trim()
        if (cleanId.isEmpty()) return
        val json = runCatching { notesListAdapter.toJson(notes.take(100)) }.getOrNull() ?: return
        context.casperPrefsDataStore.edit { prefs ->
            prefs[Keys.CACHED_NOTES_USER_ID] = cleanId
            prefs[Keys.CACHED_NOTES_JSON] = json
        }
    }

    suspend fun getCachedNotesSnapshot(telegramUserId: String): List<MemberNoteItem>? {
        val cleanId = telegramUserId.trim()
        if (cleanId.isEmpty()) return null
        val prefs = context.casperPrefsDataStore.data.first()
        if (prefs[Keys.CACHED_NOTES_USER_ID] != cleanId) return null
        val json = prefs[Keys.CACHED_NOTES_JSON]?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { notesListAdapter.fromJson(json) }.getOrNull()
    }

    suspend fun saveRelaySnapshot(telegramUserId: String, messages: List<RelayMessageItem>) {
        val cleanId = telegramUserId.trim()
        if (cleanId.isEmpty()) return
        val json = runCatching { relayListAdapter.toJson(messages.takeLast(120)) }.getOrNull() ?: return
        context.casperPrefsDataStore.edit { prefs ->
            prefs[Keys.CACHED_RELAY_USER_ID] = cleanId
            prefs[Keys.CACHED_RELAY_JSON] = json
        }
    }

    suspend fun getCachedRelaySnapshot(telegramUserId: String): List<RelayMessageItem>? {
        val cleanId = telegramUserId.trim()
        if (cleanId.isEmpty()) return null
        val prefs = context.casperPrefsDataStore.data.first()
        if (prefs[Keys.CACHED_RELAY_USER_ID] != cleanId) return null
        val json = prefs[Keys.CACHED_RELAY_JSON]?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { relayListAdapter.fromJson(json) }.getOrNull()
    }

    suspend fun clearSession() {
        context.casperPrefsDataStore.edit { prefs ->
            prefs.remove(Keys.ACTIVE_TELEGRAM_USER_ID)
            prefs.remove(Keys.ACTIVE_PHONE_NUMBER)
            prefs.remove(Keys.WORKER_SESSION_TOKEN)
            prefs.remove(Keys.CACHED_WAITLIST_USER_ID)
            prefs.remove(Keys.CACHED_WAITLIST_JSON)
            prefs.remove(Keys.CACHED_NOTES_USER_ID)
            prefs.remove(Keys.CACHED_NOTES_JSON)
            prefs.remove(Keys.CACHED_RELAY_USER_ID)
            prefs.remove(Keys.CACHED_RELAY_JSON)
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
