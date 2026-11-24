package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.CasperRepository
import com.example.data.CasperWorkerWaitlistResponse
import com.example.data.MedalId
import com.example.data.OtpVerifyResponse
import com.example.data.UserPreferencesRepository
import com.example.data.WaitlistStatus
import com.example.data.maskPhone
import com.example.data.toAsciiDigits
import com.example.data.toPersianDigits
import com.example.security.CompiledSecrets
import com.example.security.SecurityShield
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ExampleRobolectricTest {

    @Test
    fun `read app name from context`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val appName = context.getString(R.string.app_name)
        assertEquals("کاسپیر", appName)
    }

    @Test
    fun `security shield redacts tokens and secrets`() {
        val leaked = "Failed call to https://api.telegram.org/bot123456789:AAFakeSecretToken_123/sendMessage " +
            "with sb_secret_abcd1234567890 and eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature123"
        val redacted = SecurityShield.redactSensitive(leaked)
        assertFalse(redacted.contains("AAFakeSecretToken"))
        assertFalse(redacted.contains("sb_secret_abcd"))
        assertFalse(redacted.contains("eyJhbGci"))
        assertTrue(redacted.contains("[REDACTED]"))
        assertNotNull(CompiledSecrets.casperBotUsername())
    }

    @Test
    fun `moshi serializes worker and otp dtos cleanly`() {
        val moshi = Moshi.Builder().addLast(KotlinJsonAdapterFactory()).build()
        val verifyAdapter = moshi.adapter(OtpVerifyResponse::class.java)
        val parsedVerify = verifyAdapter.fromJson(
            """{"ok":true,"telegram_user_id":"42","session_token":"tok_abc","name":"آرش"}"""
        )
        assertNotNull(parsedVerify)
        assertTrue(parsedVerify!!.isSucceeded)
        assertEquals("tok_abc", parsedVerify.sessionToken)

        val sendAdapter = moshi.adapter(com.example.data.OtpSendResponse::class.java)
        val parsedSendGate = sendAdapter.fromJson(
            """{"error":"join first","channel_required":true,"channel_handle":"@CaspierChannel","channel_url":"https://t.me/CaspierChannel"}"""
        )
        assertNotNull(parsedSendGate)
        assertTrue(parsedSendGate!!.channelRequired)
        assertEquals("@CaspierChannel", parsedSendGate.channelHandle)
        assertEquals("https://t.me/CaspierChannel", parsedSendGate.channelUrl)

        val waitlistAdapter = moshi.adapter(CasperWorkerWaitlistResponse::class.java)
        val parsedWaitlist = waitlistAdapter.fromJson(
            """{"ok":true,"channel_required":false,"channel_handle":"@CaspierChannel","channel_url":"https://t.me/CaspierChannel","app_url":"https://github.com/org/repo/releases/download/latest-apk/Casper-Waitlist-Release.apk","site_url":"https://caspier.example.com","invite_revealed":true,"medals":[{"id":"member","unlocked":true},{"id":"explorer","unlocked":true}],"telegram_user_id":"42","status":"verified","position":7,"total_verified":120,"referrals":3}"""
        )
        assertNotNull(parsedWaitlist)
        assertFalse(parsedWaitlist!!.channelRequired)
        assertEquals("https://t.me/CaspierChannel", parsedWaitlist.channelUrl)
        assertEquals("@CaspierChannel", parsedWaitlist.channelHandle)
        assertTrue(parsedWaitlist.inviteRevealed)
        assertEquals("https://caspier.example.com", parsedWaitlist.siteUrl)
        assertEquals(2, parsedWaitlist.medals?.size)
        assertEquals(7, parsedWaitlist.position)
        assertEquals(3, parsedWaitlist.referrals)
    }

    @Test
    fun `persian digits, phone candidates, url sanitizer, iso dates, and otp hash work correctly`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CasperRepository(UserPreferencesRepository(context), context)

        assertEquals("۱۲۳", 123.toPersianDigits())
        assertEquals("09123456789", "۰۹۱۲۳۴۵۶۷۸۹".toAsciiDigits())
        assertEquals("+989123456789", repo.normalizePhone("09123456789"))
        assertEquals("+989123456789", repo.normalizePhone("۰۹۱۲۳۴۵۶۷۸۹"))
        assertEquals("+989123456789", repo.normalizePhone("9123456789"))
        assertEquals("+989123456789", repo.normalizePhone("00989123456789"))
        assertEquals(
            listOf("+989123456789", "989123456789", "09123456789", "00989123456789"),
            repo.phoneCandidates("+989123456789"),
        )
        assertEquals("https://example.workers.dev", repo.sanitizeOriginUrl("  \"https://example.workers.dev/app/\" "))
        assertEquals("https://xyz.supabase.co", repo.sanitizeOriginUrl("xyz.supabase.co/"))

        val zTime = repo.parseIsoMillis("2026-11-22T15:57:00Z")
        val offsetTime = repo.parseIsoMillis("2026-11-22T15:57:00.45123+00:00")
        assertNotNull(zTime)
        assertEquals(zTime, offsetTime)
        assertTrue(repo.formatIsoUtc(System.currentTimeMillis()).endsWith("Z"))

        assertEquals(repo.hashOtp("100", "123456"), repo.hashOtp("100", "123456"))
        assertNotEquals(repo.hashOtp("100", "123456"), repo.hashOtp("101", "123456"))
        assertNull(repo.normalizePhone("123"))
        assertEquals("+989••••789", maskPhone("+989123456789"))
        assertEquals(WaitlistStatus.VERIFIED, WaitlistStatus.fromRaw("verified"))
        assertEquals(6, MedalId.entries.size)

        val dirtyToken = "  bot123456789:AAFake_Token-With_Colon\nPart  "
        val telegramUrl = repo.buildTelegramSendMessageUrl(dirtyToken)
        assertEquals(
            "https://api.telegram.org/bot123456789:AAFake_Token-With_ColonPart/sendMessage",
            telegramUrl,
        )

        // Parity with Telegram Bot inviteCode(id) = Number(id).toString(36).toUpperCase()
        assertEquals("CSP-21I3TB", repo.deterministicInviteCode("123456719"))
        assertEquals("21I3TB", repo.rawInviteSlug("123456719"))
    }
}
