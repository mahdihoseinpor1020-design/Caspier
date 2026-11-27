package com.example

import android.content.Context
import androidx.compose.ui.graphics.Color
import androidx.test.core.app.ApplicationProvider
import com.example.data.CasperRepository
import com.example.data.CasperWorkerWaitlistResponse
import com.example.data.MedalId
import com.example.data.MemberNoteItem
import com.example.data.OtpVerifyResponse
import com.example.data.PolicySignRequest
import com.example.data.RelayMessageDto
import com.example.data.RelayMessageItem
import com.example.data.ScreeningStage
import com.example.data.ScreeningSubmitRequest
import com.example.data.UserPreferencesRepository
import com.example.data.WaitlistRowDto
import com.example.data.WaitlistState
import com.example.data.WaitlistStatus
import com.example.data.WorkspaceAnalyzeResponse
import com.example.data.WorkspaceNotesResponse
import com.example.data.maskPhone
import com.example.data.toAsciiDigits
import com.example.data.toPersianDigits
import kotlinx.coroutines.runBlocking
import com.example.security.CompiledSecrets
import com.example.security.SecurityShield
import com.example.ui.theme.AppleDarkColors
import com.example.ui.theme.AppleLightColors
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
    fun `read app name and verify zero waitlist or ai boilerplate copy in strings`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val appName = context.getString(R.string.app_name)
        val brand = context.getString(R.string.brand_casper)
        val shareText = context.getString(R.string.share_admission_text)
        val tagline = context.getString(R.string.tagline)
        assertEquals("کاسپیر", appName)
        assertEquals("کاسپیر", brand)
        assertFalse(shareText.contains("انتظار"))
        assertFalse(tagline.contains("انتظار"))
        assertFalse(tagline.contains("ENGINEERED", ignoreCase = true))
        assertTrue(tagline.contains("کاسپیر"))
    }

    @Test
    fun `apple light and dark palettes use porcelain midnight and cobalt without legacy brass`() {
        assertEquals(Color(0xFFF5F5F7), AppleLightColors.canvas)
        assertEquals(Color(0xFFFFFFFF), AppleLightColors.surface)
        assertEquals(Color(0xFF0071E3), AppleLightColors.accent)
        assertEquals(Color(0xFF0A0B0E), AppleDarkColors.canvas)
        assertEquals(Color(0xFF16181D), AppleDarkColors.surface)
        assertEquals(Color(0xFF2997FF), AppleDarkColors.accent)
        val legacyBrass = Color(0xFFD9B370)
        assertNotEquals(legacyBrass, AppleLightColors.accent)
        assertNotEquals(legacyBrass, AppleDarkColors.accent)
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
    fun `moshi serializes policy charter, verify_only phase, screening, workspace, relay, and otp dtos cleanly`() {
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

        val policyReqAdapter = moshi.adapter(PolicySignRequest::class.java)
        val policyReqJson = policyReqAdapter.toJson(PolicySignRequest(agreed = true, signature = "آرش رضایی"))
        assertTrue(policyReqJson.contains("\"agreed\":true"))
        assertTrue(policyReqJson.contains("آرش رضایی"))

        val waitlistAdapter = moshi.adapter(CasperWorkerWaitlistResponse::class.java)
        val parsedVerifyOnly = waitlistAdapter.fromJson(
            """{
                "ok":true,
                "channel_required":false,
                "telegram_user_id":"42",
                "status":"verified",
                "policy_version":"2026-11",
                "policy_required_version":"2026-11",
                "policy_accepted":true,
                "policy_accepted_at":"2026-11-25T10:00:00Z",
                "policy_signature":"آرش رضایی",
                "intake_phase":"verify_only",
                "screening_invited":false,
                "screening_open":false,
                "screening_stage":"not_started"
            }"""
        )
        assertNotNull(parsedVerifyOnly)
        assertTrue(parsedVerifyOnly!!.policyAccepted)
        assertEquals("آرش رضایی", parsedVerifyOnly.policySignature)
        assertEquals("verify_only", parsedVerifyOnly.intakePhase)
        assertFalse(parsedVerifyOnly.screeningInvited)
        assertFalse(parsedVerifyOnly.screeningOpen)

        val parsedMember = waitlistAdapter.fromJson(
            """{
                "ok":true,
                "channel_required":false,
                "channel_handle":"@CaspierChannel",
                "channel_url":"https://t.me/CaspierChannel",
                "telegram_user_id":"42",
                "status":"verified",
                "is_admin":true,
                "release_mode":"pre_launch_curated",
                "daily_cap":3,
                "app_access_granted":true,
                "main_app_unlocked":true,
                "policy_version":"2026-11",
                "policy_accepted":true,
                "policy_signature":"آرش رضایی",
                "intake_phase":"screening_open",
                "screening_invited":true,
                "screening_open":true,
                "screening_stage":"admitted",
                "screening_answers":{"goal":"Build","motivation":"Focus","evidence":"https://github.com/test","commitment":"10h"},
                "signal_score":82,
                "ai_score":88,
                "ai_verdict":"strong",
                "ai_summary":"پرونده دقیق است",
                "total_score":85,
                "invite_revealed":true,
                "medals":[{"id":"member","unlocked":true},{"id":"explorer","unlocked":true}],
                "position":7,
                "total_verified":120,
                "referrals":3
            }"""
        )
        assertNotNull(parsedMember)
        assertFalse(parsedMember!!.channelRequired)
        assertTrue(parsedMember.isAdmin)
        assertTrue(parsedMember.mainAppUnlocked)
        assertTrue(parsedMember.policyAccepted)
        assertTrue(parsedMember.screeningInvited)
        assertTrue(parsedMember.screeningOpen)
        assertEquals(ScreeningStage.ADMITTED, ScreeningStage.fromRaw(parsedMember.screeningStage))
        assertEquals(85, parsedMember.totalScore)
        assertEquals("https://github.com/test", parsedMember.screeningAnswers?.evidence)

        val rowAdapter = moshi.adapter(WaitlistRowDto::class.java)
        val parsedRow = rowAdapter.fromJson(
            """{"telegram_user_id":"42","policy_version":"2026-11","policy_accepted_at":"2026-11-25T10:00:00Z","policy_signature":"آرش","screening_invited":true}"""
        )
        assertEquals("2026-11", parsedRow?.policyVersion)
        assertEquals(true, parsedRow?.screeningInvited)

        val screenReqAdapter = moshi.adapter(ScreeningSubmitRequest::class.java)
        val screenJson = screenReqAdapter.toJson(ScreeningSubmitRequest(goal = "g", motivation = "m", commitment = "c"))
        assertTrue(screenJson.contains("\"commitment\":\"c\""))

        val analyzeAdapter = moshi.adapter(WorkspaceAnalyzeResponse::class.java)
        val parsedAnalyze = analyzeAdapter.fromJson("""{"ok":true,"mode":"gemini","analysis":"تحلیل سه مرحله‌ای"}""")
        assertEquals("gemini", parsedAnalyze?.mode)

        val notesAdapter = moshi.adapter(WorkspaceNotesResponse::class.java)
        val parsedNotes = notesAdapter.fromJson("""{"ok":true,"notes":[{"id":9,"title":"گام ۱","body":"توضیح"}]}""")
        assertEquals(1, parsedNotes?.notes?.size)

        val relayAdapter = moshi.adapter(RelayMessageDto::class.java)
        val parsedRelay = relayAdapter.fromJson("""{"id":3,"sender_role":"admin","body":"پاسخ تایید"}""")
        assertEquals("admin", parsedRelay?.senderRole)
    }

    @Test
    fun `persian digits, phone candidates, url sanitizer, iso dates, screening stages, and otp hash work correctly`() {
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
        assertTrue(ScreeningStage.Q_GOAL.needsQuestionnaire)
        assertTrue(ScreeningStage.NEEDS_EVIDENCE.needsQuestionnaire)
        assertEquals(ScreeningStage.Q_COMMITMENT, ScreeningStage.fromRaw("q_evidence"))
        assertFalse(ScreeningStage.ADMITTED.needsQuestionnaire)
        assertEquals(6, MedalId.entries.size)
        MedalId.entries.forEach { medal ->
            assertFalse(medal.storyFa.contains("انتظار"))
            assertFalse(medal.storyFa.contains("برنجی"))
            assertFalse(medal.defaultHintFa.contains("انتظار"))
            assertFalse(medal.editionCode.contains(Regex("[A-Z]{3,}")))
        }

        val dirtyToken = "  bot123456789:AAFake_Token-With_Colon\nPart  "
        val telegramUrl = repo.buildTelegramSendMessageUrl(dirtyToken)
        assertEquals(
            "https://api.telegram.org/bot123456789:AAFake_Token-With_ColonPart/sendMessage",
            telegramUrl,
        )

        assertEquals("CSP-21I3TB", repo.deterministicInviteCode("123456719"))
        assertEquals("21I3TB", repo.rawInviteSlug("123456719"))
    }

    @Test
    fun `user preferences repository persists swr snapshots safely without phone pii and clears on signout`() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = UserPreferencesRepository(context)
        prefs.clearSession()

        val state = WaitlistState(
            telegramUserId = "424242",
            phoneNumber = "+989121112233",
            name = "کیانا",
            status = WaitlistStatus.VERIFIED,
            policyAccepted = true,
            policySignature = "کیانا م",
            screeningInvited = true,
            screeningOpen = true,
            mainAppUnlocked = true,
            screeningStage = ScreeningStage.ADMITTED,
            totalScore = 92,
        )
        prefs.saveWaitlistSnapshot(state)
        prefs.saveNotesSnapshot(
            "424242",
            listOf(MemberNoteItem(id = 10L, title = "یادداشت فوری", body = "متن آزمایشی", aiAnalysis = "خلاصه"))
        )
        prefs.saveRelaySnapshot(
            "424242",
            listOf(RelayMessageItem(id = 20L, senderRole = "admin", body = "پیام مدیریت"))
        )

        val cached = prefs.getCachedWaitlistSnapshot("424242")
        assertNotNull(cached)
        assertNull(cached!!.phoneNumber)
        assertEquals("کیانا", cached.name)
        assertEquals(ScreeningStage.ADMITTED, cached.screeningStage)
        assertTrue(cached.mainAppUnlocked)
        assertNull(prefs.getCachedWaitlistSnapshot("999999"))

        val cachedNotes = prefs.getCachedNotesSnapshot("424242")
        assertEquals(1, cachedNotes?.size)
        assertEquals("یادداشت فوری", cachedNotes?.first()?.title)

        val cachedRelay = prefs.getCachedRelaySnapshot("424242")
        assertEquals(1, cachedRelay?.size)
        assertTrue(cachedRelay?.first()?.isFromAdmin == true)

        prefs.clearSession()
        assertNull(prefs.getCachedWaitlistSnapshot("424242"))
        assertNull(prefs.getCachedNotesSnapshot("424242"))
        assertNull(prefs.getCachedRelaySnapshot("424242"))
    }
}
