package com.example.data

import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.PATCH
import retrofit2.http.Query

interface SupabaseApi {

    @GET("rest/v1/casper_members")
    suspend fun getWaitlistUsers(
        @Query("select") select: String = "*",
        @Query("telegram_user_id") telegramUserIdFilter: String? = null,
        @Query("phone_number") phoneNumberFilter: String? = null,
        @Query("or") orFilter: String? = null,
        @Query("status") statusFilter: String? = null,
        @Query("referred_by") referredByFilter: String? = null,
        @Query("verified_at") verifiedAtFilter: String? = null,
        @Query("order") order: String? = null,
        @Query("limit") limit: Int? = null,
        @Header("Prefer") prefer: String? = null,
    ): Response<List<WaitlistRowDto>>

    @PATCH("rest/v1/casper_members")
    suspend fun patchWaitlistOtp(
        @Query("telegram_user_id") telegramUserIdFilter: String,
        @Body patch: WaitlistOtpPatchDto,
        @Header("Prefer") prefer: String = "return=representation",
    ): Response<List<WaitlistRowDto>>

    @PATCH("rest/v1/casper_members")
    suspend fun patchWaitlistVerified(
        @Query("telegram_user_id") telegramUserIdFilter: String,
        @Body patch: WaitlistVerifyPatchDto,
        @Header("Prefer") prefer: String = "return=representation",
    ): Response<List<WaitlistRowDto>>

    @PATCH("rest/v1/casper_members")
    suspend fun patchWaitlistInvite(
        @Query("telegram_user_id") telegramUserIdFilter: String,
        @Body patch: WaitlistInvitePatchDto,
        @Header("Prefer") prefer: String = "return=representation",
    ): Response<List<WaitlistRowDto>>

    @PATCH("rest/v1/casper_members")
    suspend fun patchWaitlistPolicy(
        @Query("telegram_user_id") telegramUserIdFilter: String,
        @Body patch: WaitlistPolicyPatchDto,
        @Header("Prefer") prefer: String = "return=representation",
    ): Response<List<WaitlistRowDto>>

    @PATCH("rest/v1/casper_members")
    suspend fun eraseWaitlistUser(
        @Query("telegram_user_id") telegramUserIdFilter: String,
        @Body patch: WaitlistErasePatchDto,
        @Header("Prefer") prefer: String = "return=representation",
    ): Response<List<WaitlistRowDto>>
}
