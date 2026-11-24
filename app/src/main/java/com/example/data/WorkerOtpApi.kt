package com.example.data

import com.squareup.moshi.Json
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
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

    @POST("api/optout")
    suspend fun optOut(@Header("Authorization") authorization: String): Response<CasperWorkerOptOutResponse>
}
