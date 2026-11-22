package com.example.data

import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.POST

@JsonClass(generateAdapter = true)
data class OtpSendRequest(
    @Json(name = "phone") val phone: String,
)

@JsonClass(generateAdapter = true)
data class OtpSendResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "sent") val sent: Boolean = false,
    @Json(name = "success") val success: Boolean = false,
    @Json(name = "status") val status: String? = null,
    @Json(name = "expires_in") val expiresInSec: Int = 180,
    @Json(name = "bot_username") val botUsername: String? = null,
    @Json(name = "message") val message: String? = null,
    @Json(name = "error") val error: String? = null,
) {
    val isSucceeded: Boolean
        get() = ok || sent || success || status.equals("sent", ignoreCase = true) || status.equals("ok", ignoreCase = true)
}

@JsonClass(generateAdapter = true)
data class OtpVerifyRequest(
    @Json(name = "phone") val phone: String,
    @Json(name = "code") val code: String,
)

@JsonClass(generateAdapter = true)
data class OtpVerifyResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "verified") val verified: Boolean = false,
    @Json(name = "success") val success: Boolean = false,
    @Json(name = "status") val status: String? = null,
    @Json(name = "telegram_user_id") val telegramUserId: String? = null,
    @Json(name = "name") val name: String? = null,
    @Json(name = "message") val message: String? = null,
    @Json(name = "error") val error: String? = null,
) {
    val isSucceeded: Boolean
        get() = ok || verified || success || status.equals("verified", ignoreCase = true) || status.equals("ok", ignoreCase = true)
}

interface WorkerOtpApi {
    @POST("api/otp/send")
    suspend fun sendOtp(@Body body: OtpSendRequest): Response<OtpSendResponse>

    @POST("api/otp/verify")
    suspend fun verifyOtp(@Body body: OtpVerifyRequest): Response<OtpVerifyResponse>
}
