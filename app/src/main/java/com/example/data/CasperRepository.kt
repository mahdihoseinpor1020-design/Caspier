package com.example.data

import android.content.Context
import com.example.BuildConfig
import com.example.security.CompiledSecrets
import com.example.security.SecurityShield
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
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

class ChannelMembershipRequiredException(
    message: String,
    val channelUrl: String,
    val channelHandle: String = "@CaspierChannel",
) : IllegalStateException(message)

class CasperRepository(
    private val prefs: UserPreferencesRepository,
    private val appContext: Context? = null,
) {
    private val moshi: Moshi = Moshi.Builder()
        .addLast(KotlinJsonAdapterFactory())
        .build()

    private val sendErrorAdapter = moshi.adapter(OtpSendResponse::class.java)
    private val verifyErrorAdapter = moshi.adapter(OtpVerifyResponse::class.java)
    private val waitlistErrorAdapter = moshi.adapter(CasperWorkerWaitlistResponse::class.java)
    private val notesErrorAdapter = moshi.adapter(WorkspaceNotesResponse::class.java)
    private val analyzeErrorAdapter = moshi.adapter(WorkspaceAnalyzeResponse::class.java)
    private val relayErrorAdapter = moshi.adapter(WorkspaceRelaySendResponse::class.java)
    private val secureRandom = SecureRandom()

    @Volatile
    private var lastOtpDispatchedViaWorker: Boolean = false

    private val supabaseUrl: String
        get() = sanitizeOriginUrl(CompiledSecrets.supabaseUrl())

    private val supabaseKey: String
        get() = cleanSecret(CompiledSecrets.supabaseKey()).replace(Regex("\\s+"), "")

    val workerUrl: String
        get() = sanitizeOriginUrl(CompiledSecrets.casperWorkerUrl())

    val botUsername: String
        get() = cleanSecret(CompiledSecrets.casperBotUsername()).removePrefix("@").ifBlank { "CasperBot" }

    private val telegramBotToken: String
        get() = normalizeBotToken(CompiledSecrets.telegramBotToken())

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
        val dispatcher = Dispatcher().apply {
            maxRequests = 64
            maxRequestsPerHost = 16
        }
        val builder = OkHttpClient.Builder()
            .connectionPool(ConnectionPool(10, 5, TimeUnit.MINUTES))
            .dispatcher(dispatcher)
            .addInterceptor { chain ->
                chain.request().newBuilder()
                    .header("User-Agent", "CasperAndroid/2.0")
                    .header("Accept", "application/json")
                    .build()
                    .let(chain::proceed)
            }
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)

        if (BuildConfig.DEBUG) {
            val logger = HttpLoggingInterceptor { message ->
                android.util.Log.d("CasperHttp", SecurityShield.redactSensitive(message))
            }.apply {
                level = HttpLoggingInterceptor.Level.BASIC
            }
            builder.addInterceptor(logger)
        }
        builder.build()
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
        supabaseApi ?: throw IllegalStateException("اتصال به سرویس پایگاه‌داده برقرار نیست.")

    private suspend fun requireWorkerWithSession(): Pair<WorkerOtpApi, String> {
        val worker = workerOtpApi
            ?: throw IllegalStateException("آدرس سرور امن کاسپیر پیکربندی نشده است.")
        val token = prefs.getSessionToken()?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("نشست امن برقرار نیست؛ لطفاً یک‌بار از بخش حساب خارج شوید و دوباره با کد تلگرام وارد شوید.")
        return worker to token
    }

    private inline fun <T> runProtected(block: () -> T): Result<T> =
        runCatching {
            SecurityShield.assertSafeEnvironment(appContext)
            block()
        }.fold(
            onSuccess = { Result.success(it) },
            onFailure = { err ->
                val cleanMsg = SecurityShield.redactSensitive(err.message).ifBlank {
                    "خطای غیرمنتظره در برقراری ارتباط رخ داد."
                }
                if (err is ChannelMembershipRequiredException) {
                    Result.failure(
                        ChannelMembershipRequiredException(
                            message = cleanMsg,
                            channelUrl = err.channelUrl,
                            channelHandle = err.channelHandle,
                        )
                    )
                } else {
                    Result.failure(IllegalStateException(cleanMsg))
                }
            },
        )

    // ---------------- Telegram Bot OTP (Worker Primary + Supabase/BotAPI Fallback) ----------------

    suspend fun sendTelegramOtp(rawPhone: String): Result<OtpDispatchResult> = withContext(Dispatchers.IO) {
        runProtected {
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
                        return@runProtected OtpDispatchResult(
                            normalizedPhone = normalized,
                            expiresInSec = body.expiresInSec.coerceIn(30, 600),
                            botUsername = body.botUsername?.removePrefix("@")?.ifBlank { botUsername } ?: botUsername,
                            message = SecurityShield.redactSensitive(body.message).ifBlank {
                                "کد تأیید به تلگرام شما ارسال شد."
                            },
                        )
                    }
                    val code = response.code()
                    val errJson = safeErrorJson(response.errorBody()?.string())
                    val parsedObj = errJson?.let { runCatching { sendErrorAdapter.fromJson(it) }.getOrNull() }
                    val parsedErr = parsedObj?.error
                    if (parsedObj != null && (parsedObj.channelRequired == true || (code == 403 && !parsedObj.channelUrl.isNullOrBlank()))) {
                        val ch = parsedObj.channelHandle?.takeIf { it.isNotBlank() } ?: "@CaspierChannel"
                        val url = parsedObj.channelUrl?.takeIf { it.startsWith("https://") } ?: "https://t.me/CaspierChannel"
                        val msg = parsedErr?.takeIf { it.isNotBlank() }
                            ?: "برای ورود به اپلیکیشن، ابتدا عضویت خود در کانال رسمی کاسپیر ($ch) را تکمیل کنید و دوباره امتحان کنید."
                        throw ChannelMembershipRequiredException(msg, url, ch)
                    }
                    val explicitWorkerBusinessReject = code == 400 || code == 403 || code == 429

                    if (canDirectFallback && !explicitWorkerBusinessReject) {
                        return@runProtected sendOtpDirectlyViaSupabaseAndBot(normalized)
                    }

                    val workerErrorText = body?.error?.takeIf { it.isNotBlank() }
                    val diagnostic = when {
                        !parsedErr.isNullOrBlank() -> SecurityShield.redactSensitive(parsedErr)
                        workerErrorText != null -> SecurityShield.redactSensitive(workerErrorText)
                        code in listOf(401, 403, 404, 405, 501) ->
                            "مسیر ارسال کد روی سرور در دسترس نیست (کد ${code.toPersianDigits()})."
                        else ->
                            "پاسخ معتبر از سرور دریافت نشد (کد ${code.toPersianDigits()})."
                    }
                    throw IllegalStateException(diagnostic)
                } else {
                    if (canDirectFallback) {
                        return@runProtected sendOtpDirectlyViaSupabaseAndBot(normalized)
                    }
                    throw IllegalStateException(
                        "ارتباط با سرور ارسال کد برقرار نشد. وضعیت شبکه را بررسی کنید."
                    )
                }
            }

            if (!canDirectFallback) {
                throw IllegalStateException(
                    "پیکربندی ارتباط با سرور کامل نیست. لطفاً نسخهٔ متصل به سرور امن را دریافت کنید."
                )
            }

            sendOtpDirectlyViaSupabaseAndBot(normalized)
        }
    }

    private suspend fun sendOtpDirectlyViaSupabaseAndBot(normalizedPhone: String): OtpDispatchResult {
        val service = requireSupabase()
        val userRow = findUserByPhone(service, normalizedPhone)
            ?: throw IllegalStateException(
                "این شماره هنوز در ربات تلگرام ثبت نشده است. ابتدا در ربات Start بزنید و شماره‌تان را ارسال کنید."
            )

        if (WaitlistStatus.fromRaw(userRow.status) == WaitlistStatus.DECLINED) {
            throw IllegalStateException(
                "عضویت این شماره پیش‌تر لغو شده است. برای نام‌نویسی تازه، ربات تلگرام را دوباره Start کنید."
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
            throw IllegalStateException("ذخیرهٔ کد تأیید انجام نشد (${patchRes.code().toPersianDigits()})")
        }

        val messageText = buildString {
            append("<b>کد ورود به پروندهٔ کاسپیر</b>\n\n")
            append("کد یک‌بارمصرف: <code>$otpCode</code>\n")
            append("اعتبار این کد ۳ دقیقه است.")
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
                    "احراز هویت ربات تلگرام با خطا روبه‌رو شد."
                desc.contains("chat not found", ignoreCase = true) || desc.contains("blocked", ignoreCase = true) ->
                    "ربات هنوز در تلگرام شما فعال نشده یا مسدود شده است. ابتدا ربات را در تلگرام Start کنید."
                else -> "ارسال پیام توسط ربات تلگرام ناموفق بود (${tgRes.code().toPersianDigits()})."
            }
            throw IllegalStateException(friendly)
        }

        lastOtpDispatchedViaWorker = false
        return OtpDispatchResult(
            normalizedPhone = normalizedPhone,
            expiresInSec = 180,
            botUsername = botUsername,
            message = "کد ۶ رقمی توسط ربات به تلگرام شما ارسال شد.",
        )
    }

    suspend fun verifyTelegramOtp(
        normalizedPhone: String,
        rawCode: String,
    ): Result<WaitlistState> = withContext(Dispatchers.IO) {
        runProtected {
            val cleanCode = rawCode.toAsciiDigits().filter { it.isDigit() }
            require(cleanCode.length == 6) { "کد تأیید باید ۶ رقم باشد." }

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
                            ?: throw IllegalStateException("شناسهٔ کاربری برای این شماره یافت نشد.")
                        val token = body.sessionToken?.trim()?.takeIf { it.isNotEmpty() }
                        prefs.saveSession(
                            telegramUserId = resolvedId,
                            phoneNumber = normalizedPhone,
                            sessionToken = token,
                        )
                        return@runProtected when {
                            !token.isNullOrBlank() -> loadWaitlistFromWorkerOrSupabase(
                                worker = worker,
                                sessionToken = token,
                                telegramUserId = resolvedId,
                                cachedPhone = normalizedPhone,
                                fallbackName = body.name,
                            )
                            isSupabaseConfigured() -> loadWaitlistFromSupabase(resolvedId, normalizedPhone)
                            else -> fallbackWaitlistState(resolvedId, normalizedPhone, body.name)
                        }
                    }
                    val code = response.code()
                    val shouldFallback = (code !in listOf(400, 429)) && canDirectFallback
                    if (!shouldFallback) {
                        val errJson = safeErrorJson(response.errorBody()?.string())
                        val parsedErr = errJson?.let { runCatching { verifyErrorAdapter.fromJson(it)?.error }.getOrNull() }
                        throw IllegalStateException(
                            SecurityShield.redactSensitive(parsedErr ?: body?.error).ifBlank {
                                "کد واردشده نادرست یا منقضی شده است."
                            }
                        )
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
            ?: throw IllegalStateException("پرونده‌ای با این شماره در سامانه پیدا نشد.")

        val storedHash = row.otpHash
        val expiresRaw = row.otpExpiresAt
        if (storedHash.isNullOrBlank() || expiresRaw.isNullOrBlank()) {
            throw IllegalStateException("کد فعالی برای این شماره ثبت نشده است. لطفاً درخواست کد جدید بدهید.")
        }

        val currentAttempts = row.attempts ?: 0
        if (currentAttempts >= 5) {
            throw IllegalStateException("تعداد تلاش‌های نادرست بیش از حد مجاز بوده است. لطفاً کد تازه‌ای بگیرید.")
        }

        val expiresMs = parseIsoMillis(expiresRaw)
        if (expiresMs == null || expiresMs < System.currentTimeMillis()) {
            throw IllegalStateException("کد تأیید منقضی شده است. لطفاً دوباره درخواست کد بدهید.")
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
            throw IllegalStateException("تأیید نهایی عضویت ناموفق بود (${verifyRes.code().toPersianDigits()})")
        }

        prefs.saveSession(telegramUserId = row.telegramUserId, phoneNumber = normalizedPhone, sessionToken = null)
        return loadWaitlistFromSupabase(row.telegramUserId, normalizedPhone)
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
                    "دسترسی خواندن اطلاعات پرونده مجاز نیست ($codeFa)."
                } else {
                    "خطا در دریافت اطلاعات از پایگاه‌داده ($codeFa)"
                }
            )
        }
        return res.body()?.firstOrNull()
    }

    // ---------------- Member Profile, Screening & Access ----------------

    suspend fun loadWaitlistState(
        telegramUserId: String,
        cachedPhone: String? = null,
        forceChannelCheck: Boolean = false,
    ): Result<WaitlistState> = withContext(Dispatchers.IO) {
        runProtected {
            val cleanId = telegramUserId.trim()
            require(cleanId.isNotEmpty()) { "شناسهٔ کاربر نامعتبر است." }

            val sessionToken = prefs.getSessionToken()
            val worker = workerOtpApi
            if (worker != null && !sessionToken.isNullOrBlank()) {
                return@runProtected loadWaitlistFromWorkerOrSupabase(
                    worker = worker,
                    sessionToken = sessionToken,
                    telegramUserId = cleanId,
                    cachedPhone = cachedPhone,
                    fallbackName = null,
                    forceChannelCheck = forceChannelCheck,
                )
            }

            if (isSupabaseConfigured()) {
                loadWaitlistFromSupabase(cleanId, cachedPhone)
            } else {
                fallbackWaitlistState(cleanId, cachedPhone.orEmpty(), null)
            }
        }
    }

    private suspend fun loadWaitlistFromWorkerOrSupabase(
        worker: WorkerOtpApi,
        sessionToken: String,
        telegramUserId: String,
        cachedPhone: String?,
        fallbackName: String?,
        forceChannelCheck: Boolean = false,
    ): WaitlistState {
        val checkParam = if (forceChannelCheck) "1" else null
        val workerAttempt = runCatching { worker.getWaitlist("Bearer $sessionToken", checkParam) }
        val response = workerAttempt.getOrNull()
        if (response != null) {
            val body = response.body()
            if (response.isSuccessful && body?.ok == true) {
                return mapWorkerResponseToWaitlistState(
                    body = body,
                    fallbackUserId = telegramUserId,
                    cachedPhone = cachedPhone,
                )
            }
            val code = response.code()
            if (code == 401 && !isSupabaseConfigured()) {
                val errJson = safeErrorJson(response.errorBody()?.string())
                val parsedErr = errJson?.let { runCatching { waitlistErrorAdapter.fromJson(it)?.error }.getOrNull() }
                throw IllegalStateException(
                    SecurityShield.redactSensitive(parsedErr ?: body?.error).ifBlank {
                        "نشست شما منقضی شده است؛ لطفاً دوباره وارد شوید."
                    }
                )
            }
        }

        return if (isSupabaseConfigured()) {
            loadWaitlistFromSupabase(telegramUserId, cachedPhone)
        } else {
            fallbackWaitlistState(telegramUserId, cachedPhone.orEmpty(), fallbackName)
        }
    }

    private suspend fun loadWaitlistFromSupabase(
        cleanId: String,
        cachedPhone: String?,
    ): WaitlistState {
        val service = requireSupabase()
        val userRes = service.getWaitlistUsers(
            select = "*",
            telegramUserIdFilter = "eq.$cleanId",
            limit = 1,
        )
        if (!userRes.isSuccessful) {
            throw IllegalStateException("خواندن اطلاعات پرونده ناموفق بود (${userRes.code().toPersianDigits()})")
        }
        val row = userRes.body()?.firstOrNull()
        val status = WaitlistStatus.fromRaw(row?.status)
        val serverRevealed = !row?.inviteAt.isNullOrBlank()
        if (serverRevealed) {
            prefs.markInviteRevealed(cleanId)
        }
        val revealed = serverRevealed || prefs.isInviteRevealed(cleanId)
        val code = deterministicInviteCode(cleanId)
        val rawRef = rawInviteSlug(cleanId)
        val link = "https://t.me/$botUsername?start=ref_$rawRef"
        val phone = row?.phoneNumber ?: cachedPhone
        val screeningStage = ScreeningStage.fromRaw(row?.screeningStage)
        val answers = ScreeningAnswers(
            goal = row?.screeningGoal.orEmpty(),
            motivation = row?.screeningMotivation.orEmpty(),
            evidence = row?.screeningEvidence.orEmpty(),
            commitment = row?.screeningCommitment.orEmpty(),
        )

        return if (row != null && status == WaitlistStatus.VERIFIED) {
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

                val policyReqVer = "2026-11"
                val policyOk = row.policyVersion == policyReqVer && !row.policyAcceptedAt.isNullOrBlank() && !row.policySignature.isNullOrBlank()
                val invited = row.screeningInvited == true
                val open = invited || screeningStage != ScreeningStage.NOT_STARTED

                WaitlistState(
                    telegramUserId = cleanId,
                    phoneNumber = phone,
                    name = row.firstName?.trim()?.ifBlank { "عضو کاسپیر" } ?: "عضو کاسپیر",
                    username = row.username,
                    status = status,
                    appAccessGranted = row.appAccessGranted == true,
                    mainAppUnlocked = row.appAccessGranted == true,
                    policyVersion = row.policyVersion,
                    policyRequiredVersion = policyReqVer,
                    policyAccepted = policyOk,
                    policyAcceptedAt = row.policyAcceptedAt,
                    policySignature = row.policySignature,
                    intakePhase = if (open) "screening_open" else "verify_only",
                    screeningInvited = invited,
                    screeningOpen = open,
                    screeningStage = screeningStage,
                    screeningAnswers = answers,
                    signalScore = row.signalScore ?: 0,
                    aiScore = row.aiScore,
                    aiVerdict = row.aiVerdict,
                    aiSummary = row.aiSummary,
                    totalScore = row.totalScore ?: 0,
                    adminNote = row.adminNote,
                    admittedAt = row.admittedAt,
                    position = pos,
                    totalVerified = total,
                    referrals = refs,
                    nextMilestone = nextMilestone,
                    joinedIso = row.verifiedAt ?: row.createdAt,
                    inviteRevealed = revealed,
                    inviteCode = code,
                    inviteLink = link,
                    medals = buildMedals(status, pos, refs, revealed),
                )
            }
        } else {
            val policyReqVer = "2026-11"
            val policyOk = row?.policyVersion == policyReqVer && !row.policyAcceptedAt.isNullOrBlank() && !row.policySignature.isNullOrBlank()
            WaitlistState(
                telegramUserId = cleanId,
                phoneNumber = phone,
                name = row?.firstName?.trim()?.ifBlank { "عضو کاسپیر" } ?: "عضو کاسپیر",
                username = row?.username,
                status = status,
                policyVersion = row?.policyVersion,
                policyRequiredVersion = policyReqVer,
                policyAccepted = policyOk,
                policyAcceptedAt = row?.policyAcceptedAt,
                policySignature = row?.policySignature,
                screeningInvited = row?.screeningInvited == true,
                screeningOpen = row?.screeningInvited == true,
                screeningStage = screeningStage,
                screeningAnswers = answers,
                inviteRevealed = revealed,
                inviteCode = code,
                inviteLink = link,
                medals = buildMedals(status, 0, 0, revealed),
            )
        }
    }

    suspend fun signPolicy(
        telegramUserId: String,
        cachedPhone: String?,
        agreed: Boolean,
        signature: String,
    ): Result<WaitlistState> = withContext(Dispatchers.IO) {
        runProtected {
            require(agreed) { "برای ادامه لازم است بندهای منشور و خط مشی را بپذیرید." }
            val cleanSig = signature.trim().replace(Regex("\\s+"), " ")
            require(cleanSig.length >= 2) { "لطفاً نام و نام خانوادگی خود را به‌عنوان امضای دیجیتال وارد کنید." }
            val safeSig = cleanSig.take(80)

            val sessionToken = prefs.getSessionToken()
            val worker = workerOtpApi
            if (worker != null && !sessionToken.isNullOrBlank()) {
                val res = worker.signPolicy(
                    authorization = "Bearer $sessionToken",
                    body = PolicySignRequest(agreed = true, signature = safeSig),
                )
                val body = res.body()
                if (res.isSuccessful && body?.ok == true) {
                    return@runProtected mapWorkerResponseToWaitlistState(
                        body = body,
                        fallbackUserId = telegramUserId,
                        cachedPhone = cachedPhone,
                    )
                }
                val errJson = safeErrorJson(res.errorBody()?.string())
                val parsedObj = errJson?.let { runCatching { waitlistErrorAdapter.fromJson(it) }.getOrNull() }
                throw IllegalStateException(
                    SecurityShield.redactSensitive(parsedObj?.error ?: body?.error).ifBlank {
                        "ثبت امضای منشور انجام نشد (${res.code().toPersianDigits()})."
                    }
                )
            }

            if (isSupabaseConfigured()) {
                val now = nowIso()
                val res = requireSupabase().patchWaitlistPolicy(
                    telegramUserIdFilter = "eq.${telegramUserId.trim()}",
                    patch = WaitlistPolicyPatchDto(
                        policyVersion = "2026-11",
                        policyAcceptedAt = now,
                        policySignature = safeSig,
                        updatedAt = now,
                    ),
                )
                if (!res.isSuccessful) {
                    val errText = runCatching { res.errorBody()?.string().orEmpty() }.getOrDefault("")
                    if (res.code() == 400 || errText.contains("PGRST204", ignoreCase = true)) {
                        throw IllegalStateException("ساختار پایگاه‌داده هنوز به‌روزرسانی نشده یا آدرس ورکر تنظیم نشده است؛ لطفاً از ورکر جدید استفاده کنید یا فایل RUN_THIS_IN_SUPABASE.sql را اجرا کنید.")
                    }
                    throw IllegalStateException("ثبت امضای منشور در پایگاه‌داده ناموفق بود (${res.code().toPersianDigits()}).")
                }
                return@runProtected loadWaitlistFromSupabase(telegramUserId.trim(), cachedPhone)
            }

            throw IllegalStateException("آدرس سرور امن کاسپیر پیکربندی نشده است.")
        }
    }

    suspend fun submitScreening(
        telegramUserId: String,
        cachedPhone: String?,
        goal: String,
        motivation: String,
        commitment: String,
        evidence: String = "",
    ): Result<WaitlistState> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.submitScreening(
                authorization = "Bearer $token",
                body = ScreeningSubmitRequest(
                    goal = goal.trim(),
                    motivation = motivation.trim(),
                    evidence = evidence.trim(),
                    commitment = commitment.trim(),
                ),
            )
            val body = res.body()
            if (res.isSuccessful && body?.ok == true) {
                return@runProtected mapWorkerResponseToWaitlistState(
                    body = body,
                    fallbackUserId = telegramUserId,
                    cachedPhone = cachedPhone,
                )
            }
            val errJson = safeErrorJson(res.errorBody()?.string())
            val parsedObj = errJson?.let { runCatching { waitlistErrorAdapter.fromJson(it) }.getOrNull() }
            throw IllegalStateException(
                SecurityShield.redactSensitive(parsedObj?.error ?: body?.error).ifBlank {
                    "ثبت پاسخ‌های گزینش انجام نشد (${res.code().toPersianDigits()})."
                }
            )
        }
    }

    suspend fun loadWorkspaceNotes(): Result<List<MemberNoteItem>> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.getWorkspaceNotes("Bearer $token")
            val body = res.body()
            if (res.isSuccessful && body?.ok == true) {
                return@runProtected body.notes.map { dto ->
                    MemberNoteItem(
                        id = dto.id,
                        title = dto.title,
                        body = dto.body,
                        aiAnalysis = dto.aiAnalysis,
                        createdAt = dto.createdAt,
                        updatedAt = dto.updatedAt,
                    )
                }
            }
            val errJson = safeErrorJson(res.errorBody()?.string())
            val parsedErr = errJson?.let { runCatching { notesErrorAdapter.fromJson(it)?.error }.getOrNull() }
            throw IllegalStateException(
                SecurityShield.redactSensitive(parsedErr ?: body?.error).ifBlank {
                    "دریافت یادداشت‌های کارپوشه ناموفق بود."
                }
            )
        }
    }

    suspend fun createWorkspaceNote(
        title: String,
        noteBody: String,
        aiAnalysis: String? = null,
    ): Result<MemberNoteItem> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.createWorkspaceNote(
                authorization = "Bearer $token",
                body = WorkspaceNoteCreateRequest(
                    title = title.trim(),
                    body = noteBody.trim(),
                    aiAnalysis = aiAnalysis?.trim()?.takeIf { it.isNotEmpty() },
                ),
            )
            val body = res.body()
            val created = body?.note
            if (res.isSuccessful && body?.ok == true && created != null) {
                return@runProtected MemberNoteItem(
                    id = created.id,
                    title = created.title,
                    body = created.body,
                    aiAnalysis = created.aiAnalysis,
                    createdAt = created.createdAt,
                    updatedAt = created.updatedAt,
                )
            }
            val errJson = safeErrorJson(res.errorBody()?.string())
            val parsedErr = errJson?.let { runCatching { notesErrorAdapter.fromJson(it)?.error }.getOrNull() }
            throw IllegalStateException(
                SecurityShield.redactSensitive(parsedErr ?: body?.error).ifBlank {
                    "ذخیرهٔ یادداشت انجام نشد."
                }
            )
        }
    }

    suspend fun deleteWorkspaceNote(noteId: Long): Result<Unit> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.deleteWorkspaceNote("Bearer $token", noteId)
            if (!res.isSuccessful || res.body()?.ok != true) {
                throw IllegalStateException("حذف یادداشت انجام نشد (${res.code().toPersianDigits()}).")
            }
            Unit
        }
    }

    suspend fun analyzeWorkspaceBrief(text: String): Result<Pair<String, String>> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.analyzeWorkspaceBrief(
                authorization = "Bearer $token",
                body = WorkspaceAnalyzeRequest(text = text.trim()),
            )
            val body = res.body()
            if (res.isSuccessful && body?.ok == true && !body.analysis.isNullOrBlank()) {
                return@runProtected (body.mode ?: "structured") to body.analysis
            }
            val errJson = safeErrorJson(res.errorBody()?.string())
            val parsedErr = errJson?.let { runCatching { analyzeErrorAdapter.fromJson(it)?.error }.getOrNull() }
            throw IllegalStateException(
                SecurityShield.redactSensitive(parsedErr ?: body?.error).ifBlank {
                    "تحلیل متن انجام نشد."
                }
            )
        }
    }

    suspend fun loadRelayMessages(): Result<List<RelayMessageItem>> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.getWorkspaceRelay("Bearer $token")
            val body = res.body()
            if (res.isSuccessful && body?.ok == true) {
                return@runProtected body.messages.map { dto ->
                    RelayMessageItem(
                        id = dto.id,
                        senderRole = dto.senderRole,
                        body = dto.body,
                        createdAt = dto.createdAt,
                    )
                }
            }
            throw IllegalStateException(
                SecurityShield.redactSensitive(body?.error).ifBlank {
                    "دریافت پیام‌های رله مستقیم ناموفق بود."
                }
            )
        }
    }

    suspend fun sendRelayMessage(messageBody: String): Result<RelayMessageItem> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.sendWorkspaceRelay(
                authorization = "Bearer $token",
                body = WorkspaceRelaySendRequest(body = messageBody.trim()),
            )
            val body = res.body()
            val created = body?.message
            if (res.isSuccessful && body?.ok == true && created != null) {
                return@runProtected RelayMessageItem(
                    id = created.id,
                    senderRole = created.senderRole,
                    body = created.body,
                    createdAt = created.createdAt,
                )
            }
            val errJson = safeErrorJson(res.errorBody()?.string())
            val parsedErr = errJson?.let { runCatching { relayErrorAdapter.fromJson(it)?.error }.getOrNull() }
            throw IllegalStateException(
                SecurityShield.redactSensitive(parsedErr ?: body?.error).ifBlank {
                    "ارسال پیام به تیم مدیریت ناموفق بود."
                }
            )
        }
    }

    suspend fun runAdminSelfTest(
        telegramUserId: String,
        cachedPhone: String?,
    ): Result<WaitlistState> = withContext(Dispatchers.IO) {
        runProtected {
            val (worker, token) = requireWorkerWithSession()
            val res = worker.adminSelfTest("Bearer $token")
            val body = res.body()
            if (res.isSuccessful && body?.ok == true) {
                return@runProtected mapWorkerResponseToWaitlistState(
                    body = body,
                    fallbackUserId = telegramUserId,
                    cachedPhone = cachedPhone,
                )
            }
            val errJson = safeErrorJson(res.errorBody()?.string())
            val parsedErr = errJson?.let { runCatching { waitlistErrorAdapter.fromJson(it)?.error }.getOrNull() }
            throw IllegalStateException(
                SecurityShield.redactSensitive(parsedErr ?: body?.error).ifBlank {
                    "بازنشانی آزمایشی ادمین انجام نشد."
                }
            )
        }
    }

    suspend fun revealInviteCode(telegramUserId: String, phone: String?): Result<WaitlistState> =
        withContext(Dispatchers.IO) {
            runProtected {
                val cleanId = telegramUserId.trim()
                val sessionToken = prefs.getSessionToken()
                val worker = workerOtpApi
                if (worker != null && !sessionToken.isNullOrBlank()) {
                    val res = runCatching { worker.revealInvite("Bearer $sessionToken") }.getOrNull()
                    val body = res?.body()
                    if (res != null && res.isSuccessful && body?.ok == true) {
                        prefs.markInviteRevealed(cleanId)
                        return@runProtected mapWorkerResponseToWaitlistState(
                            body = body,
                            fallbackUserId = cleanId,
                            cachedPhone = phone,
                        )
                    }
                    if (res != null && res.code() == 403) {
                        val errJson = safeErrorJson(res.errorBody()?.string())
                        val parsedObj = errJson?.let { runCatching { waitlistErrorAdapter.fromJson(it) }.getOrNull() }
                        if (parsedObj?.channelRequired == true) {
                            val ch = parsedObj.channelHandle?.takeIf { it.isNotBlank() } ?: "@CaspierChannel"
                            val url = parsedObj.channelUrl?.takeIf { it.startsWith("https://") } ?: "https://t.me/CaspierChannel"
                            return@runProtected WaitlistState(
                                telegramUserId = cleanId,
                                phoneNumber = phone,
                                name = "عضو کاسپیر",
                                status = WaitlistStatus.VERIFIED,
                                channelRequired = true,
                                channelHandle = ch,
                                channelUrl = url,
                            )
                        }
                        throw IllegalStateException(
                            SecurityShield.redactSensitive(parsedObj?.error).ifBlank {
                                "گشودن کد دعوت مجاز نشد."
                            }
                        )
                    }
                }

                prefs.markInviteRevealed(cleanId)
                if (isSupabaseConfigured()) {
                    val now = nowIso()
                    runCatching {
                        requireSupabase().patchWaitlistInvite(
                            telegramUserIdFilter = "eq.$cleanId",
                            patch = WaitlistInvitePatchDto(inviteAt = now, updatedAt = now),
                        )
                    }
                }
                loadWaitlistState(cleanId, phone).getOrThrow()
            }
        }

    suspend fun optOutUser(telegramUserId: String): Result<Unit> = withContext(Dispatchers.IO) {
        runProtected {
            val cleanId = telegramUserId.trim()
            val sessionToken = prefs.getSessionToken()
            val worker = workerOtpApi
            if (worker != null && !sessionToken.isNullOrBlank()) {
                val workerRes = runCatching { worker.optOut("Bearer $sessionToken") }.getOrNull()
                if (workerRes != null && workerRes.isSuccessful && workerRes.body()?.ok == true) {
                    prefs.clearSession()
                    return@runProtected Unit
                }
                if (!isSupabaseConfigured()) {
                    throw IllegalStateException("انصراف و حذف پرونده انجام نشد.")
                }
            }

            val service = requireSupabase()
            val res = service.eraseWaitlistUser(
                telegramUserIdFilter = "eq.$cleanId",
                patch = WaitlistErasePatchDto(updatedAt = nowIso()),
            )
            if (!res.isSuccessful) {
                throw IllegalStateException("خطا در پاک‌سازی پرونده (${res.code().toPersianDigits()})")
            }
            prefs.clearSession()
            Unit
        }
    }

    suspend fun signOut() {
        prefs.clearSession()
    }

    // ---------------- Helpers ----------------

    private suspend fun mapWorkerResponseToWaitlistState(
        body: CasperWorkerWaitlistResponse,
        fallbackUserId: String,
        cachedPhone: String?,
    ): WaitlistState {
        val id = body.telegramUserId?.trim()?.ifBlank { fallbackUserId } ?: fallbackUserId
        val chHandle = body.channelHandle?.takeIf { it.isNotBlank() } ?: "@CaspierChannel"
        val chUrl = body.channelUrl?.takeIf { it.startsWith("https://") } ?: "https://t.me/CaspierChannel"
        val resolvedSiteUrl = body.siteUrl?.takeIf { it.startsWith("https://") }
        if (body.channelRequired) {
            return WaitlistState(
                telegramUserId = id,
                phoneNumber = body.phoneNumber ?: cachedPhone,
                name = body.name?.trim()?.ifBlank { "عضو کاسپیر" } ?: "عضو کاسپیر",
                username = body.username,
                status = WaitlistStatus.fromRaw(body.status ?: "verified"),
                isAdmin = body.isAdmin,
                policyVersion = body.policyVersion,
                policyRequiredVersion = body.policyRequiredVersion.ifBlank { "2026-11" },
                policyAccepted = body.policyAccepted,
                policyAcceptedAt = body.policyAcceptedAt,
                policySignature = body.policySignature,
                intakePhase = body.intakePhase ?: "verify_only",
                screeningInvited = body.screeningInvited,
                screeningOpen = body.screeningOpen,
                siteUrl = resolvedSiteUrl,
                appUrl = body.appUrl,
                channelRequired = true,
                channelHandle = chHandle,
                channelUrl = chUrl,
            )
        }
        val status = WaitlistStatus.fromRaw(body.status ?: "verified")
        if (body.inviteRevealed) {
            prefs.markInviteRevealed(id)
        }
        val revealed = body.inviteRevealed || prefs.isInviteRevealed(id)
        val pos = body.position.coerceAtLeast(if (status == WaitlistStatus.VERIFIED) 1 else 0)
        val total = body.totalVerified.coerceAtLeast(pos)
        val refs = body.referrals.coerceAtLeast(0)
        val nextMilestone = body.nextMilestone ?: listOf(1, 5, 10).firstOrNull { it > refs }
        val code = body.inviteCode?.takeIf { it.isNotBlank() } ?: deterministicInviteCode(id)
        val rawRef = rawInviteSlug(id)
        val link = body.inviteLink?.takeIf { it.isNotBlank() } ?: "https://t.me/$botUsername?start=ref_$rawRef"
        val localMedals = buildMedals(status, pos, refs, revealed)
        val remoteByKey = body.medals.orEmpty().associateBy { it.id }
        val mergedMedals = localMedals.map { m ->
            val remote = remoteByKey[m.id.key]
            if (remote != null) {
                m.copy(
                    unlocked = m.unlocked || remote.unlocked,
                    hintFa = m.hintFa.ifBlank { remote.hint ?: m.id.defaultHintFa },
                )
            } else {
                m
            }
        }
        val answers = ScreeningAnswers(
            goal = body.screeningAnswers?.goal.orEmpty(),
            motivation = body.screeningAnswers?.motivation.orEmpty(),
            evidence = body.screeningAnswers?.evidence.orEmpty(),
            commitment = body.screeningAnswers?.commitment.orEmpty(),
        )
        return WaitlistState(
            telegramUserId = id,
            phoneNumber = body.phoneNumber ?: cachedPhone,
            name = body.name?.trim()?.ifBlank { "عضو کاسپیر" } ?: "عضو کاسپیر",
            username = body.username,
            status = status,
            isAdmin = body.isAdmin,
            releaseMode = body.releaseMode ?: "pre_launch_curated",
            dailyCap = body.dailyCap.coerceIn(0, 3),
            appAccessGranted = body.appAccessGranted,
            mainAppUnlocked = body.mainAppUnlocked,
            policyVersion = body.policyVersion,
            policyRequiredVersion = body.policyRequiredVersion.ifBlank { "2026-11" },
            policyAccepted = body.policyAccepted,
            policyAcceptedAt = body.policyAcceptedAt,
            policySignature = body.policySignature,
            intakePhase = body.intakePhase ?: "verify_only",
            screeningInvited = body.screeningInvited,
            screeningOpen = body.screeningOpen,
            screeningStage = ScreeningStage.fromRaw(body.screeningStage),
            screeningAnswers = answers,
            signalScore = body.signalScore,
            aiScore = body.aiScore,
            aiVerdict = body.aiVerdict,
            aiSummary = body.aiSummary,
            totalScore = body.totalScore,
            adminNote = body.adminNote,
            admittedAt = body.admittedAt,
            position = pos,
            totalVerified = total,
            referrals = refs,
            nextMilestone = nextMilestone,
            joinedIso = body.joinedIso,
            inviteRevealed = revealed,
            inviteCode = code,
            inviteLink = link,
            siteUrl = resolvedSiteUrl,
            appUrl = body.appUrl,
            channelRequired = false,
            channelHandle = chHandle,
            channelUrl = chUrl,
            medals = mergedMedals,
        )
    }

    private suspend fun fallbackWaitlistState(
        telegramUserId: String,
        phone: String,
        name: String?,
    ): WaitlistState {
        val revealed = prefs.isInviteRevealed(telegramUserId)
        return WaitlistState(
            telegramUserId = telegramUserId,
            phoneNumber = phone,
            name = name?.trim()?.ifBlank { "عضو کاسپیر" } ?: "عضو کاسپیر",
            status = WaitlistStatus.VERIFIED,
            screeningStage = ScreeningStage.NOT_STARTED,
            position = 1,
            totalVerified = 1,
            referrals = 0,
            inviteRevealed = revealed,
            inviteCode = deterministicInviteCode(telegramUserId),
            inviteLink = "https://t.me/$botUsername?start=ref_${rawInviteSlug(telegramUserId)}",
            siteUrl = null,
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
                hintFa = if (referrals in 1..4) "${(5 - referrals).toPersianDigits()} همراه دیگر باقی‌مانده" else MedalId.BRIGHT.defaultHintFa,
            ),
            MedalInfo(
                id = MedalId.STAR,
                unlocked = isVerified && referrals >= 10,
                hintFa = if (referrals in 1..9) "${(10 - referrals).toPersianDigits()} همراه دیگر باقی‌مانده" else MedalId.STAR.defaultHintFa,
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

    fun rawInviteSlug(userId: String): String {
        val numeric = userId.trim().toLongOrNull()
        if (numeric != null && numeric > 0L) {
            return numeric.toString(36).uppercase(Locale.US)
        }
        val digest = MessageDigest.getInstance("SHA-256").digest("casper:$userId".toByteArray())
        val alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        return (0 until 6).map { idx ->
            val b = digest[idx].toInt() and 0xFF
            alphabet[b % alphabet.length]
        }.joinToString("")
    }

    fun deterministicInviteCode(userId: String): String = "CSP-${rawInviteSlug(userId)}"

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
            val noPlus = normalizedPhone.drop(1)
            val localZero = "0${normalizedPhone.drop(3)}"
            val intlZero = "00${normalizedPhone.drop(1)}"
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
