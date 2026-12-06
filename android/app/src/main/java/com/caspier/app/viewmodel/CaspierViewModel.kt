package com.caspier.app.viewmodel

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.caspier.app.media.AudioPlaybackHelper
import com.caspier.app.media.VoiceRecorderHelper
import com.caspier.app.model.ActiveExam
import com.caspier.app.model.AnswerFeedback
import com.caspier.app.model.CurriculumBook
import com.caspier.app.model.CurriculumLesson
import com.caspier.app.model.ExamResultSummary
import com.caspier.app.model.LearnHomeData
import com.caspier.app.model.MistakePattern
import com.caspier.app.model.PracticeQuestion
import com.caspier.app.model.PremiumStatusView
import com.caspier.app.model.RelayMessage
import com.caspier.app.model.StudentProfileView
import com.caspier.app.model.TutorChatMessage
import com.caspier.app.model.WaitlistState
import com.caspier.app.model.WorkspaceNote
import com.caspier.app.network.CaspierApiClient
import com.caspier.app.network.CaspierApiException
import com.caspier.app.security.SessionVault
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

enum class UiPhase {
    LOGIN,
    OFFLINE_ERROR,
    GATE_AND_WAITLIST,
    MAIN_APP,
}

enum class MainTab {
    HOME,
    PRACTICE,
    TUTOR,
    PROGRESS,
    PROFILE,
}

enum class PracticeMode {
    ADAPTIVE,
    EXAM,
    MISTAKES,
}

enum class LoginStep {
    PHONE_ENTRY,
    OTP_VERIFY,
}

data class CaspierUiState(
    val showSplash: Boolean = true,
    val phase: UiPhase = UiPhase.LOGIN,
    val configReady: Boolean = true,
    val botUsername: String = "CaspierBot",
    val isRefreshing: Boolean = false,
    val isMutating: Boolean = false,
    val bannerMessage: String? = null,
    // Login state
    val loginStep: LoginStep = LoginStep.PHONE_ENTRY,
    val phoneInput: String = "",
    val normalizedPhone: String = "",
    val otpInput: String = "",
    val resendSecondsLeft: Int = 0,
    val loginError: String? = null,
    val loginInfo: String? = null,
    val requiredChannelUrl: String? = null,
    val requiredChannelHandle: String? = null,
    // Waitlist / Gate state
    val waitlist: WaitlistState? = null,
    val policyAgreed: Boolean = false,
    val policySignature: String = "",
    val screeningStep: Int = 0,
    val goalDraft: String = "",
    val motivationDraft: String = "",
    val commitmentDraft: String = "",
    val relayMessages: List<RelayMessage> = emptyList(),
    val relayDraft: String = "",
    val workspaceNotes: List<WorkspaceNote> = emptyList(),
    val noteTitleDraft: String = "",
    val noteBodyDraft: String = "",
    val noteAnalysisPreview: String? = null,
    // Main App state (ONLY populated when main_app_unlocked == true + valid bridge session)
    val activeTab: MainTab = MainTab.HOME,
    val practiceMode: PracticeMode = PracticeMode.ADAPTIVE,
    val learnHome: LearnHomeData = LearnHomeData(),
    val dailyGoalMinutes: Int = 90,
    val focusPresetMinutes: Int = 25,
    val focusSecondsLeft: Int = 25 * 60,
    val focusRunning: Boolean = false,
    // Practice & Exam state
    val selectedSubjectFilter: String? = null,
    val selectedTopicFilter: String? = null,
    val currentQuestion: PracticeQuestion? = null,
    val selectedLetter: String? = null,
    val selectedConfidence: String = "think",
    val answerFeedback: AnswerFeedback? = null,
    val activeExam: ActiveExam? = null,
    val examIndex: Int = 0,
    val examAnswers: List<String?> = emptyList(),
    val examPerQSeconds: List<Int> = emptyList(),
    val examRemainingSec: Int = 0,
    val examResult: ExamResultSummary? = null,
    val mistakePatterns: List<MistakePattern> = emptyList(),
    // AI Tutor + Photo + Voice state
    val tutorMode: String = "socratic",
    val tutorInput: String = "",
    val tutorMessages: List<TutorChatMessage> = defaultTutorGreeting("socratic"),
    val tutorCrisisLines: List<Pair<String, String>> = emptyList(),
    val isVoiceRecording: Boolean = false,
    val voiceAmplitude: Float = 0f,
    val isPlayingTts: Boolean = false,
    // Progress & Curriculum state
    val curriculumBooks: List<CurriculumBook> = emptyList(),
    val curriculumQuery: String = "",
    val searchLessons: List<CurriculumLesson> = emptyList(),
    val searchPassages: List<CurriculumLesson> = emptyList(),
    // Profile & Premium state
    val studentProfile: StudentProfileView = StudentProfileView(),
    val memoryDraft: String = "",
    val premiumStatus: PremiumStatusView = PremiumStatusView(),
)

private fun defaultTutorGreeting(mode: String): List<TutorChatMessage> {
    val text = if (mode == "counsel") {
        "سلام رفیق کنکوری! هر استرس، افت انگیزه یا سردرگمی تو برنامه‌ریزی داری این‌جا بگو تا قدم‌به‌قدم جمع‌وجورش کنیم."
    } else {
        "سلام! من معلم سقراطی کاسپیر هستم. هر سؤال درسی داری بپرس یا عکسش رو بفرست؛ به‌جای جواب خشک، مرحله‌ای کمکت می‌کنم تا خودت به راه‌حل برسی."
    }
    return listOf(
        TutorChatMessage(
            id = "welcome-$mode",
            role = "assistant",
            text = text,
            actions = if (mode == "counsel") {
                listOf("یه برنامه‌ی سبک برای امروز", "برای استرس امتحان چی‌کار کنم؟")
            } else {
                listOf("چطور مرور فاصله‌دار رو شروع کنم؟", "یک نکتهٔ کلیدی کنکوری بگو")
            },
        ),
    )
}

class CaspierViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val vault = SessionVault(appContext)
    private val api = CaspierApiClient(appContext)
    private val voiceRecorder = VoiceRecorderHelper()

    private val _uiState = MutableStateFlow(
        CaspierUiState(
            configReady = api.isConfigured(),
            botUsername = api.botUsername(),
            dailyGoalMinutes = vault.dailyGoalMinutes,
        ),
    )
    val uiState: StateFlow<CaspierUiState> = _uiState.asStateFlow()

    private val _toastEvents = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val toastEvents: SharedFlow<String> = _toastEvents.asSharedFlow()

    private var resendJob: Job? = null
    private var focusTimerJob: Job? = null
    private var examTimerJob: Job? = null
    private var questionShownAtMs: Long = System.currentTimeMillis()

    init {
        bootstrap()
    }

    private fun bootstrap() {
        viewModelScope.launch {
            launch {
                delay(1150)
                _uiState.update { it.copy(showSplash = false) }
            }

            if (!api.isConfigured()) {
                _uiState.update {
                    it.copy(
                        configReady = false,
                        phase = UiPhase.LOGIN,
                        loginError = "آدرس سرور در ساخت اپلیکیشن تنظیم نشده است.",
                    )
                }
                return@launch
            }

            val savedToken = vault.botToken
            if (savedToken.isBlank()) {
                vault.wipePlatformCredentials()
                _uiState.update { it.copy(phase = UiPhase.LOGIN) }
                return@launch
            }

            loadWaitlistSession(checkChannel = false)
        }
    }

    fun emitToast(msg: String) {
        _toastEvents.tryEmit(msg)
    }

    fun dismissBanner() {
        _uiState.update { it.copy(bannerMessage = null) }
    }

    fun retryConnection() {
        val tok = vault.botToken
        if (tok.isBlank()) {
            _uiState.update {
                it.copy(
                    phase = if (api.isOnline()) UiPhase.LOGIN else UiPhase.OFFLINE_ERROR,
                    loginError = null,
                )
            }
        } else {
            loadWaitlistSession(checkChannel = true)
        }
    }

    // ------------------------------------------------------------------ Login & OTP

    fun onPhoneChange(valStr: String) {
        _uiState.update {
            it.copy(
                phoneInput = valStr,
                loginError = null,
                requiredChannelUrl = null,
                requiredChannelHandle = null,
            )
        }
    }

    fun onOtpChange(valStr: String) {
        val clean = CaspierApiClient.toAsciiDigits(valStr).filter { it.isDigit() }.take(6)
        _uiState.update { it.copy(otpInput = clean, loginError = null) }
    }

    fun backToPhoneStep() {
        resendJob?.cancel()
        _uiState.update {
            it.copy(
                loginStep = LoginStep.PHONE_ENTRY,
                otpInput = "",
                resendSecondsLeft = 0,
                loginError = null,
                loginInfo = null,
            )
        }
    }

    fun sendOtp() {
        val current = _uiState.value
        if (current.isMutating) return
        val normalized = CaspierApiClient.normalizeIranPhone(current.phoneInput)
        if (normalized == null) {
            _uiState.update {
                it.copy(loginError = "شماره همراه معتبر ایران (مثلاً ۰۹۱۲۳۴۵۶۷۸۹) را وارد کنید.")
            }
            return
        }

        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isMutating = true,
                    loginError = null,
                    loginInfo = null,
                    requiredChannelUrl = null,
                    requiredChannelHandle = null,
                )
            }
            try {
                api.sendOtp(normalized)
                _uiState.update {
                    it.copy(
                        isMutating = false,
                        loginStep = LoginStep.OTP_VERIFY,
                        normalizedPhone = normalized,
                        otpInput = "",
                        loginInfo = "کد ورود ۶ رقمی به تلگرام شما ارسال شد.",
                    )
                }
                startResendCountdown()
            } catch (e: CaspierApiException) {
                if (e.isNetworkError) {
                    _uiState.update { it.copy(isMutating = false, phase = UiPhase.OFFLINE_ERROR) }
                } else {
                    _uiState.update {
                        it.copy(
                            isMutating = false,
                            loginError = e.message,
                            requiredChannelUrl = if (e.channelRequired) e.channelUrl else null,
                            requiredChannelHandle = if (e.channelRequired) e.channelHandle else null,
                        )
                    }
                }
            }
        }
    }

    fun verifyOtp() {
        val current = _uiState.value
        if (current.isMutating) return
        if (current.otpInput.length != 6) {
            _uiState.update { it.copy(loginError = "کد تأیید باید ۶ رقم باشد.") }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true, loginError = null) }
            try {
                val res = api.verifyOtp(current.normalizedPhone.ifBlank { current.phoneInput }, current.otpInput)
                vault.botToken = res.sessionToken
                vault.savedPhoneMask = CaspierApiClient.maskPhone(current.normalizedPhone.ifBlank { current.phoneInput })
                resendJob?.cancel()
                _uiState.update {
                    it.copy(
                        isMutating = false,
                        otpInput = "",
                        loginInfo = null,
                        loginError = null,
                    )
                }
                loadWaitlistSession(checkChannel = false)
            } catch (e: CaspierApiException) {
                if (e.isNetworkError) {
                    _uiState.update { it.copy(isMutating = false, phase = UiPhase.OFFLINE_ERROR) }
                } else {
                    _uiState.update { it.copy(isMutating = false, loginError = e.message) }
                }
            }
        }
    }

    private fun startResendCountdown() {
        resendJob?.cancel()
        resendJob = viewModelScope.launch {
            for (sec in 60 downTo 1) {
                _uiState.update { it.copy(resendSecondsLeft = sec) }
                delay(1000)
            }
            _uiState.update { it.copy(resendSecondsLeft = 0) }
        }
    }

    // ------------------------------------------------------------------ Waitlist, Gate & Bridge

    fun refreshWaitlist(checkChannel: Boolean = true) {
        loadWaitlistSession(checkChannel = checkChannel)
    }

    private fun loadWaitlistSession(checkChannel: Boolean) {
        val token = vault.botToken
        if (token.isBlank()) {
            purgeMainAppMemory()
            _uiState.update { it.copy(phase = UiPhase.LOGIN) }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isRefreshing = true) }
            try {
                val wl = api.fetchWaitlist(token, checkChannel = checkChannel)
                applyWaitlistState(wl)
            } catch (e: CaspierApiException) {
                handleGateException(e)
            } finally {
                _uiState.update { it.copy(isRefreshing = false) }
            }
        }
    }

    private suspend fun applyWaitlistState(wl: WaitlistState) {
        val current = _uiState.value
        val step = when (wl.screeningStage) {
            "q_motivation" -> 1
            "q_commitment" -> 2
            else -> current.screeningStep.coerceIn(0, 2)
        }
        _uiState.update {
            it.copy(
                waitlist = wl,
                policySignature = if (it.policySignature.isBlank()) (wl.policySignature ?: wl.name) else it.policySignature,
                policyAgreed = it.policyAgreed || wl.policyAccepted,
                screeningStep = step,
                goalDraft = it.goalDraft.ifBlank { wl.screeningAnswers.goal },
                motivationDraft = it.motivationDraft.ifBlank { wl.screeningAnswers.motivation },
                commitmentDraft = it.commitmentDraft.ifBlank { wl.screeningAnswers.commitment },
            )
        }

        // Strict isolation: waitlisted / unaccepted / channel-blocked users NEVER hold platform data or view Main App
        if (wl.channelRequired || !wl.policyAccepted || !wl.mainAppUnlocked) {
            purgeMainAppMemory()
            _uiState.update { it.copy(phase = UiPhase.GATE_AND_WAITLIST) }
            loadWaitlistAuxiliary()
            return
        }

        // Waitlist unlocked & policy accepted -> securely bridge into Native Main App
        ensureMainAppSession(wl)
    }

    private suspend fun ensureMainAppSession(wl: WaitlistState) {
        val botToken = vault.botToken
        if (botToken.isBlank()) {
            purgeMainAppMemory()
            _uiState.update { it.copy(phase = UiPhase.LOGIN) }
            return
        }

        try {
            var creds = vault.getPlatformCredentials()
            if (creds == null) {
                val bridge = api.requestAppBridgeTicket(botToken)
                val (newCreds, _) = api.exchangeBridgeTicket(bridge.platformUrl, bridge.ticket)
                vault.savePlatformCredentials(newCreds)
                creds = newCreds
            }

            // Load core student state; if stored platform session expired (401), re-bridge once cleanly
            val home = try {
                api.fetchLearnHome(creds)
            } catch (e: CaspierApiException) {
                if (e.statusCode == 401) {
                    vault.wipePlatformCredentials()
                    val bridge = api.requestAppBridgeTicket(botToken)
                    val (freshCreds, _) = api.exchangeBridgeTicket(bridge.platformUrl, bridge.ticket)
                    vault.savePlatformCredentials(freshCreds)
                    creds = freshCreds
                    api.fetchLearnHome(freshCreds)
                } else {
                    throw e
                }
            }

            val finalCreds = creds!!
            val profile = runCatching { api.fetchProfile(finalCreds) }.getOrDefault(StudentProfileView())
            val premium = runCatching { api.fetchPremiumStatus(finalCreds) }.getOrDefault(PremiumStatusView())
            val books = runCatching { api.fetchCurriculum(finalCreds).books }.getOrDefault(emptyList())

            _uiState.update {
                it.copy(
                    phase = UiPhase.MAIN_APP,
                    waitlist = wl,
                    learnHome = home,
                    studentProfile = profile,
                    premiumStatus = premium,
                    curriculumBooks = books,
                )
            }
            loadWaitlistAuxiliary()
        } catch (e: CaspierApiException) {
            if (e.notApproved || e.statusCode == 403) {
                purgeMainAppMemory()
                _uiState.update {
                    it.copy(
                        phase = UiPhase.GATE_AND_WAITLIST,
                        bannerMessage = e.message,
                    )
                }
            } else if (e.isNetworkError) {
                _uiState.update { it.copy(phase = UiPhase.OFFLINE_ERROR) }
            } else {
                _uiState.update {
                    it.copy(
                        phase = UiPhase.GATE_AND_WAITLIST,
                        bannerMessage = e.message,
                    )
                }
            }
        }
    }

    private fun loadWaitlistAuxiliary() {
        val tok = vault.botToken
        if (tok.isBlank()) return
        viewModelScope.launch {
            val msgs = runCatching { api.fetchRelayMessages(tok) }.getOrNull()
            val notes = runCatching { api.fetchWorkspaceNotes(tok) }.getOrNull()
            _uiState.update {
                it.copy(
                    relayMessages = msgs ?: it.relayMessages,
                    workspaceNotes = notes ?: it.workspaceNotes,
                )
            }
        }
    }

    private fun purgeMainAppMemory() {
        vault.wipePlatformCredentials()
        focusTimerJob?.cancel()
        examTimerJob?.cancel()
        AudioPlaybackHelper.stop()
        voiceRecorder.cancel()
        _uiState.update {
            it.copy(
                activeTab = MainTab.HOME,
                learnHome = LearnHomeData(),
                currentQuestion = null,
                answerFeedback = null,
                activeExam = null,
                examResult = null,
                mistakePatterns = emptyList(),
                tutorMessages = defaultTutorGreeting("socratic"),
                curriculumBooks = emptyList(),
                searchLessons = emptyList(),
                searchPassages = emptyList(),
                studentProfile = StudentProfileView(),
                premiumStatus = PremiumStatusView(),
                focusRunning = false,
            )
        }
    }

    private fun handleGateException(e: CaspierApiException) {
        when {
            e.isNetworkError -> _uiState.update { it.copy(phase = UiPhase.OFFLINE_ERROR) }
            e.statusCode == 401 -> {
                vault.wipeAll()
                purgeMainAppMemory()
                _uiState.update {
                    it.copy(
                        phase = UiPhase.LOGIN,
                        loginStep = LoginStep.PHONE_ENTRY,
                        waitlist = null,
                        loginError = e.message,
                    )
                }
            }
            else -> emitToast(e.message)
        }
    }

    // ------------------------------------------------------------------ Gate Actions

    fun setPolicyAgreed(agreed: Boolean) {
        _uiState.update { it.copy(policyAgreed = agreed) }
    }

    fun setPolicySignature(sig: String) {
        _uiState.update { it.copy(policySignature = sig) }
    }

    fun submitPolicy() {
        val s = _uiState.value
        val tok = vault.botToken
        if (tok.isBlank() || s.isMutating) return
        if (!s.policyAgreed) {
            emitToast("لطفاً ابتدا مطالعه و پذیرش منشور کاسپیر را تیک بزنید.")
            return
        }
        val cleanSig = s.policySignature.trim()
        if (cleanSig.length < 3) {
            emitToast("امضای دیجیتال باید حداقل ۳ نویسه (نام کامل شما) باشد.")
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val updated = api.signPolicy(tok, cleanSig)
                applyWaitlistState(updated)
                emitToast("منشور کاسپیر با موفقیت امضا و ثبت شد.")
            } catch (e: CaspierApiException) {
                handleGateException(e)
            } finally {
                _uiState.update { it.copy(isMutating = false) }
            }
        }
    }

    fun updateGoalDraft(v: String) {
        _uiState.update { it.copy(goalDraft = v) }
    }

    fun updateMotivationDraft(v: String) {
        _uiState.update { it.copy(motivationDraft = v) }
    }

    fun updateCommitmentDraft(v: String) {
        _uiState.update { it.copy(commitmentDraft = v) }
    }

    fun goToScreeningStep(idx: Int) {
        _uiState.update { it.copy(screeningStep = idx.coerceIn(0, 2)) }
    }

    fun prevScreeningStep() {
        _uiState.update { it.copy(screeningStep = (it.screeningStep - 1).coerceAtLeast(0)) }
    }

    fun nextOrSubmitScreening() {
        val s = _uiState.value
        when (s.screeningStep) {
            0 -> {
                if (s.goalDraft.trim().length < 25) {
                    emitToast("برای مرحله اول حداقل ۲۵ نویسه توضیح دقیق بنویسید.")
                    return
                }
                _uiState.update { it.copy(screeningStep = 1) }
            }
            1 -> {
                if (s.motivationDraft.trim().length < 25) {
                    emitToast("برای مرحله دوم حداقل ۲۵ نویسه توضیح دقیق بنویسید.")
                    return
                }
                _uiState.update { it.copy(screeningStep = 2) }
            }
            else -> {
                if (s.commitmentDraft.trim().length < 20) {
                    emitToast("برای تعهد حضور حداقل ۲۰ نویسه بنویسید.")
                    return
                }
                val tok = vault.botToken
                if (tok.isBlank() || s.isMutating) return
                viewModelScope.launch {
                    _uiState.update { it.copy(isMutating = true) }
                    try {
                        val updated = api.submitScreening(tok, s.goalDraft, s.motivationDraft, s.commitmentDraft)
                        applyWaitlistState(updated)
                        emitToast("پاسخ‌های ارزیابی ثبت و به صف بررسی ارسال شد.")
                    } catch (e: CaspierApiException) {
                        handleGateException(e)
                    } finally {
                        _uiState.update { it.copy(isMutating = false) }
                    }
                }
            }
        }
    }

    fun revealInvite() {
        val tok = vault.botToken
        if (tok.isBlank() || _uiState.value.isMutating) return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val updated = api.revealInvite(tok)
                applyWaitlistState(updated)
                emitToast("کد دعوت اختصاصی شما فعال شد.")
            } catch (e: CaspierApiException) {
                handleGateException(e)
            } finally {
                _uiState.update { it.copy(isMutating = false) }
            }
        }
    }

    fun runAdminSelfTest() {
        val tok = vault.botToken
        if (tok.isBlank() || _uiState.value.isMutating) return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val updated = api.adminSelfTest(tok, resetPolicy = false)
                applyWaitlistState(updated)
                emitToast("آزمون چرخهٔ کامل گزینش مدیر به‌روزرسانی شد.")
            } catch (e: CaspierApiException) {
                handleGateException(e)
            } finally {
                _uiState.update { it.copy(isMutating = false) }
            }
        }
    }

    fun optOut() {
        val tok = vault.botToken
        if (tok.isBlank() || _uiState.value.isMutating) return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                api.optOut(tok)
                vault.wipeAll()
                purgeMainAppMemory()
                _uiState.update {
                    it.copy(
                        isMutating = false,
                        phase = UiPhase.LOGIN,
                        loginStep = LoginStep.PHONE_ENTRY,
                        waitlist = null,
                    )
                }
                emitToast("پرونده با موفقیت حذف شد.")
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handleGateException(e)
            }
        }
    }

    fun signOut() {
        vault.wipeAll()
        purgeMainAppMemory()
        _uiState.update {
            it.copy(
                phase = UiPhase.LOGIN,
                loginStep = LoginStep.PHONE_ENTRY,
                otpInput = "",
                waitlist = null,
                loginError = null,
            )
        }
    }

    // ------------------------------------------------------------------ Relay & Notes Studio

    fun updateRelayDraft(v: String) {
        _uiState.update { it.copy(relayDraft = v) }
    }

    fun refreshRelay() {
        val tok = vault.botToken
        if (tok.isBlank()) return
        viewModelScope.launch {
            runCatching { api.fetchRelayMessages(tok) }
                .onSuccess { msgs -> _uiState.update { it.copy(relayMessages = msgs) } }
        }
    }

    fun sendRelay() {
        val tok = vault.botToken
        val text = _uiState.value.relayDraft.trim()
        if (tok.isBlank() || text.isBlank() || _uiState.value.isMutating) return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                api.sendRelayMessage(tok, text)
                val msgs = api.fetchRelayMessages(tok)
                _uiState.update { it.copy(relayDraft = "", relayMessages = msgs, isMutating = false) }
                emitToast("پیام مستقیم شما برای مدیریت ارسال شد.")
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handleGateException(e)
            }
        }
    }

    fun updateNoteTitleDraft(v: String) {
        _uiState.update { it.copy(noteTitleDraft = v) }
    }

    fun updateNoteBodyDraft(v: String) {
        _uiState.update { it.copy(noteBodyDraft = v) }
    }

    fun analyzeAndSaveNote() {
        val tok = vault.botToken
        val title = _uiState.value.noteTitleDraft.trim()
        val body = _uiState.value.noteBodyDraft.trim()
        if (tok.isBlank() || _uiState.value.isMutating) return
        if (title.isBlank() || body.length < 8) {
            emitToast("عنوان و متن یادداشت (حداقل ۸ نویسه) را وارد کنید.")
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val analysis = runCatching { api.analyzeWorkspaceText(tok, body) }.getOrNull()
                api.createWorkspaceNote(tok, title, body, analysis)
                val list = api.fetchWorkspaceNotes(tok)
                _uiState.update {
                    it.copy(
                        workspaceNotes = list,
                        noteTitleDraft = "",
                        noteBodyDraft = "",
                        noteAnalysisPreview = analysis,
                        isMutating = false,
                    )
                }
                emitToast("یادداشت در کارپوشه ذخیره شد.")
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handleGateException(e)
            }
        }
    }

    fun deleteWorkspaceNote(id: Long) {
        val tok = vault.botToken
        if (tok.isBlank() || _uiState.value.isMutating) return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                api.deleteWorkspaceNote(tok, id)
                val list = api.fetchWorkspaceNotes(tok)
                _uiState.update { it.copy(workspaceNotes = list, isMutating = false) }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handleGateException(e)
            }
        }
    }

    // ------------------------------------------------------------------ Main App Navigation & Focus Timer

    fun selectTab(tab: MainTab) {
        val s = _uiState.value
        if (s.phase != UiPhase.MAIN_APP || s.waitlist?.mainAppUnlocked != true) return
        _uiState.update { it.copy(activeTab = tab) }
        when (tab) {
            MainTab.HOME -> refreshMainHome()
            MainTab.PRACTICE -> {
                if (s.practiceMode == PracticeMode.ADAPTIVE && s.currentQuestion == null) {
                    loadNextQuestion()
                } else if (s.practiceMode == PracticeMode.MISTAKES && s.mistakePatterns.isEmpty()) {
                    loadMistakes()
                }
            }
            MainTab.PROGRESS -> {
                if (s.curriculumBooks.isEmpty()) loadCurriculum()
            }
            MainTab.PROFILE -> loadWaitlistAuxiliary()
            else -> Unit
        }
    }

    fun adjustDailyGoal(deltaMin: Int) {
        val next = (_uiState.value.dailyGoalMinutes + deltaMin).coerceIn(15, 480)
        vault.dailyGoalMinutes = next
        _uiState.update { it.copy(dailyGoalMinutes = next) }
    }

    fun setFocusPreset(minutes: Int) {
        focusTimerJob?.cancel()
        _uiState.update {
            it.copy(
                focusPresetMinutes = minutes,
                focusSecondsLeft = minutes * 60,
                focusRunning = false,
            )
        }
    }

    fun toggleFocusTimer() {
        val running = _uiState.value.focusRunning
        if (running) {
            focusTimerJob?.cancel()
            _uiState.update { it.copy(focusRunning = false) }
            return
        }
        if (_uiState.value.focusSecondsLeft <= 0) {
            _uiState.update { it.copy(focusSecondsLeft = it.focusPresetMinutes * 60) }
        }
        _uiState.update { it.copy(focusRunning = true) }
        focusTimerJob?.cancel()
        focusTimerJob = viewModelScope.launch {
            while (_uiState.value.focusRunning && _uiState.value.focusSecondsLeft > 0) {
                delay(1000)
                _uiState.update { state ->
                    val nextSec = (state.focusSecondsLeft - 1).coerceAtLeast(0)
                    state.copy(
                        focusSecondsLeft = nextSec,
                        focusRunning = nextSec > 0 && state.focusRunning,
                    )
                }
            }
            if (_uiState.value.focusSecondsLeft == 0) {
                emitToast("آفرین! بلوک تمرکز به پایان رسید؛ یک استراحت کوتاه بگیر.")
            }
        }
    }

    fun resetFocusTimer() {
        focusTimerJob?.cancel()
        _uiState.update {
            it.copy(
                focusSecondsLeft = it.focusPresetMinutes * 60,
                focusRunning = false,
            )
        }
    }

    fun refreshMainHome() {
        val creds = vault.getPlatformCredentials() ?: return
        viewModelScope.launch {
            try {
                val home = api.fetchLearnHome(creds)
                _uiState.update { it.copy(learnHome = home) }
            } catch (e: CaspierApiException) {
                handlePlatformError(e)
            }
        }
    }

    // ------------------------------------------------------------------ Practice, Exam & Mistake Lab

    fun selectPracticeMode(mode: PracticeMode) {
        _uiState.update { it.copy(practiceMode = mode) }
        when (mode) {
            PracticeMode.ADAPTIVE -> if (_uiState.value.currentQuestion == null) loadNextQuestion()
            PracticeMode.MISTAKES -> loadMistakes()
            PracticeMode.EXAM -> Unit
        }
    }

    fun startWeakTopicPractice(topic: String) {
        _uiState.update {
            it.copy(
                activeTab = MainTab.PRACTICE,
                practiceMode = PracticeMode.ADAPTIVE,
                selectedTopicFilter = topic,
                selectedSubjectFilter = null,
            )
        }
        loadNextQuestion(topic = topic)
    }

    fun setSubjectFilter(subjectKey: String?) {
        _uiState.update { it.copy(selectedSubjectFilter = subjectKey, selectedTopicFilter = null) }
        loadNextQuestion(subject = subjectKey)
    }

    fun loadNextQuestion(
        topic: String? = _uiState.value.selectedTopicFilter,
        subject: String? = _uiState.value.selectedSubjectFilter,
        concept: String? = null,
    ) {
        val creds = vault.getPlatformCredentials() ?: return
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isMutating = true,
                    answerFeedback = null,
                    selectedLetter = null,
                )
            }
            try {
                val q = api.fetchNextQuestion(creds, topic = topic, subject = subject, concept = concept)
                questionShownAtMs = System.currentTimeMillis()
                _uiState.update { it.copy(currentQuestion = q, isMutating = false) }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun pickOption(letter: String) {
        if (_uiState.value.answerFeedback != null) return
        _uiState.update { it.copy(selectedLetter = letter) }
    }

    fun pickConfidence(conf: String) {
        if (_uiState.value.answerFeedback != null) return
        _uiState.update { it.copy(selectedConfidence = conf) }
    }

    fun submitAnswer() {
        val s = _uiState.value
        val q = s.currentQuestion ?: return
        val letter = s.selectedLetter ?: run {
            emitToast("ابتدا یک گزینه را انتخاب کنید.")
            return
        }
        val creds = vault.getPlatformCredentials() ?: return
        val elapsed = (System.currentTimeMillis() - questionShownAtMs).coerceAtLeast(1000L)

        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val fb = api.submitPracticeAnswer(creds, q.questionId, letter, s.selectedConfidence, elapsed)
                _uiState.update { it.copy(answerFeedback = fb, isMutating = false) }
                refreshMainHome()
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun startTimedExam(count: Int, minutes: Int) {
        val creds = vault.getPlatformCredentials() ?: return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true, examResult = null) }
            try {
                val ex = api.startTimedExam(creds, count, minutes)
                _uiState.update {
                    it.copy(
                        isMutating = false,
                        activeExam = ex,
                        examIndex = 0,
                        examAnswers = List(ex.questions.size) { null },
                        examPerQSeconds = List(ex.questions.size) { 0 },
                        examRemainingSec = ex.durationSec,
                    )
                }
                startExamTimer()
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    private fun startExamTimer() {
        examTimerJob?.cancel()
        examTimerJob = viewModelScope.launch {
            while (_uiState.value.activeExam != null && _uiState.value.examRemainingSec > 0) {
                delay(1000)
                _uiState.update { state ->
                    val idx = state.examIndex.coerceIn(0, maxOf(0, state.examPerQSeconds.size - 1))
                    val nextTimes = state.examPerQSeconds.toMutableList()
                    if (idx < nextTimes.size) nextTimes[idx] = nextTimes[idx] + 1
                    state.copy(
                        examRemainingSec = (state.examRemainingSec - 1).coerceAtLeast(0),
                        examPerQSeconds = nextTimes,
                    )
                }
            }
            if (_uiState.value.activeExam != null && _uiState.value.examRemainingSec == 0) {
                submitActiveExam()
            }
        }
    }

    fun setExamQuestionIndex(idx: Int) {
        val ex = _uiState.value.activeExam ?: return
        _uiState.update { it.copy(examIndex = idx.coerceIn(0, maxOf(0, ex.questions.size - 1))) }
    }

    fun answerExamQuestion(letter: String) {
        _uiState.update { s ->
            val list = s.examAnswers.toMutableList()
            if (s.examIndex in list.indices) {
                list[s.examIndex] = if (list[s.examIndex] == letter) null else letter
            }
            s.copy(examAnswers = list)
        }
    }

    fun submitActiveExam() {
        val s = _uiState.value
        val ex = s.activeExam ?: return
        val creds = vault.getPlatformCredentials() ?: return
        examTimerJob?.cancel()
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val res = api.submitTimedExam(creds, ex.examId, s.examAnswers, s.examPerQSeconds)
                _uiState.update {
                    it.copy(
                        isMutating = false,
                        activeExam = null,
                        examResult = res,
                    )
                }
                refreshMainHome()
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun clearExamResult() {
        _uiState.update { it.copy(examResult = null) }
    }

    fun loadMistakes() {
        val creds = vault.getPlatformCredentials() ?: return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val list = api.fetchMistakes(creds)
                _uiState.update { it.copy(mistakePatterns = list, isMutating = false) }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    // ------------------------------------------------------------------ AI Tutor, Photo & Voice

    fun switchTutorMode(mode: String) {
        if (mode == _uiState.value.tutorMode) return
        _uiState.update {
            it.copy(
                tutorMode = mode,
                tutorMessages = defaultTutorGreeting(mode),
                tutorCrisisLines = emptyList(),
            )
        }
    }

    fun updateTutorInput(v: String) {
        _uiState.update { it.copy(tutorInput = v) }
    }

    fun sendTutorMessage(overrideText: String? = null, reveal: Boolean = false) {
        val s = _uiState.value
        val text = (overrideText ?: s.tutorInput).trim()
        if (text.isBlank() || s.isMutating) return
        val creds = vault.getPlatformCredentials() ?: return

        val history = s.tutorMessages.takeLast(8).map { it.role to it.text }
        val userMsg = TutorChatMessage(id = UUID.randomUUID().toString(), role = "user", text = text)
        _uiState.update {
            it.copy(
                tutorMessages = it.tutorMessages + userMsg,
                tutorInput = if (overrideText == null) "" else it.tutorInput,
                isMutating = true,
            )
        }

        viewModelScope.launch {
            try {
                val resp = api.sendTutorChat(creds, s.tutorMode, text, history, reveal = reveal)
                val botMsg = TutorChatMessage(
                    id = UUID.randomUUID().toString(),
                    role = "assistant",
                    text = resp.reply,
                    actions = resp.actions,
                    sources = resp.sources,
                    isCrisis = resp.crisis,
                )
                _uiState.update {
                    it.copy(
                        tutorMessages = it.tutorMessages + botMsg,
                        tutorCrisisLines = if (resp.crisis) resp.crisisLines else it.tutorCrisisLines,
                        isMutating = false,
                    )
                }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun submitQuestionPhoto(base64Jpeg: String, reveal: Boolean = false) {
        val creds = vault.getPlatformCredentials() ?: return
        val userMsg = TutorChatMessage(
            id = UUID.randomUUID().toString(),
            role = "user",
            text = if (reveal) "📷 تصویر سؤال (درخواست راه‌حل کامل)" else "📷 تصویر سؤال (راهنمایی گام‌به‌گام)",
        )
        _uiState.update { it.copy(tutorMessages = it.tutorMessages + userMsg, isMutating = true) }

        viewModelScope.launch {
            try {
                val reply = api.sendTutorPhoto(creds, base64Jpeg, reveal)
                val botMsg = TutorChatMessage(
                    id = UUID.randomUUID().toString(),
                    role = "assistant",
                    text = reply,
                    actions = listOf("یه راهنمایی بیشتر بده", "فقط جواب رو بگو"),
                )
                _uiState.update { it.copy(tutorMessages = it.tutorMessages + botMsg, isMutating = false) }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun startVoiceRecording() {
        if (_uiState.value.isVoiceRecording || _uiState.value.isMutating) return
        AudioPlaybackHelper.stop()
        val started = voiceRecorder.start(
            scope = viewModelScope,
            onAmplitude = { amp -> _uiState.update { it.copy(voiceAmplitude = amp) } },
            onMaxDurationReached = { stopAndSendVoiceRecording() },
        )
        if (!started) {
            emitToast("میکروفون دستگاه آماده نبود؛ لطفاً دسترسی میکروفون را بررسی کنید.")
            return
        }
        _uiState.update { it.copy(isVoiceRecording = true, voiceAmplitude = 0.08f) }
    }

    fun stopAndSendVoiceRecording() {
        if (!_uiState.value.isVoiceRecording) return
        val wavB64 = voiceRecorder.stopAndEncodeWavBase64()
        _uiState.update { it.copy(isVoiceRecording = false, voiceAmplitude = 0f) }
        if (wavB64.isNullOrBlank()) {
            emitToast("صدای ضبط‌شده خیلی کوتاه بود؛ دوباره امتحان کنید.")
            return
        }
        val creds = vault.getPlatformCredentials() ?: return
        val history = _uiState.value.tutorMessages.takeLast(6).map { it.role to it.text }
        _uiState.update { it.copy(isMutating = true) }

        viewModelScope.launch {
            try {
                val res = api.sendVoiceTurn(creds, wavB64, history)
                val newMsgs = buildList {
                    if (res.transcript.isNotBlank()) {
                        add(
                            TutorChatMessage(
                                id = UUID.randomUUID().toString(),
                                role = "user",
                                text = "🎙 «${res.transcript}»",
                            ),
                        )
                    }
                    add(
                        TutorChatMessage(
                            id = UUID.randomUUID().toString(),
                            role = "assistant",
                            text = res.text,
                            actions = listOf("یه مثال دیگه بزن", "ساده‌تر توضیح بده"),
                        ),
                    )
                }
                _uiState.update {
                    it.copy(
                        tutorMessages = it.tutorMessages + newMsgs,
                        isMutating = false,
                    )
                }
                if (_uiState.value.premiumStatus.ttsReady && res.text.isNotBlank()) {
                    val audio = api.synthesizeTts(creds, res.text)
                    if (!audio.isNullOrBlank()) {
                        _uiState.update { it.copy(isPlayingTts = true) }
                        AudioPlaybackHelper.playWavBase64(appContext, audio) {
                            _uiState.update { it.copy(isPlayingTts = false) }
                        }
                    }
                }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun cancelVoiceRecording() {
        voiceRecorder.cancel()
        _uiState.update { it.copy(isVoiceRecording = false, voiceAmplitude = 0f) }
    }

    fun stopAudioPlayback() {
        AudioPlaybackHelper.stop()
        _uiState.update { it.copy(isPlayingTts = false) }
    }

    // ------------------------------------------------------------------ Curriculum & Profile

    fun loadCurriculum() {
        val creds = vault.getPlatformCredentials() ?: return
        viewModelScope.launch {
            runCatching { api.fetchCurriculum(creds) }
                .onSuccess { tree -> _uiState.update { it.copy(curriculumBooks = tree.books) } }
        }
    }

    fun updateCurriculumQuery(q: String) {
        _uiState.update { it.copy(curriculumQuery = q) }
    }

    fun searchCurriculum() {
        val q = _uiState.value.curriculumQuery.trim()
        if (q.length < 2) {
            emitToast("عبارت جست‌وجو باید حداقل ۲ حرف باشد.")
            return
        }
        val creds = vault.getPlatformCredentials() ?: return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                val res = api.searchCurriculum(creds, q)
                _uiState.update {
                    it.copy(
                        searchLessons = res.lessons,
                        searchPassages = res.passages,
                        isMutating = false,
                    )
                }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun saveStudentProfile(grade: Int, stream: String, target: String, style: String) {
        val creds = vault.getPlatformCredentials() ?: return
        val isOnboarding = _uiState.value.studentProfile.needsOnboarding
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                api.saveProfile(creds, isOnboarding, grade, stream, target, style)
                val updated = api.fetchProfile(creds)
                val home = api.fetchLearnHome(creds)
                val books = runCatching { api.fetchCurriculum(creds).books }.getOrDefault(emptyList())
                _uiState.update {
                    it.copy(
                        studentProfile = updated,
                        learnHome = home,
                        curriculumBooks = books,
                        isMutating = false,
                    )
                }
                emitToast("مشخصات تحصیلی و پرونده ذخیره شد.")
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun updateMemoryDraft(v: String) {
        _uiState.update { it.copy(memoryDraft = v) }
    }

    fun addMemoryNote() {
        val creds = vault.getPlatformCredentials() ?: return
        val txt = _uiState.value.memoryDraft.trim()
        if (txt.length < 2) {
            emitToast("متن نکته باید حداقل ۲ حرف باشد.")
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                api.addMemory(creds, txt)
                val prof = api.fetchProfile(creds)
                _uiState.update { it.copy(studentProfile = prof, memoryDraft = "", isMutating = false) }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    fun deleteMemoryNote(id: String) {
        val creds = vault.getPlatformCredentials() ?: return
        viewModelScope.launch {
            _uiState.update { it.copy(isMutating = true) }
            try {
                api.deleteMemory(creds, id)
                val prof = api.fetchProfile(creds)
                _uiState.update { it.copy(studentProfile = prof, isMutating = false) }
            } catch (e: CaspierApiException) {
                _uiState.update { it.copy(isMutating = false) }
                handlePlatformError(e)
            }
        }
    }

    private fun handlePlatformError(e: CaspierApiException) {
        when {
            e.isNetworkError -> _uiState.update { it.copy(phase = UiPhase.OFFLINE_ERROR) }
            e.notApproved || e.statusCode == 403 -> {
                purgeMainAppMemory()
                _uiState.update {
                    it.copy(
                        phase = UiPhase.GATE_AND_WAITLIST,
                        bannerMessage = e.message,
                    )
                }
                loadWaitlistSession(checkChannel = false)
            }
            e.statusCode == 401 -> {
                vault.wipePlatformCredentials()
                val wl = _uiState.value.waitlist
                if (wl != null && wl.mainAppUnlocked && wl.policyAccepted) {
                    viewModelScope.launch { ensureMainAppSession(wl) }
                } else {
                    loadWaitlistSession(checkChannel = false)
                }
            }
            else -> emitToast(e.message)
        }
    }

    override fun onCleared() {
        super.onCleared()
        AudioPlaybackHelper.stop()
        voiceRecorder.cancel()
        focusTimerJob?.cancel()
        examTimerJob?.cancel()
    }
}
