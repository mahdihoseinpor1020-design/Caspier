package com.caspier.app.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.caspier.app.model.ActiveExam
import com.caspier.app.model.AnswerFeedback
import com.caspier.app.model.BridgeTicketResult
import com.caspier.app.model.CurriculumBook
import com.caspier.app.model.CurriculumLesson
import com.caspier.app.model.ExamResultSummary
import com.caspier.app.model.ExamReviewItem
import com.caspier.app.model.LearnHomeData
import com.caspier.app.model.LearnTopicMeta
import com.caspier.app.model.MistakePattern
import com.caspier.app.model.PlatformUserSummary
import com.caspier.app.model.PracticeQuestion
import com.caspier.app.model.PremiumStatusView
import com.caspier.app.model.QuestionOption
import com.caspier.app.model.RecurringMistakeTag
import com.caspier.app.model.RelayMessage
import com.caspier.app.model.ScreeningAnswers
import com.caspier.app.model.StudentMemoryNote
import com.caspier.app.model.StudentProfileView
import com.caspier.app.model.WaitlistState
import com.caspier.app.model.WeakTopicStat
import com.caspier.app.model.WorkspaceNote
import com.caspier.app.model.defaultMedalDefs
import com.caspier.app.security.PlatformAuthCredentials
import com.caspier.app.security.SealedRuntimeConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.ConnectionSpec
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class CaspierApiException(
    val statusCode: Int,
    override val message: String,
    val isNetworkError: Boolean = false,
    val channelRequired: Boolean = false,
    val channelUrl: String? = null,
    val channelHandle: String? = null,
    val notApproved: Boolean = false,
) : Exception(message)

data class OtpVerifyResult(
    val sessionToken: String,
    val telegramUserId: String,
    val name: String,
)

data class TutorChatResponse(
    val reply: String,
    val mode: String,
    val revealed: Boolean,
    val crisis: Boolean,
    val actions: List<String>,
    val sources: List<String>,
    val crisisLines: List<Pair<String, String>>,
)

data class VoiceChatResponse(
    val transcript: String,
    val text: String,
)

data class CurriculumSearchResponse(
    val lessons: List<CurriculumLesson>,
    val passages: List<CurriculumLesson>,
)

data class CurriculumTreeResponse(
    val books: List<CurriculumBook>,
    val subjects: Map<String, String>,
)

class CaspierApiClient(context: Context) {
    private val appContext = context.applicationContext

    private val client = OkHttpClient.Builder()
        .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS, ConnectionSpec.COMPATIBLE_TLS))
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(35, TimeUnit.SECONDS)
        .writeTimeout(35, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    fun isConfigured(): Boolean = SealedRuntimeConfig.workerBaseUrl().startsWith("https://")

    fun botUsername(): String = SealedRuntimeConfig.botUsername().ifBlank { "CaspierBot" }

    fun isOnline(): Boolean {
        val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return true
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    private fun workerUrl(path: String): String {
        val base = SealedRuntimeConfig.workerBaseUrl().trim().trimEnd('/')
        if (!base.startsWith("https://")) {
            throw CaspierApiException(
                statusCode = 0,
                message = "پیکربندی ارتباطی این نسخه کامل نیست؛ لطفاً تنظیمات گیت‌هاب را بررسی کنید.",
                isNetworkError = false,
            )
        }
        return "$base$path"
    }

    private fun validateHttpsUrl(url: String): String {
        val trimmed = url.trim().trimEnd('/')
        if (!trimmed.startsWith("https://")) {
            throw CaspierApiException(0, "آدرس امن HTTPS در دسترس نیست.")
        }
        return trimmed
    }

    private suspend fun executeJson(
        url: String,
        method: String,
        body: JSONObject? = null,
        bearerToken: String? = null,
        csrfToken: String? = null,
    ): JSONObject = withContext(Dispatchers.IO) {
        if (!url.startsWith("https://")) {
            throw CaspierApiException(0, "فقط ارتباط رمزگذاری‌شدهٔ HTTPS مجاز است.")
        }
        if (!isOnline()) {
            throw CaspierApiException(0, "اتصال برقرار نیست", isNetworkError = true)
        }

        val reqBuilder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("X-Client-Platform", "android-native")

        if (!bearerToken.isNullOrBlank()) {
            reqBuilder.header("Authorization", "Bearer $bearerToken")
        }
        if (!csrfToken.isNullOrBlank()) {
            reqBuilder.header("X-Csrf-Token", csrfToken)
        }

        when (method.uppercase()) {
            "GET" -> reqBuilder.get()
            "DELETE" -> reqBuilder.delete(
                (body ?: JSONObject()).toString().toRequestBody(jsonMediaType),
            )
            else -> reqBuilder.method(
                method.uppercase(),
                (body ?: JSONObject()).toString().toRequestBody(jsonMediaType),
            )
        }

        try {
            client.newCall(reqBuilder.build()).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = try {
                    if (raw.isNotBlank()) JSONObject(raw) else JSONObject()
                } catch (_: Throwable) {
                    JSONObject()
                }

                if (!resp.isSuccessful) {
                    val errCode = json.optString("code").ifBlank { json.optString("error") }
                    val serverMsg = json.optString("message").ifBlank { json.optString("error") }
                    val chReq = json.optBoolean("channel_required", false)
                    val chUrl = json.optString("channel_url").takeIf { it.isNotBlank() }
                    val chHandle = json.optString("channel_handle").takeIf { it.isNotBlank() }
                    val notApproved = resp.code == 403 && (
                        errCode == "not_approved" ||
                            errCode == "app_locked" ||
                            json.optString("status") == "waitlist"
                        )

                    val msg = serverMsg.ifBlank {
                        when (resp.code) {
                            401 -> "نشست شما منقضی شده است؛ لطفاً دوباره وارد شوید."
                            403 -> "دسترسی این بخش هنوز برای حساب شما باز نشده است."
                            429 -> "تعداد درخواست‌ها زیاد بود؛ چند لحظه بعد دوباره امتحان کنید."
                            503 -> "سرویس موقتاً در حال آماده‌سازی است؛ کمی بعد تلاش کنید."
                            else -> "خطا در ارتباط با سرور کاسپیر (${resp.code})."
                        }
                    }
                    throw CaspierApiException(
                        statusCode = resp.code,
                        message = msg,
                        channelRequired = chReq,
                        channelUrl = chUrl,
                        channelHandle = chHandle,
                        notApproved = notApproved,
                    )
                }
                json
            }
        } catch (e: CaspierApiException) {
            throw e
        } catch (_: IOException) {
            throw CaspierApiException(0, "اتصال برقرار نیست", isNetworkError = true)
        } catch (_: Throwable) {
            throw CaspierApiException(0, "خطای غیرمنتظره در ارتباط با سرور.")
        }
    }

    // ------------------------------------------------------------------ Bot Worker Auth & Gate API

    suspend fun sendOtp(rawPhone: String) {
        val phone = normalizeIranPhone(rawPhone)
            ?: throw CaspierApiException(400, "شماره همراه معتبر ایران (مثلاً ۰۹۱۲۳۴۵۶۷۸۹) را وارد کنید.")
        executeJson(
            url = workerUrl("/api/otp/send"),
            method = "POST",
            body = JSONObject().put("phone", phone),
        )
    }

    suspend fun verifyOtp(rawPhone: String, rawCode: String): OtpVerifyResult {
        val phone = normalizeIranPhone(rawPhone)
            ?: throw CaspierApiException(400, "شماره همراه معتبر نیست.")
        val code = toAsciiDigits(rawCode).filter { it.isDigit() }
        if (code.length != 6) {
            throw CaspierApiException(400, "کد تأیید باید دقیقاً ۶ رقم باشد.")
        }
        val j = executeJson(
            url = workerUrl("/api/otp/verify"),
            method = "POST",
            body = JSONObject().put("phone", phone).put("code", code),
        )
        val tok = j.optString("session_token")
        if (tok.isBlank()) {
            throw CaspierApiException(500, "توکن نشست از سرور دریافت نشد.")
        }
        return OtpVerifyResult(
            sessionToken = tok,
            telegramUserId = j.optString("telegram_user_id"),
            name = j.optString("name", "عضو کاسپیر"),
        )
    }

    suspend fun fetchWaitlist(botToken: String, checkChannel: Boolean = false): WaitlistState {
        val suffix = if (checkChannel) "/api/waitlist?check=1" else "/api/waitlist"
        val j = executeJson(
            url = workerUrl(suffix),
            method = "GET",
            bearerToken = botToken,
        )
        return parseWaitlist(j)
    }

    suspend fun signPolicy(botToken: String, signature: String): WaitlistState {
        val j = executeJson(
            url = workerUrl("/api/policy/sign"),
            method = "POST",
            body = JSONObject().put("agreed", true).put("signature", signature.trim()),
            bearerToken = botToken,
        )
        return parseWaitlist(j)
    }

    suspend fun submitScreening(
        botToken: String,
        goal: String,
        motivation: String,
        commitment: String,
    ): WaitlistState {
        val j = executeJson(
            url = workerUrl("/api/screening/submit"),
            method = "POST",
            body = JSONObject()
                .put("goal", goal.trim())
                .put("motivation", motivation.trim())
                .put("commitment", commitment.trim()),
            bearerToken = botToken,
        )
        return parseWaitlist(j)
    }

    suspend fun revealInvite(botToken: String): WaitlistState {
        executeJson(
            url = workerUrl("/api/invite"),
            method = "POST",
            body = JSONObject(),
            bearerToken = botToken,
        )
        return fetchWaitlist(botToken, checkChannel = false)
    }

    suspend fun optOut(botToken: String) {
        executeJson(
            url = workerUrl("/api/optout"),
            method = "POST",
            body = JSONObject(),
            bearerToken = botToken,
        )
    }

    suspend fun adminSelfTest(botToken: String, resetPolicy: Boolean = false): WaitlistState {
        val j = executeJson(
            url = workerUrl("/api/admin/self-test"),
            method = "POST",
            body = JSONObject().put("reset_policy", resetPolicy),
            bearerToken = botToken,
        )
        return parseWaitlist(j)
    }

    suspend fun fetchWorkspaceNotes(botToken: String): List<WorkspaceNote> {
        val j = executeJson(
            url = workerUrl("/api/workspace/notes"),
            method = "GET",
            bearerToken = botToken,
        )
        val arr = j.optJSONArray("notes") ?: JSONArray()
        return buildList {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                add(
                    WorkspaceNote(
                        id = o.optLong("id", 0L),
                        title = o.optString("title"),
                        body = o.optString("body"),
                        aiAnalysis = o.optString("ai_analysis").takeIf { it.isNotBlank() && it != "null" },
                        updatedAt = o.optString("updated_at", o.optString("created_at", "")),
                    ),
                )
            }
        }
    }

    suspend fun analyzeWorkspaceText(botToken: String, text: String): String {
        val j = executeJson(
            url = workerUrl("/api/workspace/analyze"),
            method = "POST",
            body = JSONObject().put("text", text.trim()),
            bearerToken = botToken,
        )
        return j.optString("analysis")
    }

    suspend fun createWorkspaceNote(
        botToken: String,
        title: String,
        body: String,
        aiAnalysis: String?,
    ): WorkspaceNote? {
        val payload = JSONObject()
            .put("title", title.trim())
            .put("body", body.trim())
        if (!aiAnalysis.isNullOrBlank()) {
            payload.put("ai_analysis", aiAnalysis.trim())
        }
        val j = executeJson(
            url = workerUrl("/api/workspace/notes"),
            method = "POST",
            body = payload,
            bearerToken = botToken,
        )
        val o = j.optJSONObject("note") ?: return null
        return WorkspaceNote(
            id = o.optLong("id", 0L),
            title = o.optString("title"),
            body = o.optString("body"),
            aiAnalysis = o.optString("ai_analysis").takeIf { it.isNotBlank() && it != "null" },
            updatedAt = o.optString("updated_at", o.optString("created_at", "")),
        )
    }

    suspend fun deleteWorkspaceNote(botToken: String, id: Long) {
        executeJson(
            url = workerUrl("/api/workspace/notes/$id"),
            method = "DELETE",
            bearerToken = botToken,
        )
    }

    suspend fun fetchRelayMessages(botToken: String): List<RelayMessage> {
        val j = executeJson(
            url = workerUrl("/api/workspace/relay"),
            method = "GET",
            bearerToken = botToken,
        )
        val arr = j.optJSONArray("messages") ?: JSONArray()
        return buildList {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                add(
                    RelayMessage(
                        id = o.optLong("id", i.toLong()),
                        senderRole = o.optString("sender_role", "member"),
                        body = o.optString("body"),
                        createdAt = o.optString("created_at", ""),
                    ),
                )
            }
        }
    }

    suspend fun sendRelayMessage(botToken: String, text: String) {
        executeJson(
            url = workerUrl("/api/workspace/relay"),
            method = "POST",
            body = JSONObject().put("body", text.trim()),
            bearerToken = botToken,
        )
    }

    suspend fun requestAppBridgeTicket(botToken: String): BridgeTicketResult {
        val j = executeJson(
            url = workerUrl("/api/app/bridge"),
            method = "POST",
            body = JSONObject(),
            bearerToken = botToken,
        )
        val resolvedUrl = j.optString("platform_url")
            .ifBlank { SealedRuntimeConfig.platformFallbackUrl() }
        val safeUrl = validateHttpsUrl(resolvedUrl)
        val ticket = j.optString("ticket")
        if (ticket.isBlank()) {
            throw CaspierApiException(502, "بلیط اتصال به محیط یادگیری صادر نشد.")
        }
        return BridgeTicketResult(
            platformUrl = safeUrl,
            ticket = ticket,
            expiresIn = j.optInt("expires_in", 90),
        )
    }

    // ------------------------------------------------------------------ Platform Worker API

    suspend fun exchangeBridgeTicket(
        platformUrl: String,
        ticket: String,
    ): Pair<PlatformAuthCredentials, PlatformUserSummary> {
        val safeUrl = validateHttpsUrl(platformUrl)
        val j = executeJson(
            url = "$safeUrl/api/auth/native/exchange",
            method = "POST",
            body = JSONObject().put("ticket", ticket),
        )
        val token = j.optString("token")
        val csrf = j.optString("csrf")
        val owner = j.optString("owner")
        if (token.isBlank() || csrf.isBlank()) {
            throw CaspierApiException(401, "نشست پلتفرم یادگیری ایجاد نشد.")
        }
        val u = j.optJSONObject("user") ?: JSONObject()
        val creds = PlatformAuthCredentials(
            baseUrl = safeUrl,
            token = token,
            csrf = csrf,
            owner = owner,
        )
        val user = PlatformUserSummary(
            phoneMask = u.optString("phoneMask"),
            status = u.optString("status", "approved"),
            premium = u.optBoolean("premium", false),
            premiumUntil = u.optString("premiumUntil").takeIf { it.isNotBlank() && it != "null" },
        )
        return creds to user
    }

    suspend fun fetchLearnHome(creds: PlatformAuthCredentials): LearnHomeData {
        val homeJson = executeJson(
            url = "${creds.baseUrl}/api/learn/home",
            method = "GET",
            bearerToken = creds.token,
        )
        val stateJson = executeJson(
            url = "${creds.baseUrl}/api/learn/state",
            method = "GET",
            bearerToken = creds.token,
        )

        val stats = homeJson.optJSONObject("stats") ?: JSONObject()
        val streak = homeJson.optJSONObject("streak") ?: JSONObject()
        val sObj = homeJson.optJSONObject("state") ?: stateJson.optJSONObject("state") ?: JSONObject()
        val examsObj = sObj.optJSONObject("exams") ?: JSONObject()
        val masteryObj = sObj.optJSONObject("mastery") ?: JSONObject()
        val masteryMap = buildMap<String, Int> {
            val keys = masteryObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = masteryObj.optInt(k, -1)
                if (v >= 0) put(k, v)
            }
        }

        val weakArr = homeJson.optJSONArray("weak") ?: JSONArray()
        val weakTopics = buildList {
            for (i in 0 until weakArr.length()) {
                val obj = weakArr.optJSONObject(i)
                if (obj != null) {
                    val t = obj.optString("topic")
                    val sc = obj.optInt("score", 50)
                    if (t.isNotBlank()) add(WeakTopicStat(t, sc))
                }
            }
        }

        val missesObj = sObj.optJSONObject("misses") ?: JSONObject()
        val recurringTags = buildList {
            val keys = missesObj.keys()
            while (keys.hasNext()) {
                val concept = keys.next()
                val m = missesObj.optJSONObject(concept) ?: continue
                val count = m.optInt("miss", 0)
                if (!m.optBoolean("resolved", false) && count >= 2) {
                    add(RecurringMistakeTag(concept = concept, count = count))
                }
            }
        }.sortedByDescending { it.count }.take(8)

        val allTopicsArr = stateJson.optJSONArray("allTopics") ?: JSONArray()
        val allTopics = buildList {
            for (i in 0 until allTopicsArr.length()) {
                val t = allTopicsArr.optJSONObject(i) ?: continue
                add(
                    LearnTopicMeta(
                        id = t.optString("id"),
                        subject = t.optString("subject"),
                        grade = t.optInt("grade", 12),
                        title = t.optString("title"),
                    ),
                )
            }
        }

        val subjectsObj = stateJson.optJSONObject("subjects") ?: JSONObject()
        val subjectsMap = buildMap<String, String> {
            val keys = subjectsObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                put(k, subjectsObj.optString(k, k))
            }
        }

        val nextActionObj = homeJson.optJSONObject("nextAction") ?: JSONObject()
        val examDate = homeJson.optString("examDateISO").takeIf { it.isNotBlank() && it != "null" }
        val daysToExam = computeDaysUntil(examDate)

        return LearnHomeData(
            name = homeJson.optString("name").takeIf { it != "null" }.orEmpty(),
            subject = homeJson.optString("subject", "زیست‌شناسی و دروس کنکور"),
            examDateIso = examDate,
            daysToExam = daysToExam,
            streakCurrent = streak.optInt("current", 0),
            streakBest = streak.optInt("best", 0),
            attempts = stats.optInt("totalAttempts", sObj.optInt("attempts", 0)),
            correct = sObj.optInt("correct", 0),
            accuracy = if (stats.has("accuracy") && !stats.isNull("accuracy")) {
                stats.optInt("accuracy", 0)
            } else {
                0
            },
            studyMinutes = stats.optInt("studyMinutes", 0),
            examsCount = examsObj.optInt("count", 0),
            lastExamPct = if (examsObj.has("lastPct") && !examsObj.isNull("lastPct")) {
                examsObj.optInt("lastPct")
            } else {
                null
            },
            insight = homeJson.optString("insight"),
            nextAction = nextActionObj.optString("title"),
            weakTopics = weakTopics,
            recurringMistakes = recurringTags,
            masteryMap = masteryMap,
            allTopics = allTopics,
            subjectsMap = subjectsMap,
        )
    }

    suspend fun fetchNextQuestion(
        creds: PlatformAuthCredentials,
        topic: String? = null,
        subject: String? = null,
        concept: String? = null,
    ): PracticeQuestion {
        val body = JSONObject()
        if (!topic.isNullOrBlank()) body.put("topic", topic)
        if (!subject.isNullOrBlank()) body.put("subject", subject)
        if (!concept.isNullOrBlank()) body.put("concept", concept)

        val j = executeJson(
            url = "${creds.baseUrl}/api/learn/question",
            method = "POST",
            body = body,
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
        val qid = j.optString("questionId")
        val q = j.optJSONObject("question")
            ?: throw CaspierApiException(500, "سؤال معتبر از سرور دریافت نشد.")
        return parseQuestion(qid, q)
    }

    suspend fun submitPracticeAnswer(
        creds: PlatformAuthCredentials,
        questionId: String,
        pickedLetter: String,
        confidence: String,
        elapsedMs: Long,
    ): AnswerFeedback {
        val j = executeJson(
            url = "${creds.baseUrl}/api/learn/answer",
            method = "POST",
            body = JSONObject()
                .put("questionId", questionId)
                .put("pickedLetter", pickedLetter)
                .put("confidence", confidence)
                .put("elapsedMs", elapsedMs.coerceAtLeast(500L)),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
        val diagRaw = j.optJSONObject("diagnosis")
        val diagText = if (diagRaw != null) {
            listOf(diagRaw.optString("labelFa"), diagRaw.optString("nextFa"))
                .filter { it.isNotBlank() }
                .joinToString(" — ")
        } else {
            j.optString("diagnosis")
        }
        return AnswerFeedback(
            correct = j.optBoolean("correct", false),
            correctLetter = j.optString("correctLetter"),
            reasoning = j.optString("reasoning"),
            whyTempting = j.optString("whyTempting"),
            diagnosis = diagText,
            insight = j.optString("insight"),
            conceptTag = j.optString("conceptTag"),
            topic = j.optString("topic"),
            source = j.optString("source").takeIf { it.isNotBlank() && it != "null" },
        )
    }

    suspend fun startTimedExam(
        creds: PlatformAuthCredentials,
        count: Int,
        minutes: Int,
    ): ActiveExam {
        val j = executeJson(
            url = "${creds.baseUrl}/api/learn/exam/start",
            method = "POST",
            body = JSONObject().put("count", count).put("minutes", minutes),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
        val arr = j.optJSONArray("questions") ?: JSONArray()
        val qs = buildList {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                add(parseQuestion(o.optString("id"), o))
            }
        }
        return ActiveExam(
            examId = j.optString("examId"),
            durationSec = j.optInt("durationSec", minutes * 60),
            questions = qs,
        )
    }

    suspend fun submitTimedExam(
        creds: PlatformAuthCredentials,
        examId: String,
        answers: List<String?>,
        times: List<Int>,
    ): ExamResultSummary {
        val ansArr = JSONArray()
        answers.forEach { a -> if (a == null) ansArr.put(JSONObject.NULL) else ansArr.put(a) }
        val timeArr = JSONArray()
        times.forEach { t -> timeArr.put(t) }

        val j = executeJson(
            url = "${creds.baseUrl}/api/learn/exam/submit",
            method = "POST",
            body = JSONObject()
                .put("examId", examId)
                .put("answers", ansArr)
                .put("times", timeArr),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
        val itemsArr = j.optJSONArray("items") ?: JSONArray()
        val items = buildList {
            for (i in 0 until itemsArr.length()) {
                val it = itemsArr.optJSONObject(i) ?: continue
                add(
                    ExamReviewItem(
                        topic = it.optString("topic"),
                        concept = it.optString("conceptTag", it.optString("concept")),
                        stem = it.optString("questionText", it.optString("stem")),
                        correctLetter = it.optString("correctLetter"),
                        pickedLetter = it.optString("picked").takeIf { it.isNotBlank() && it != "null" },
                        correct = it.optBoolean("correct", false),
                        explanation = it.optString("reasoning", it.optString("explanation")),
                    ),
                )
            }
        }
        return ExamResultSummary(
            examId = j.optString("examId"),
            n = j.optInt("n", items.size),
            correct = j.optInt("correct", 0),
            wrong = j.optInt("wrong", 0),
            blank = j.optInt("blank", 0),
            pct = j.optInt("pct", 0),
            konkurPct = j.optInt("konkurPct", 0),
            items = items,
        )
    }

    suspend fun fetchMistakes(creds: PlatformAuthCredentials): List<MistakePattern> {
        val j = executeJson(
            url = "${creds.baseUrl}/api/learn/mistakes",
            method = "GET",
            bearerToken = creds.token,
        )
        val arr = j.optJSONArray("patterns") ?: JSONArray()
        return buildList {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val sample = o.optJSONObject("sample")
                add(
                    MistakePattern(
                        concept = o.optString("conceptTag", o.optString("concept")),
                        topic = o.optString("topic"),
                        missCount = o.optInt("missCount", 1),
                        confidenceWrongCount = o.optInt("daysSinceLastWrong", 0),
                        userLabel = o.optString("topCategory").takeIf { it.isNotBlank() && it != "null" }
                            ?: o.optString("userLabel").takeIf { it.isNotBlank() && it != "null" },
                        sampleStem = sample?.optString("questionText")?.takeIf { it.isNotBlank() },
                        sampleExplanation = sample?.optString("reasoning")?.takeIf { it.isNotBlank() },
                    ),
                )
            }
        }
    }

    suspend fun sendTutorChat(
        creds: PlatformAuthCredentials,
        mode: String,
        message: String,
        history: List<Pair<String, String>>,
        reveal: Boolean = false,
    ): TutorChatResponse {
        val histArr = JSONArray()
        history.takeLast(8).forEach { (r, content) ->
            histArr.put(JSONObject().put("role", r).put("content", content))
        }
        val j = executeJson(
            url = "${creds.baseUrl}/api/tutor/chat",
            method = "POST",
            body = JSONObject()
                .put("mode", mode)
                .put("message", message)
                .put("history", histArr)
                .put("reveal", reveal),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
        val actionsArr = j.optJSONArray("actions") ?: JSONArray()
        val actions = List(actionsArr.length()) { idx -> actionsArr.optString(idx) }.filter { it.isNotBlank() }
        val sourcesArr = j.optJSONArray("sources") ?: JSONArray()
        val sources = List(sourcesArr.length()) { idx -> sourcesArr.optString(idx) }.filter { it.isNotBlank() }
        val linesArr = j.optJSONArray("lines") ?: JSONArray()
        val lines = buildList {
            for (i in 0 until linesArr.length()) {
                val l = linesArr.optJSONObject(i) ?: continue
                add(l.optString("name") to l.optString("number"))
            }
        }
        return TutorChatResponse(
            reply = j.optString("reply"),
            mode = j.optString("mode", mode),
            revealed = j.optBoolean("revealed", reveal),
            crisis = j.optBoolean("crisis", false),
            actions = actions,
            sources = sources,
            crisisLines = lines,
        )
    }

    suspend fun sendTutorPhoto(
        creds: PlatformAuthCredentials,
        base64Jpeg: String,
        reveal: Boolean,
    ): String {
        val j = executeJson(
            url = "${creds.baseUrl}/api/tutor/photo",
            method = "POST",
            body = JSONObject()
                .put("mime", "image/jpeg")
                .put("image", base64Jpeg)
                .put("reveal", reveal),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
        return j.optString("reply")
    }

    suspend fun sendVoiceTurn(
        creds: PlatformAuthCredentials,
        base64Wav: String,
        history: List<Pair<String, String>>,
    ): VoiceChatResponse {
        val histArr = JSONArray()
        history.takeLast(6).forEach { (role, text) ->
            histArr.put(JSONObject().put("role", role).put("content", text))
        }
        val j = executeJson(
            url = "${creds.baseUrl}/api/ai/voice",
            method = "POST",
            body = JSONObject()
                .put("mime", "audio/wav")
                .put("audio", base64Wav)
                .put("live", true)
                .put("history", histArr),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
        return VoiceChatResponse(
            transcript = j.optString("transcript"),
            text = j.optString("text"),
        )
    }

    suspend fun synthesizeTts(creds: PlatformAuthCredentials, text: String): String? {
        return try {
            val j = executeJson(
                url = "${creds.baseUrl}/api/ai/tts",
                method = "POST",
                body = JSONObject().put("text", text.take(850)),
                bearerToken = creds.token,
                csrfToken = creds.csrf,
            )
            j.optString("audio").takeIf { it.length > 120 }
        } catch (_: Throwable) {
            null
        }
    }

    suspend fun fetchCurriculum(creds: PlatformAuthCredentials): CurriculumTreeResponse {
        val j = executeJson(
            url = "${creds.baseUrl}/api/learn/curriculum",
            method = "GET",
            bearerToken = creds.token,
        )
        val subjObj = j.optJSONObject("subjects") ?: JSONObject()
        val subjects = buildMap<String, String> {
            val keys = subjObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                put(k, subjObj.optString(k, k))
            }
        }
        val booksArr = j.optJSONArray("books") ?: JSONArray()
        val books = buildList {
            for (i in 0 until booksArr.length()) {
                val b = booksArr.optJSONObject(i) ?: continue
                val subjCode = b.optString("subject")
                add(
                    CurriculumBook(
                        code = b.optString("code"),
                        title = b.optString("title"),
                        subjectFa = subjects[subjCode] ?: subjCode,
                        grade = b.optInt("grade", 12),
                    ),
                )
            }
        }
        return CurriculumTreeResponse(books = books, subjects = subjects)
    }

    suspend fun searchCurriculum(creds: PlatformAuthCredentials, query: String): CurriculumSearchResponse {
        val encoded = URLEncoder.encode(query.trim(), "UTF-8")
        val j = executeJson(
            url = "${creds.baseUrl}/api/learn/search?q=$encoded&limit=8",
            method = "GET",
            bearerToken = creds.token,
        )
        val lessonsArr = j.optJSONArray("lessons") ?: JSONArray()
        val passagesArr = j.optJSONArray("passages") ?: JSONArray()
        val lessons = buildList {
            for (i in 0 until lessonsArr.length()) {
                val l = lessonsArr.optJSONObject(i) ?: continue
                add(
                    CurriculumLesson(
                        key = l.optString("key", l.optString("lesson_key")),
                        title = l.optString("title", l.optString("lesson_title")),
                        cite = l.optString("cite"),
                    ),
                )
            }
        }
        val passages = buildList {
            for (i in 0 until passagesArr.length()) {
                val p = passagesArr.optJSONObject(i) ?: continue
                add(
                    CurriculumLesson(
                        key = p.optString("key", "p$i"),
                        title = p.optString("excerpt", p.optString("text", p.optString("title"))),
                        cite = p.optString("cite"),
                    ),
                )
            }
        }
        return CurriculumSearchResponse(lessons = lessons, passages = passages)
    }

    suspend fun fetchProfile(creds: PlatformAuthCredentials): StudentProfileView {
        val j = executeJson(
            url = "${creds.baseUrl}/api/profile",
            method = "GET",
            bearerToken = creds.token,
        )
        val p = j.optJSONObject("profile") ?: JSONObject()
        val prefs = p.optJSONObject("prefs") ?: JSONObject()
        val scope = j.optJSONObject("scope") ?: JSONObject()
        val memArr = j.optJSONArray("memory") ?: JSONArray()
        val mem = buildList {
            for (i in 0 until memArr.length()) {
                val m = memArr.optJSONObject(i) ?: continue
                add(
                    StudentMemoryNote(
                        id = m.optString("id"),
                        kind = m.optString("kind", "note"),
                        text = m.optString("text"),
                        source = m.optString("source", "student"),
                    ),
                )
            }
        }
        return StudentProfileView(
            grade = if (p.has("grade") && !p.isNull("grade")) p.optInt("grade") else null,
            stream = p.optString("stream").takeIf { it.isNotBlank() && it != "null" },
            target = p.optString("target").takeIf { it.isNotBlank() && it != "null" },
            label = scope.optString("label"),
            style = prefs.optString("style").takeIf { it.isNotBlank() && it != "null" } ?: "normal",
            needsOnboarding = j.optBoolean("needsOnboarding", false),
            memory = mem,
        )
    }

    suspend fun saveProfile(
        creds: PlatformAuthCredentials,
        isOnboarding: Boolean,
        grade: Int,
        stream: String,
        target: String,
        style: String,
    ) {
        val path = if (isOnboarding) "/api/profile/onboarding" else "/api/profile/update"
        val body = JSONObject()
            .put("grade", grade)
            .put("stream", stream)
            .put("target", target)
            .put("prefs", JSONObject().put("style", style))
        executeJson(
            url = "${creds.baseUrl}$path",
            method = "POST",
            body = body,
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
    }

    suspend fun addMemory(creds: PlatformAuthCredentials, text: String) {
        executeJson(
            url = "${creds.baseUrl}/api/profile/memory",
            method = "POST",
            body = JSONObject().put("text", text.trim()).put("kind", "note"),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
    }

    suspend fun deleteMemory(creds: PlatformAuthCredentials, id: String) {
        executeJson(
            url = "${creds.baseUrl}/api/profile/memory/delete",
            method = "POST",
            body = JSONObject().put("id", id),
            bearerToken = creds.token,
            csrfToken = creds.csrf,
        )
    }

    suspend fun fetchPremiumStatus(creds: PlatformAuthCredentials): PremiumStatusView {
        val j = executeJson(
            url = "${creds.baseUrl}/api/premium",
            method = "GET",
            bearerToken = creds.token,
        )
        val prem = j.optJSONObject("premium") ?: JSONObject()
        val ai = j.optJSONObject("ai") ?: JSONObject()
        val limits = j.optJSONObject("limits") ?: JSONObject()
        return PremiumStatusView(
            active = prem.optBoolean("active", false),
            until = prem.optString("until").takeIf { it.isNotBlank() && it != "null" },
            aiChatReady = ai.optBoolean("chat", true),
            aiVoiceReady = ai.optBoolean("voice", true),
            ttsReady = ai.optBoolean("tts", false),
            dailyChatLimit = limits.optInt("ai", 20),
            dailyVoiceLimit = limits.optInt("voice", 15),
        )
    }

    // ------------------------------------------------------------------ Parsers & Helpers

    private fun parseWaitlist(j: JSONObject): WaitlistState {
        val ansObj = j.optJSONObject("screening_answers") ?: JSONObject()
        val medalsArr = j.optJSONArray("medals")
        val unlockedMap = mutableMapOf<String, Pair<Boolean, String?>>()
        if (medalsArr != null) {
            for (i in 0 until medalsArr.length()) {
                val m = medalsArr.optJSONObject(i) ?: continue
                val id = m.optString("id")
                if (id.isNotBlank()) {
                    unlockedMap[id] = m.optBoolean("unlocked", false) to m.optString("hint")
                }
            }
        }
        val rawInvite = j.optJSONObject("invite")
        val code = j.optString("invite_code").ifBlank { rawInvite?.optString("code").orEmpty() }
        val link = j.optString("invite_link").takeIf { it.isNotBlank() && it != "null" }
            ?: rawInvite?.optString("link")?.takeIf { it.isNotBlank() && it != "null" }

        return WaitlistState(
            channelRequired = j.optBoolean("channel_required", false),
            channelHandle = j.optString("channel_handle", "@CaspierChannel"),
            channelUrl = j.optString("channel_url"),
            channelError = j.optString("channel_error").takeIf { it.isNotBlank() && it != "null" },
            telegramUserId = j.optString("telegram_user_id"),
            phoneNumber = j.optString("phone_number").takeIf { it.isNotBlank() && it != "null" },
            name = j.optString("name", "عضو کاسپیر").ifBlank { "عضو کاسپیر" },
            username = j.optString("username").takeIf { it.isNotBlank() && it != "null" },
            status = j.optString("status", "none"),
            isAdmin = j.optBoolean("is_admin", false),
            releaseMode = j.optString("release_mode", "pre_launch_curated"),
            intakePhase = j.optString("intake_phase", "verify_only"),
            dailyCap = j.optInt("daily_cap", 3),
            policyAccepted = j.optBoolean("policy_accepted", false),
            policySignature = j.optString("policy_signature").takeIf { it.isNotBlank() && it != "null" },
            screeningInvited = j.optBoolean("screening_invited", false),
            screeningOpen = j.optBoolean("screening_open", false),
            screeningStage = j.optString("screening_stage", "not_started"),
            screeningAnswers = ScreeningAnswers(
                goal = ansObj.optString("goal"),
                motivation = ansObj.optString("motivation"),
                evidence = ansObj.optString("evidence"),
                commitment = ansObj.optString("commitment"),
            ),
            aiScore = if (j.has("ai_score") && !j.isNull("ai_score")) j.optInt("ai_score") else null,
            aiVerdict = j.optString("ai_verdict").takeIf { it.isNotBlank() && it != "null" },
            aiSummary = j.optString("ai_summary").takeIf { it.isNotBlank() && it != "null" },
            adminNote = j.optString("admin_note").takeIf { it.isNotBlank() && it != "null" },
            mainAppUnlocked = j.optBoolean("main_app_unlocked", false),
            position = j.optInt("position", 0),
            totalVerified = j.optInt("total_verified", 0),
            referrals = j.optInt("referrals", 0),
            inviteRevealed = j.optBoolean("invite_revealed", false),
            inviteCode = code,
            inviteLink = link,
            medals = defaultMedalDefs(unlockedMap),
            platformUrl = j.optString("platform_url").takeIf { it.isNotBlank() && it != "null" },
        )
    }

    private fun parseQuestion(qid: String, q: JSONObject): PracticeQuestion {
        val optsArr = q.optJSONArray("options") ?: JSONArray()
        val opts = buildList {
            for (i in 0 until optsArr.length()) {
                val o = optsArr.optJSONObject(i) ?: continue
                add(QuestionOption(letter = o.optString("letter"), text = o.optString("text")))
            }
        }
        return PracticeQuestion(
            questionId = qid,
            bankId = q.optString("bankId"),
            topic = q.optString("topic"),
            conceptTag = q.optString("conceptTag", q.optString("concept")),
            difficulty = q.optString("difficulty", "medium"),
            questionText = q.optString("questionText", q.optString("stem")),
            options = opts,
            subject = q.optString("subject").takeIf { it.isNotBlank() && it != "null" },
            source = q.optString("source").takeIf { it.isNotBlank() && it != "null" },
        )
    }

    private fun computeDaysUntil(iso: String?): Int? {
        if (iso.isNullOrBlank()) return null
        return try {
            val clean = iso.trim().substringBefore(".").substringBefore("Z")
            val sdf = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", java.util.Locale.US).apply {
                timeZone = java.util.TimeZone.getTimeZone("UTC")
            }
            val parsed = sdf.parse(clean)
                ?: java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).apply {
                    timeZone = java.util.TimeZone.getTimeZone("UTC")
                }.parse(iso.take(10))
                ?: return null
            val diff = parsed.time - System.currentTimeMillis()
            if (diff <= 0L) 0 else ((diff + 86_399_999L) / 86_400_000L).toInt()
        } catch (_: Throwable) {
            null
        }
    }

    companion object {
        fun toAsciiDigits(input: String): String {
            val sb = StringBuilder(input.length)
            for (ch in input) {
                when (ch) {
                    in '۰'..'۹' -> sb.append(('0'.code + (ch.code - '۰'.code)).toChar())
                    in '٠'..'٩' -> sb.append(('0'.code + (ch.code - '٠'.code)).toChar())
                    else -> sb.append(ch)
                }
            }
            return sb.toString()
        }

        fun normalizeIranPhone(raw: String): String? {
            val ascii = toAsciiDigits(raw).trim()
            val digits = ascii.filter { it.isDigit() }
            val core = when {
                digits.length == 11 && digits.startsWith("09") -> "98${digits.substring(1)}"
                digits.length == 12 && digits.startsWith("989") -> digits
                digits.length == 10 && digits.startsWith("9") -> "98$digits"
                else -> return null
            }
            return "+$core"
        }

        fun maskPhone(phone: String?): String {
            val d = toAsciiDigits(phone.orEmpty()).filter { it.isDigit() }
            if (d.length < 7) return phone.orEmpty()
            val local = if (d.startsWith("98") && d.length == 12) "0${d.substring(2)}" else d
            return if (local.length >= 11) {
                "${local.substring(0, 4)} *** ${local.substring(local.length - 4)}"
            } else {
                local
            }
        }
    }
}
