package com.example.data

import com.example.BuildConfig
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

data class OtpDispatchResult(
    val normalizedPhone: String,
    val expiresInSec: Int,
    val botUsername: String,
    val message: String,
)

class CasperRepository(
    private val prefs: UserPreferencesRepository,
) {
    private val moshi: Moshi = Moshi.Builder()
        .addLast(KotlinJsonAdapterFactory())
        .build()

    private val sendErrorAdapter = moshi.adapter(OtpSendResponse::class.java)
    private val verifyErrorAdapter = moshi.adapter(OtpVerifyResponse::class.java)
    private val secureRandom = SecureRandom()

    @Volatile
    private var lastOtpDispatchedViaWorker: Boolean = false

    private val supabaseUrl: String
        get() = sanitizeOriginUrl(BuildConfig.SUPABASE_URL)

    private val supabaseKey: String
        get() = cleanSecret(BuildConfig.SUPABASE_KEY).replace(Regex("\\s+"), "")

    val workerUrl: String
        get() = sanitizeOriginUrl(BuildConfig.CASPER_WORKER_URL)

    val botUsername: String
        get() = cleanSecret(BuildConfig.CASPER_BOT_USERNAME).removePrefix("@").ifBlank { "CasperBot" }

    private val telegramBotToken: String
        get() = normalizeBotToken(BuildConfig.TELEGRAM_BOT_TOKEN)

    fun normalizeBotToken(raw: String?): String =
        cleanSecret(raw)
            .replace(Regex("\\s+"), "")
            .removePrefix("https://api.telegram.org/")
            .removePrefix("http://api.telegram.org/")
            .trimStart('/')
            .let { if (it.startsWith("bot") && it.drop(3).firstOrNull()?.isDigit() == true) it.drop(3) else it }

    fun buildTelegramSendMessageUrl(rawToken: String = telegramBotToken): String =
        "https://api.telegram.org/bot${normalizeBotToken(rawToken)}/sendMessage"

    fun isSupabaseConfigured(): Boolean {
        val url = supabaseUrl
        val key = supabaseKey
        return url.startsWith("https://") &&
            !url.contains("your-project.supabase.co") &&
            key.isNotBlank() &&
            !key.contains("your_supabase_secret")
    }

    fun isWorkerConfigured(): Boolean {
        val url = workerUrl
        return url.startsWith("https://") && !url.contains("your-casper-worker.workers.dev")
    }

    fun isBotTokenConfigured(): Boolean {
        val tok = telegramBotToken
        return tok.isNotBlank() &&
            !tok.contains("your_telegram_bot_token") &&
            tok.contains(":")
    }

    fun getConnectionStatus(): ConnectionConfigStatus {
        return ConnectionConfigStatus(
            supabaseConfigured = isSupabaseConfigured(),
            workerConfigured = isWorkerConfigured(),
            botTokenConfigured = isBotTokenConfigured(),
            botUsername = botUsername,
            supabaseHost = safeHost(supabaseUrl).takeIf { isSupabaseConfigured() },
            workerHost = safeHost(workerUrl).takeIf { isWorkerConfigured() },
        )
    }

    private val sharedClient: OkHttpClient by lazy {
        val logger = HttpLoggingInterceptor { message ->
            android.util.Log.d("CasperHttp", message.replace(Regex("bot[0-9]+:[A-Za-z0-9_-]+"), "bot***"))
        }.apply {
            level = HttpLoggingInterceptor.Level.BASIC
        }
        OkHttpClient.Builder()
            .addInterceptor { chain ->
                chain.proceed(
                    chain.request().newBuilder()
                        .header("User-Agent", "CasperWaitlistAndroid/1.0")
                        .header("Accept", "application/json")
                        .build()
                )
            }
            .addInterceptor(logger)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    private val supabaseApi: SupabaseApi? by lazy {
        if (!isSupabaseConfigured()) return@lazy null
        val authInterceptor = Interceptor { chain ->
            val key = supabaseKey
            val builder = chain.request().newBuilder()
                .header("apikey", key)
                .header("Content-Type", "application/json")
            if (!key.startsWith("sb_secret_")) {
                builder.header("Authorization", "Bearer $key")
            }
            chain.proceed(builder.build())
        }
        val client = sharedClient.newBuilder()
            .addInterceptor(authInterceptor)
            .build()

        runCatching {
            Retrofit.Builder()
                .baseUrl("$supabaseUrl/")
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create(moshi))
                .build()
                .create(SupabaseApi::class.java)
        }.getOrNull()
    }

    private val workerOtpApi: WorkerOtpApi? by lazy {
        if (!isWorkerConfigured()) return@lazy null
        val client = sharedClient.newBuilder()
            .addInterceptor { chain ->
                chain.proceed(
                    chain.request().newBuilder()
                        .header("Content-Type", "application/json")
                        .build()
                )
            }
            .build()

        runCatching {
            Retrofit.Builder()
                .baseUrl("$workerUrl/")
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create(moshi))
                .build()
                .create(WorkerOtpApi::class.java)
        }.getOrNull()
    }

    private val telegramBotApi: TelegramBotApi by lazy {
        Retrofit.Builder()
            .baseUrl("https://api.telegram.org/")
            .client(sharedClient)
            .addConverterFactory(MoshiConverterFactory.create(moshi))
            .build()
            .create(TelegramBotApi::class.java)
    }

    private fun requireSupabase(): SupabaseApi =
        supabaseApi ?: throw IllegalStateException("کلیدهای SUPABASE_URL و SUPABASE_KEY در Secrets تنظیم نشده‌اند.")

    // ---------------- Telegram Bot OTP (Worker Primary + Supabase/BotAPI Fallback) ----------------

    suspend fun sendTelegramOtp(rawPhone: String): Result<OtpDispatchResult> = withContext(Dispatchers.IO) {
        runCatching {
            val normalized = normalizePhone(rawPhone)
                ?: throw IllegalArgumentException("شماره موبایل معتبر نیست (مثال: 09123456789)")

            val canDirectFallback = isSupabaseConfigured() && isBotTokenConfigured()
            val worker = workerOtpApi

            if (worker != null) {
                val workerAttempt = runCatching { worker.sendOtp(OtpSendRequest(phone = normalized)) }
                val response = workerAttempt.getOrNull()
                if (response != null) {
                    val body = response.body()
                    if (response.isSuccessful && body?.isSucceeded == true) {
                        lastOtpDispatchedViaWorker = true
                        return@runCatching OtpDispatchResult(
                            normalizedPhone = normalized,
                            expiresInSec = body.expiresInSec.coerceIn(30, 600),
                            botUsername = body.botUsername?.removePrefix("@")?.ifBlank { botUsername } ?: botUsername,
                            message = body.message ?: "کد تایید به تلگرام شما ارسال شد.",
                        )
                    }
                    val code = response.code()
                    val errJson = safeErrorJson(response.errorBody()?.string())
                    val parsedErr = errJson?.let { runCatching { sendErrorAdapter.fromJson(it)?.error }.getOrNull() }
                    val explicitWorkerBusinessReject = code == 400 || code == 429

                    // Fall back whenever Worker OTP route is missing/protected (401/403/404/405/500/502/200-non-json)
                    if (canDirectFallback && !explicitWorkerBusinessReject) {
                        return@runCatching sendOtpDirectlyViaSupabaseAndBot(normalized)
                    }

                    val workerErrorText = body?.error?.takeIf { it.isNotBlank() }
                    val diagnostic = when {
                        !parsedErr.isNullOrBlank() -> parsedErr
                        workerErrorText != null -> workerErrorText
                        code in listOf(401, 403, 404, 405, 501) ->
                            "مسیر /api/otp/send روی Worker در دسترس نیست (کد ${code.toPersianDigits()}). برای ارسال مستقیم توسط ربات، TELEGRAM_BOT_TOKEN را در Secrets وارد کنید."
                        else ->
                            "خطا در پاسخ سرور Worker (کد ${code.toPersianDigits()}). اگر از ربات مستقیم استفاده می‌کنید TELEGRAM_BOT_TOKEN را در Secrets اضافه کنید."
                    }
                    throw IllegalStateException(diagnostic)
                } else {
                    if (canDirectFallback) {
                        return@runCatching sendOtpDirectlyViaSupabaseAndBot(normalized)
                    }
                    throw IllegalStateException(
                        "پاسخ معتبر از Worker دریافت نشد. آدرس CASPER_WORKER_URL را بررسی کنید یا TELEGRAM_BOT_TOKEN را در Secrets وارد کنید."
                    )
                }
            }

            if (!canDirectFallback) {
                val missing = buildList {
                    if (!isSupabaseConfigured()) add("SUPABASE_URL و SUPABASE_KEY")
                    if (!isWorkerConfigured() && !isBotTokenConfigured()) add("CASPER_WORKER_URL یا TELEGRAM_BOT_TOKEN")
                }.joinToString(" و ")
                throw IllegalStateException(
                    "اتصال کامل نیست. لطفاً مقادیر $missing را در بخش Secrets تنظیم کنید."
                )
            }

            sendOtpDirectlyViaSupabaseAndBot(normalized)
        }
    }

    private suspend fun sendOtpDirectlyViaSupabaseAndBot(normalizedPhone: String): OtpDispatchResult {
        val service = requireSupabase()
        val userRow = findUserByPhone(service, normalizedPhone)
            ?: throw IllegalStateException(
                "این شماره هنوز در ربات تلگرام ثبت نشده. ابتدا دکمه «شروع ربات تلگرام» را بزنید و شماره‌تان را در ربات ثبت کنید."
            )

        if (WaitlistStatus.fromRaw(userRow.status) == WaitlistStatus.DECLINED) {
            throw IllegalStateException(
                "عضویت این شماره قبلاً لغو شده است. برای شروع دوباره، ربات تلگرام را باز کنید و /start بزنید."
            )
        }

        val otpCode = (100_000 + secureRandom.nextInt(900_000)).toString()
        val otpHash = hashOtp(userRow.telegramUserId, otpCode)
        val nowMs = System.currentTimeMillis()
        val expiresIso = formatIsoUtc(nowMs + 180_000L)

        val patchRes = service.patchWaitlistOtp(
            telegramUserIdFilter = "eq.${userRow.telegramUserId}",
            patch = WaitlistOtpPatchDto(
                otpHash = otpHash,
                otpExpiresAt = expiresIso,
                attempts = 0,
                updatedAt = formatIsoUtc(nowMs),
            ),
        )
        if (!patchRes.isSuccessful) {
            throw IllegalStateException("خطا در ذخیره کد در دیتابیس (${patchRes.code().toPersianDigits()})")
        }

        val messageText = buildString {
            append("🔐 <b>کد ورود به لیست انتظار کاسپیر</b>\n\n")
            append("کد تایید شما: <code>$otpCode</code>\n")
            append("⏳ این کد تا ۳ دقیقه معتبر است.")
        }

        val tgRes = telegramBotApi.sendMessage(
            fullUrl = buildTelegramSendMessageUrl(),
            body = TelegramSendMessageRequest(
                chatId = userRow.telegramUserId,
                text = messageText,
            ),
        )
        val tgBody = tgRes.body()
        if (!tgRes.isSuccessful || tgBody?.ok != true) {
            val desc = tgBody?.description.orEmpty()
            val friendly = when {
                tgRes.code() == 401 || tgRes.code() == 404 ->
                    "توکن ربات تلگرام (TELEGRAM_BOT_TOKEN) معتبر نیست."
                desc.contains("chat not found", ignoreCase = true) || desc.contains("blocked", ignoreCase = true) ->
                    "ربات هنوز در تلگرام شما استارت نشده یا مسدود است. ابتدا ربات را در تلگرام باز و Start کنید."
                else -> "ارسال پیام توسط ربات تلگرام ناموفق بود (${tgRes.code().toPersianDigits()})."
            }
            throw IllegalStateException(friendly)
        }

        lastOtpDispatchedViaWorker = false
        return OtpDispatchResult(
            normalizedPhone = normalizedPhone,
            expiresInSec = 180,
            botUsername = botUsername,
            message = "کد ۶ رقمی توسط ربات به تلگرام شما پیام شد ✨",
        )
    }

    suspend fun verifyTelegramOtp(
        normalizedPhone: String,
        rawCode: String,
    ): Result<WaitlistState> = withContext(Dispatchers.IO) {
        runCatching {
            val cleanCode = rawCode.toAsciiDigits().filter { it.isDigit() }
            require(cleanCode.length == 6) { "کد تایید باید ۶ رقم باشد." }

            val canDirectFallback = isSupabaseConfigured()
            val worker = workerOtpApi

            if (lastOtpDispatchedViaWorker && worker != null) {
                val workerAttempt = runCatching {
                    worker.verifyOtp(OtpVerifyRequest(phone = normalizedPhone, code = cleanCode))
                }
                val response = workerAttempt.getOrNull()
                if (response != null) {
                    val body = response.body()
                    if (response.isSuccessful && body?.isSucceeded == true) {
                        val resolvedId = body.telegramUserId?.trim()?.takeIf { it.isNotEmpty() }
                            ?: supabaseApi?.let { findUserByPhone(it, normalizedPhone)?.telegramUserId }
                            ?: throw IllegalStateException("شناسه کاربری در جدول maz_waitlist پیدا نشد.")
                        prefs.saveSession(telegramUserId = resolvedId, phoneNumber = normalizedPhone)
                        return@runCatching if (isSupabaseConfigured()) {
                            loadWaitlistState(resolvedId, normalizedPhone).getOrThrow()
                        } else {
                            fallbackWaitlistState(resolvedId, normalizedPhone, body.name)
                        }
                    }
                    val code = response.code()
                    val shouldFallback = (code !in listOf(400, 429)) && canDirectFallback
                    if (!shouldFallback) {
                        val errJson = safeErrorJson(response.errorBody()?.string())
                        val parsedErr = errJson?.let { runCatching { verifyErrorAdapter.fromJson(it)?.error }.getOrNull() }
                        throw IllegalStateException(parsedErr ?: body?.error ?: "کد واردشده نادرست یا منقضی شده است.")
                    }
                } else if (!canDirectFallback) {
                    throw IllegalStateException("خطا در برقراری ارتباط برای بررسی کد.")
                }
            }

            verifyOtpDirectlyAgainstSupabase(normalizedPhone, cleanCode)
        }
    }

    private suspend fun verifyOtpDirectlyAgainstSupabase(
        normalizedPhone: String,
        cleanCode: String,
    ): WaitlistState {
        val service = requireSupabase()
        val row = findUserByPhone(service, normalizedPhone)
            ?: throw IllegalStateException("کاربری با این شماره در لیست انتظار پیدا نشد.")

        val storedHash = row.otpHash
        val expiresRaw = row.otpExpiresAt
        if (storedHash.isNullOrBlank() || expiresRaw.isNullOrBlank()) {
            throw IllegalStateException("کد فعالی برای این شماره وجود ندارد. لطفاً دوباره درخواست کد بدهید.")
        }

        val currentAttempts = row.attempts ?: 0
        if (currentAttempts >= 5) {
            throw IllegalStateException("تعداد تلاش‌های اشتباه زیاد بوده است. لطفاً یک کد جدید دریافت کنید.")
        }

        val expiresMs = parseIsoMillis(expiresRaw)
        if (expiresMs == null || expiresMs < System.currentTimeMillis()) {
            throw IllegalStateException("کد تایید منقضی شده است. لطفاً دکمه ارسال مجدد را بزنید.")
        }

        val expectedHash = hashOtp(row.telegramUserId, cleanCode)
        val matched = MessageDigest.isEqual(
            expectedHash.toByteArray(Charsets.UTF_8),
            storedHash.toByteArray(Charsets.UTF_8),
        )
        if (!matched) {
            service.patchWaitlistOtp(
                telegramUserIdFilter = "eq.${row.telegramUserId}",
                patch = WaitlistOtpPatchDto(
                    otpHash = storedHash,
                    otpExpiresAt = expiresRaw,
                    attempts = currentAttempts + 1,
                    updatedAt = nowIso(),
                ),
            )
            throw IllegalStateException("کد ۶ رقمی نادرست است.")
        }

        val now = nowIso()
        val verifyRes = service.patchWaitlistVerified(
            telegramUserIdFilter = "eq.${row.telegramUserId}",
            patch = WaitlistVerifyPatchDto(
                status = "verified",
                consentAt = row.consentAt ?: now,
                verifiedAt = row.verifiedAt ?: now,
                updatedAt = now,
            ),
        )
        if (!verifyRes.isSuccessful) {
            throw IllegalStateException("خطا در تایید نهایی عضویت (${verifyRes.code().toPersianDigits()})")
        }

        prefs.saveSession(telegramUserId = row.telegramUserId, phoneNumber = normalizedPhone)
        return loadWaitlistState(row.telegramUserId, normalizedPhone).getOrThrow()
    }

    private suspend fun findUserByPhone(service: SupabaseApi, normalizedPhone: String): WaitlistRowDto? {
        val candidates = phoneCandidates(normalizedPhone)
        val orFilter = candidates.joinToString(",", prefix = "(", postfix = ")") { "phone_number.eq.$it" }
        val res = service.getWaitlistUsers(
            select = "*",
            orFilter = orFilter,
            order = "updated_at.desc",
            limit = 1,
        )
        if (!res.isSuccessful) {
            val codeFa = res.code().toPersianDigits()
            throw IllegalStateException(
                if (res.code() == 401 || res.code() == 403) {
                    "کلید SUPABASE_KEY دسترسی خواندن جدول maz_waitlist را ندارد ($codeFa)."
                } else {
                    "خطا در دسترسی به جدول لیست انتظار ($codeFa)"
                }
            )
        }
        return res.body()?.firstOrNull()
    }

    // ---------------- Waitlist State & Actions ----------------

    suspend fun loadWaitlistState(
        telegramUserId: String,
        cachedPhone: String? = null,
    ): Result<WaitlistState> = withContext(Dispatchers.IO) {
        runCatching {
            val cleanId = telegramUserId.trim()
            require(cleanId.isNotEmpty()) { "شناسه کاربر نامعتبر است." }
            val service = requireSupabase()
            val userRes = service.getWaitlistUsers(
                select = "*",
                telegramUserIdFilter = "eq.$cleanId",
                limit = 1,
            )
            if (!userRes.isSuccessful) {
                throw IllegalStateException("خطا در خواندن اطلاعات لیست انتظار (${userRes.code().toPersianDigits()})")
            }
            val row = userRes.body()?.firstOrNull()
            val status = WaitlistStatus.fromRaw(row?.status)
            val revealed = prefs.isInviteRevealed(cleanId)
            val code = deterministicInviteCode(cleanId)
            val link = "https://t.me/$botUsername?start=ref_$cleanId"
            val site = workerUrl.takeIf { isWorkerConfigured() }
            val phone = row?.phoneNumber ?: cachedPhone

            if (row != null && status == WaitlistStatus.VERIFIED) {
                val mine = row.verifiedAt ?: row.updatedAt ?: nowIso()
                coroutineScope {
                    val posDeferred = async {
                        countRows(
                            service.getWaitlistUsers(
                                select = "telegram_user_id",
                                statusFilter = "eq.verified",
                                verifiedAtFilter = "lte.$mine",
                                limit = 1,
                                prefer = "count=exact",
                            )
                        )
                    }
                    val totalDeferred = async {
                        countRows(
                            service.getWaitlistUsers(
                                select = "telegram_user_id",
                                statusFilter = "eq.verified",
                                limit = 1,
                                prefer = "count=exact",
                            )
                        )
                    }
                    val refDeferred = async {
                        countRows(
                            service.getWaitlistUsers(
                                select = "telegram_user_id",
                                statusFilter = "eq.verified",
                                referredByFilter = "eq.$cleanId",
                                limit = 1,
                                prefer = "count=exact",
                            )
                        )
                    }
                    val pos = posDeferred.await().coerceAtLeast(1)
                    val total = totalDeferred.await().coerceAtLeast(pos)
                    val refs = refDeferred.await().coerceAtLeast(0)
                    val nextMilestone = listOf(1, 5, 10).firstOrNull { it > refs }

                    WaitlistState(
                        telegramUserId = cleanId,
                        phoneNumber = phone,
                        name = row.firstName?.trim()?.ifBlank { "دوست عزیز" } ?: "دوست عزیز",
                        username = row.username,
                        status = status,
                        position = pos,
                        totalVerified = total,
                        referrals = refs,
                        nextMilestone = nextMilestone,
                        joinedIso = row.verifiedAt ?: row.createdAt,
                        inviteRevealed = revealed,
                        inviteCode = code,
                        inviteLink = link,
                        siteUrl = site,
                        medals = buildMedals(status, pos, refs, revealed),
                    )
                }
            } else {
                WaitlistState(
                    telegramUserId = cleanId,
                    phoneNumber = phone,
                    name = row?.firstName?.trim()?.ifBlank { "دوست عزیز" } ?: "دوست عزیز",
                    username = row?.username,
                    status = status,
                    inviteRevealed = revealed,
                    inviteCode = code,
                    inviteLink = link,
                    siteUrl = site,
                    medals = buildMedals(status, 0, 0, revealed),
                )
            }
        }
    }

    suspend fun revealInviteCode(telegramUserId: String, phone: String?): Result<WaitlistState> =
        withContext(Dispatchers.IO) {
            runCatching {
                val cleanId = telegramUserId.trim()
                prefs.markInviteRevealed(cleanId)
                loadWaitlistState(cleanId, phone).getOrThrow()
            }
        }

    suspend fun optOutUser(telegramUserId: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val cleanId = telegramUserId.trim()
            val service = requireSupabase()
            val res = service.eraseWaitlistUser(
                telegramUserIdFilter = "eq.$cleanId",
                patch = WaitlistErasePatchDto(updatedAt = nowIso()),
            )
            if (!res.isSuccessful) {
                throw IllegalStateException("خطا در انصراف از لیست انتظار (${res.code().toPersianDigits()})")
            }
            prefs.clearSession()
            Unit
        }
    }

    suspend fun signOut() {
        prefs.clearSession()
    }

    // ---------------- Helpers ----------------

    private suspend fun fallbackWaitlistState(
        telegramUserId: String,
        phone: String,
        name: String?,
    ): WaitlistState {
        val revealed = prefs.isInviteRevealed(telegramUserId)
        return WaitlistState(
            telegramUserId = telegramUserId,
            phoneNumber = phone,
            name = name?.trim()?.ifBlank { "دوست عزیز" } ?: "دوست عزیز",
            status = WaitlistStatus.VERIFIED,
            position = 1,
            totalVerified = 1,
            referrals = 0,
            inviteRevealed = revealed,
            inviteCode = deterministicInviteCode(telegramUserId),
            inviteLink = "https://t.me/$botUsername?start=ref_$telegramUserId",
            siteUrl = workerUrl.takeIf { isWorkerConfigured() },
            medals = buildMedals(WaitlistStatus.VERIFIED, 1, 0, revealed),
        )
    }

    private fun buildMedals(
        status: WaitlistStatus,
        position: Int,
        referrals: Int,
        inviteRevealed: Boolean,
    ): List<MedalInfo> {
        val isVerified = status == WaitlistStatus.VERIFIED
        return listOf(
            MedalInfo(
                id = MedalId.MEMBER,
                unlocked = isVerified,
                hintFa = MedalId.MEMBER.defaultHintFa,
            ),
            MedalInfo(
                id = MedalId.PIONEER,
                unlocked = isVerified && position in 1..100,
                hintFa = MedalId.PIONEER.defaultHintFa,
            ),
            MedalInfo(
                id = MedalId.EXPLORER,
                unlocked = isVerified && inviteRevealed,
                hintFa = MedalId.EXPLORER.defaultHintFa,
            ),
            MedalInfo(
                id = MedalId.COMPANION,
                unlocked = isVerified && referrals >= 1,
                hintFa = MedalId.COMPANION.defaultHintFa,
            ),
            MedalInfo(
                id = MedalId.BRIGHT,
                unlocked = isVerified && referrals >= 5,
                hintFa = if (referrals in 1..4) "${(5 - referrals).toPersianDigits()} دوستِ دیگه" else MedalId.BRIGHT.defaultHintFa,
            ),
            MedalInfo(
                id = MedalId.STAR,
                unlocked = isVerified && referrals >= 10,
                hintFa = if (referrals in 1..9) "${(10 - referrals).toPersianDigits()} دوستِ دیگه" else MedalId.STAR.defaultHintFa,
            ),
        )
    }

    private suspend fun countRows(res: Response<List<WaitlistRowDto>>): Int {
        if (!res.isSuccessful) return 0
        return parseContentRangeTotal(res.headers()["Content-Range"]) ?: (res.body()?.size ?: 0)
    }

    private fun parseContentRangeTotal(header: String?): Int? {
        if (header.isNullOrBlank()) return null
        val slash = header.substringAfter('/', "")
        return slash.toIntOrNull()
    }

    fun hashOtp(userId: String, code: String): String {
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest("casper_otp:${userId.trim()}:${code.trim()}".toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun deterministicInviteCode(userId: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest("casper:$userId".toByteArray())
        val alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        val suffix = (0 until 6).map { idx ->
            val b = digest[idx].toInt() and 0xFF
            alphabet[b % alphabet.length]
        }.joinToString("")
        return "CSPR-$suffix"
    }

    fun normalizePhone(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val mapped = raw.toAsciiDigits()
        var digits = mapped.replace(Regex("[^\\d+]"), "")
        if (digits.startsWith("00")) {
            digits = "+${digits.drop(2)}"
        }
        return when {
            digits.startsWith("09") && digits.length == 11 -> "+98${digits.drop(1)}"
            digits.startsWith("9") && digits.length == 10 -> "+98$digits"
            digits.startsWith("989") && digits.length == 12 -> "+$digits"
            digits.startsWith("+989") && digits.length == 13 -> digits
            digits.matches(Regex("^\\+?\\d{10,15}$")) -> if (digits.startsWith("+")) digits else "+$digits"
            else -> null
        }
    }

    fun phoneCandidates(normalizedPhone: String): List<String> {
        val set = linkedSetOf(normalizedPhone)
        if (normalizedPhone.startsWith("+989") && normalizedPhone.length == 13) {
            val noPlus = normalizedPhone.drop(1) // 989...
            val localZero = "0${normalizedPhone.drop(3)}" // 09...
            val intlZero = "00${normalizedPhone.drop(1)}" // 00989...
            set.add(noPlus)
            set.add(localZero)
            set.add(intlZero)
        }
        return set.toList()
    }

    fun sanitizeOriginUrl(raw: String?): String {
        val cleaned = cleanSecret(raw)
        if (cleaned.isBlank()) return ""
        val withScheme = if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
            cleaned
        } else if (cleaned.contains(".")) {
            "https://$cleaned"
        } else {
            return ""
        }
        return runCatching {
            val uri = URI(withScheme)
            val scheme = uri.scheme?.lowercase() ?: return ""
            val host = uri.host ?: return ""
            val portPart = if (uri.port != -1 && uri.port != 80 && uri.port != 443) ":${uri.port}" else ""
            "$scheme://$host$portPart"
        }.getOrDefault("")
    }

    fun formatIsoUtc(epochMillis: Long): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        return sdf.format(Date(epochMillis))
    }

    fun parseIsoMillis(iso: String?): Long? {
        if (iso.isNullOrBlank()) return null
        val normalized = iso.trim()
            .replace(Regex("\\.\\d+"), "")
            .replace("+00:00", "Z")
            .replace("+0000", "Z")
        val patterns = listOf(
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ssZ",
        )
        for (pattern in patterns) {
            val parsed = runCatching {
                SimpleDateFormat(pattern, Locale.US).apply {
                    timeZone = TimeZone.getTimeZone("UTC")
                }.parse(normalized)?.time
            }.getOrNull()
            if (parsed != null) return parsed
        }
        return null
    }

    private fun cleanSecret(raw: String?): String =
        raw.orEmpty().trim().trim('"', '\'')

    private fun safeErrorJson(raw: String?): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.startsWith("<")) return null
        return trimmed
    }

    private fun nowIso(): String = formatIsoUtc(System.currentTimeMillis())

    private fun safeHost(url: String): String? =
        runCatching { URI(url).host }.getOrNull()?.takeIf { it.isNotBlank() }
}
