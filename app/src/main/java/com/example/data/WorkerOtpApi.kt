package com.example.data

import com.squareup.moshi.Json
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

data class OtpSendRequest(
    @Json(name = "phone") val phone: String,
)

data class OtpSendResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "sent") val sent: Boolean = false,
    @Json(name = "success") val success: Boolean = false,
    @Json(name = "status") val status: String? = null,
    @Json(name = "expires_in") val expiresInSec: Int = 180,
    @Json(name = "bot_username") val botUsername: String? = null,
    @Json(name = "channel_required") val channelRequired: Boolean = false,
    @Json(name = "channel_handle") val channelHandle: String? = null,
    @Json(name = "channel_url") val channelUrl: String? = null,
    @Json(name = "message") val message: String? = null,
    @Json(name = "error") val error: String? = null,
) {
    val isSucceeded: Boolean
        get() = ok || sent || success || status.equals("sent", ignoreCase = true) || status.equals("ok", ignoreCase = true)
}

data class OtpVerifyRequest(
    @Json(name = "phone") val phone: String,
    @Json(name = "code") val code: String,
)

data class OtpVerifyResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "verified") val verified: Boolean = false,
    @Json(name = "success") val success: Boolean = false,
    @Json(name = "status") val status: String? = null,
    @Json(name = "telegram_user_id") val telegramUserId: String? = null,
    @Json(name = "session_token") val sessionToken: String? = null,
    @Json(name = "name") val name: String? = null,
    @Json(name = "message") val message: String? = null,
    @Json(name = "error") val error: String? = null,
) {
    val isSucceeded: Boolean
        get() = ok || verified || success || status.equals("verified", ignoreCase = true) || status.equals("ok", ignoreCase = true)
}

data class WorkerMedalDto(
    @Json(name = "id") val id: String,
    @Json(name = "unlocked") val unlocked: Boolean = false,
    @Json(name = "hint") val hint: String? = null,
)

data class ScreeningAnswersDto(
    @Json(name = "goal") val goal: String? = null,
    @Json(name = "motivation") val motivation: String? = null,
    @Json(name = "evidence") val evidence: String? = null,
    @Json(name = "commitment") val commitment: String? = null,
)

data class CasperWorkerWaitlistResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "channel_required") val channelRequired: Boolean = false,
    @Json(name = "channel_handle") val channelHandle: String? = null,
    @Json(name = "channel_url") val channelUrl: String? = null,
    @Json(name = "telegram_user_id") val telegramUserId: String? = null,
    @Json(name = "phone_number") val phoneNumber: String? = null,
    @Json(name = "name") val name: String? = null,
    @Json(name = "username") val username: String? = null,
    @Json(name = "status") val status: String? = null,
    @Json(name = "is_admin") val isAdmin: Boolean = false,
    @Json(name = "release_mode") val releaseMode: String? = null,
    @Json(name = "daily_cap") val dailyCap: Int = 3,
    @Json(name = "app_access_granted") val appAccessGranted: Boolean = false,
    @Json(name = "main_app_unlocked") val mainAppUnlocked: Boolean = false,
    @Json(name = "policy_version") val policyVersion: String? = null,
    @Json(name = "policy_required_version") val policyRequiredVersion: String = "2026-11",
    @Json(name = "policy_accepted") val policyAccepted: Boolean = false,
    @Json(name = "policy_accepted_at") val policyAcceptedAt: String? = null,
    @Json(name = "policy_signature") val policySignature: String? = null,
    @Json(name = "intake_phase") val intakePhase: String? = null,
    @Json(name = "screening_invited") val screeningInvited: Boolean = false,
    @Json(name = "screening_open") val screeningOpen: Boolean = false,
    @Json(name = "screening_stage") val screeningStage: String? = null,
    @Json(name = "screening_answers") val screeningAnswers: ScreeningAnswersDto? = null,
    @Json(name = "signal_score") val signalScore: Int = 0,
    @Json(name = "ai_score") val aiScore: Int? = null,
    @Json(name = "ai_verdict") val aiVerdict: String? = null,
    @Json(name = "ai_summary") val aiSummary: String? = null,
    @Json(name = "total_score") val totalScore: Int = 0,
    @Json(name = "admin_note") val adminNote: String? = null,
    @Json(name = "admitted_at") val admittedAt: String? = null,
    @Json(name = "position") val position: Int = 0,
    @Json(name = "total_verified") val totalVerified: Int = 0,
    @Json(name = "referrals") val referrals: Int = 0,
    @Json(name = "next_milestone") val nextMilestone: Int? = null,
    @Json(name = "joined_iso") val joinedIso: String? = null,
    @Json(name = "invite_revealed") val inviteRevealed: Boolean = false,
    @Json(name = "invite_code") val inviteCode: String? = null,
    @Json(name = "invite_link") val inviteLink: String? = null,
    @Json(name = "site_url") val siteUrl: String? = null,
    @Json(name = "app_url") val appUrl: String? = null,
    @Json(name = "medals") val medals: List<WorkerMedalDto>? = null,
    @Json(name = "error") val error: String? = null,
)

data class PolicySignRequest(
    @Json(name = "agreed") val agreed: Boolean,
    @Json(name = "signature") val signature: String,
)

data class ScreeningSubmitRequest(
    @Json(name = "goal") val goal: String,
    @Json(name = "motivation") val motivation: String,
    @Json(name = "evidence") val evidence: String = "",
    @Json(name = "commitment") val commitment: String,
)

data class MemberNoteDto(
    @Json(name = "id") val id: Long = 0,
    @Json(name = "title") val title: String = "",
    @Json(name = "body") val body: String = "",
    @Json(name = "ai_analysis") val aiAnalysis: String? = null,
    @Json(name = "created_at") val createdAt: String? = null,
    @Json(name = "updated_at") val updatedAt: String? = null,
)

data class WorkspaceNotesResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "notes") val notes: List<MemberNoteDto> = emptyList(),
    @Json(name = "error") val error: String? = null,
)

data class WorkspaceNoteCreateRequest(
    @Json(name = "title") val title: String,
    @Json(name = "body") val body: String,
    @Json(name = "ai_analysis") val aiAnalysis: String? = null,
)

data class WorkspaceNoteCreateResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "note") val note: MemberNoteDto? = null,
    @Json(name = "error") val error: String? = null,
)

data class WorkspaceAnalyzeRequest(
    @Json(name = "text") val text: String,
)

data class WorkspaceAnalyzeResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "mode") val mode: String? = null,
    @Json(name = "analysis") val analysis: String? = null,
    @Json(name = "error") val error: String? = null,
)

data class RelayMessageDto(
    @Json(name = "id") val id: Long = 0,
    @Json(name = "sender_role") val senderRole: String = "member",
    @Json(name = "body") val body: String = "",
    @Json(name = "created_at") val createdAt: String? = null,
)

data class WorkspaceRelayResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "messages") val messages: List<RelayMessageDto> = emptyList(),
    @Json(name = "error") val error: String? = null,
)

data class WorkspaceRelaySendRequest(
    @Json(name = "body") val body: String,
)

data class WorkspaceRelaySendResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "message") val message: RelayMessageDto? = null,
    @Json(name = "error") val error: String? = null,
)

data class CasperWorkerOptOutResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "status") val status: String? = null,
    @Json(name = "message") val message: String? = null,
    @Json(name = "error") val error: String? = null,
)

interface WorkerOtpApi {
    @POST("api/otp/send")
    suspend fun sendOtp(@Body body: OtpSendRequest): Response<OtpSendResponse>

    @POST("api/otp/verify")
    suspend fun verifyOtp(@Body body: OtpVerifyRequest): Response<OtpVerifyResponse>

    @GET("api/waitlist")
    suspend fun getWaitlist(
        @Header("Authorization") authorization: String,
        @Query("check") check: String? = null,
    ): Response<CasperWorkerWaitlistResponse>

    @POST("api/invite")
    suspend fun revealInvite(@Header("Authorization") authorization: String): Response<CasperWorkerWaitlistResponse>

    @POST("api/policy/sign")
    suspend fun signPolicy(
        @Header("Authorization") authorization: String,
        @Body body: PolicySignRequest,
    ): Response<CasperWorkerWaitlistResponse>

    @POST("api/screening/submit")
    suspend fun submitScreening(
        @Header("Authorization") authorization: String,
        @Body body: ScreeningSubmitRequest,
    ): Response<CasperWorkerWaitlistResponse>

    @GET("api/workspace/notes")
    suspend fun getWorkspaceNotes(
        @Header("Authorization") authorization: String,
    ): Response<WorkspaceNotesResponse>

    @POST("api/workspace/notes")
    suspend fun createWorkspaceNote(
        @Header("Authorization") authorization: String,
        @Body body: WorkspaceNoteCreateRequest,
    ): Response<WorkspaceNoteCreateResponse>

    @DELETE("api/workspace/notes/{id}")
    suspend fun deleteWorkspaceNote(
        @Header("Authorization") authorization: String,
        @Path("id") noteId: Long,
    ): Response<CasperWorkerOptOutResponse>

    @POST("api/workspace/analyze")
    suspend fun analyzeWorkspaceBrief(
        @Header("Authorization") authorization: String,
        @Body body: WorkspaceAnalyzeRequest,
    ): Response<WorkspaceAnalyzeResponse>

    @GET("api/workspace/relay")
    suspend fun getWorkspaceRelay(
        @Header("Authorization") authorization: String,
    ): Response<WorkspaceRelayResponse>

    @POST("api/workspace/relay")
    suspend fun sendWorkspaceRelay(
        @Header("Authorization") authorization: String,
        @Body body: WorkspaceRelaySendRequest,
    ): Response<WorkspaceRelaySendResponse>

    @POST("api/admin/self-test")
    suspend fun adminSelfTest(
        @Header("Authorization") authorization: String,
        @Body body: Map<String, String> = emptyMap(),
    ): Response<CasperWorkerWaitlistResponse>

    @POST("api/optout")
    suspend fun optOut(@Header("Authorization") authorization: String): Response<CasperWorkerOptOutResponse>
}
