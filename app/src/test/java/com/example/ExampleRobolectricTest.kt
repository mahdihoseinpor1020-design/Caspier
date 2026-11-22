package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.CasperRepository
import com.example.data.MedalId
import com.example.data.UserPreferencesRepository
import com.example.data.WaitlistStatus
import com.example.data.maskPhone
import com.example.data.toAsciiDigits
import com.example.data.toPersianDigits
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ExampleRobolectricTest {

    @Test
    fun `read app name from context`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val appName = context.getString(R.string.app_name)
        assertEquals("کاسپیر - Casper", appName)
    }

    @Test
    fun `persian digits, phone candidates, url sanitizer, iso dates, and otp hash work correctly`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CasperRepository(UserPreferencesRepository(context))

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
        val parsedHttpUrl = okhttp3.HttpUrl.Builder()
            .let { okhttp3.Request.Builder().url(telegramUrl).build().url }
        assertEquals("api.telegram.org", parsedHttpUrl.host)
        assertEquals("/bot123456789:AAFake_Token-With_ColonPart/sendMessage", parsedHttpUrl.encodedPath)

        val moshi = com.squareup.moshi.Moshi.Builder()
            .addLast(com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory())
            .build()
        val rowAdapter = moshi.adapter(com.example.data.WaitlistRowDto::class.java)
        val parsedRow = rowAdapter.fromJson(
            """{"telegram_user_id":"12345","first_name":"Ali","status":"verified","phone_number":"+989123456789","attempts":2}"""
        )
        assertNotNull(parsedRow)
        assertEquals("12345", parsedRow?.telegramUserId)
        assertEquals("verified", parsedRow?.status)
        assertEquals(2, parsedRow?.attempts)

        val tgReqJson = moshi.adapter(com.example.data.TelegramSendMessageRequest::class.java)
            .toJson(com.example.data.TelegramSendMessageRequest(chatId = "12345", text = "Hello"))
        assertTrue(tgReqJson.contains("\"chat_id\":\"12345\""))
        assertTrue(tgReqJson.contains("\"parse_mode\":\"HTML\""))
    }
}
