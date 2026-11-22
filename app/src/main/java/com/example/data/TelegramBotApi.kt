package com.example.data

import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.POST
import retrofit2.http.Url

@JsonClass(generateAdapter = true)
data class TelegramSendMessageRequest(
    @Json(name = "chat_id") val chatId: String,
    @Json(name = "text") val text: String,
    @Json(name = "parse_mode") val parseMode: String = "HTML",
)

@JsonClass(generateAdapter = true)
data class TelegramSendMessageResponse(
    @Json(name = "ok") val ok: Boolean = false,
    @Json(name = "description") val description: String? = null,
    @Json(name = "error_code") val errorCode: Int? = null,
)

interface TelegramBotApi {
    @POST
    suspend fun sendMessage(
        @Url fullUrl: String,
        @Body body: TelegramSendMessageRequest,
    ): Response<TelegramSendMessageResponse>
}
