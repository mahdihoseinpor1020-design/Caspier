package com.example.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.CasperRepository
import com.example.data.ChannelMembershipRequiredException
import com.example.data.ConnectionConfigStatus
import com.example.data.MemberNoteItem
import com.example.data.RelayMessageItem
import com.example.data.ScreeningStage
import com.example.data.UserPreferencesRepository
import com.example.data.WaitlistState
import com.example.data.toAsciiDigits
import com.example.data.toPersianDigits
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class LoginStep {
    PHONE_ENTRY,
    OTP_ENTRY,
}

data class LoginUiState(
    val step: LoginStep = LoginStep.PHONE_ENTRY,
    val phoneInput: String = "",
    val normalizedPhone: String = "",
    val otpInput: String = "",
    val resendSecondsLeft: Int = 0,
    val isSendingOtp: Boolean = false,
    val isVerifyingOtp: Boolean = false,
    val errorMessage: String? = null,
    val infoMessage: String? = null,
    val requiredChannelUrl: String? = null,
    val requiredChannelHandle: String = "@CaspierChannel",
    val activeBotUsername: String = "CasperBot",
)

data class PolicyFormState(
    val agreed: Boolean = false,
    val signature: String = "",
    val isSubmitting: Boolean = false,
    val errorMessage: String? = null,
)

data class ScreeningFormState(
    val stepIndex: Int = 0,
    val goal: String = "",
    val motivation: String = "",
    val evidence: String = "",
    val commitment: String = "",
    val isSubmitting: Boolean = false,
    val errorMessage: String? = null,
)

data class WorkspaceUiState(
    val notes: List<MemberNoteItem> = emptyList(),
    val isLoadingNotes: Boolean = false,
    val isSavingNote: Boolean = false,
    val isAnalyzing: Boolean = false,
    val noteTitleInput: String = "",
    val noteBodyInput: String = "",
    val analyzeInput: String = "",
    val analyzeResult: String? = null,
    val analyzeMode: String? = null,
    val relayMessages: List<RelayMessageItem> = emptyList(),
    val isLoadingRelay: Boolean = false,
    val isSendingRelay: Boolean = false,
    val relayInput: String = "",
)

sealed interface WaitlistUiState {
    data object Loading : WaitlistUiState
    data class Success(val waitlist: WaitlistState) : WaitlistUiState
    data class Error(val message: String) : WaitlistUiState
}

sealed interface AppSessionState {
    data object Checking : AppSessionState
    data object Unauthenticated : AppSessionState
    data class Authenticated(val telegramUserId: String, val phoneNumber: String?) : AppSessionState
}

class MainViewModel(application: Application) : AndroidViewModel(application) {

    private val prefs = UserPreferencesRepository(application.applicationContext)
    val repository = CasperRepository(prefs, application.applicationContext)

    val connectionStatus: ConnectionConfigStatus = repository.getConnectionStatus()

    private val _sessionState = MutableStateFlow<AppSessionState>(AppSessionState.Checking)
    val sessionState: StateFlow<AppSessionState> = _sessionState.asStateFlow()

    private val _loginState = MutableStateFlow(
        LoginUiState(activeBotUsername = repository.botUsername)
    )
    val loginState: StateFlow<LoginUiState> = _loginState.asStateFlow()

    private val _waitlistState = MutableStateFlow<WaitlistUiState>(WaitlistUiState.Loading)
    val waitlistState: StateFlow<WaitlistUiState> = _waitlistState.asStateFlow()

    private val _policyForm = MutableStateFlow(PolicyFormState())
    val policyForm: StateFlow<PolicyFormState> = _policyForm.asStateFlow()

    private val _screeningForm = MutableStateFlow(ScreeningFormState())
    val screeningForm: StateFlow<ScreeningFormState> = _screeningForm.asStateFlow()

    private val _workspaceState = MutableStateFlow(WorkspaceUiState())
    val workspaceState: StateFlow<WorkspaceUiState> = _workspaceState.asStateFlow()

    private val _sparkleBurstSignal = MutableStateFlow(0)
    val sparkleBurstSignal: StateFlow<Int> = _sparkleBurstSignal.asStateFlow()

    private val _toastMessage = MutableStateFlow<String?>(null)
    val toastMessage: StateFlow<String?> = _toastMessage.asStateFlow()

    private val _isMutating = MutableStateFlow(false)
    val isMutating: StateFlow<Boolean> = _isMutating.asStateFlow()

    private var countdownJob: Job? = null

    init {
        viewModelScope.launch {
            val saved = prefs.storedSession.first()
            if (!saved.telegramUserId.isNullOrBlank()) {
                _sessionState.value = AppSessionState.Authenticated(
                    telegramUserId = saved.telegramUserId,
                    phoneNumber = saved.phoneNumber,
                )
                loadWaitlist(saved.telegramUserId, saved.phoneNumber)
            } else {
                _sessionState.value = AppSessionState.Unauthenticated
            }
        }
    }

    fun triggerSparkleBurst() {
        _sparkleBurstSignal.update { it + 1 }
    }

    fun clearToast() {
        _toastMessage.value = null
    }

    fun showToast(message: String) {
        _toastMessage.value = message
    }

    fun onPhoneChanged(value: String) {
        val cleaned = value.toAsciiDigits().filter { it.isDigit() || it == '+' }.take(15)
        _loginState.update { it.copy(phoneInput = cleaned, errorMessage = null, requiredChannelUrl = null) }
    }

    fun onOtpChanged(value: String) {
        val digitsOnly = value.toAsciiDigits().filter { it.isDigit() }.take(6)
        val previous = _loginState.value.otpInput
        _loginState.update { it.copy(otpInput = digitsOnly, errorMessage = null) }
        if (digitsOnly.length == 6 && previous.length < 6 && !_loginState.value.isVerifyingOtp) {
            verifyOtpCode()
        }
    }

    fun backToPhoneEntry() {
        countdownJob?.cancel()
        _loginState.update {
            it.copy(
                step = LoginStep.PHONE_ENTRY,
                otpInput = "",
                resendSecondsLeft = 0,
                errorMessage = null,
                infoMessage = null,
                requiredChannelUrl = null,
            )
        }
    }

    fun sendOtpCode() {
        val current = _loginState.value
        if (current.isSendingOtp) return
        val normalized = repository.normalizePhone(current.phoneInput)
        if (normalized == null) {
            _loginState.update {
                it.copy(
                    errorMessage = "شمارهٔ همراه را به‌صورت صحیح وارد کنید (مثال: 09123456789)",
                    requiredChannelUrl = null,
                )
            }
            return
        }

        viewModelScope.launch {
            _loginState.update {
                it.copy(isSendingOtp = true, errorMessage = null, infoMessage = null, requiredChannelUrl = null)
            }
            repository.sendTelegramOtp(normalized).fold(
                onSuccess = { dispatch ->
                    triggerSparkleBurst()
                    _loginState.update {
                        it.copy(
                            step = LoginStep.OTP_ENTRY,
                            normalizedPhone = dispatch.normalizedPhone,
                            otpInput = "",
                            isSendingOtp = false,
                            activeBotUsername = dispatch.botUsername,
                            infoMessage = dispatch.message,
                            requiredChannelUrl = null,
                        )
                    }
                    startResendCountdown(60)
                },
                onFailure = { e ->
                    val chEx = e as? ChannelMembershipRequiredException
                    _loginState.update {
                        it.copy(
                            isSendingOtp = false,
                            errorMessage = e.message ?: "ارسال کد تأیید انجام نشد.",
                            requiredChannelUrl = chEx?.channelUrl,
                            requiredChannelHandle = chEx?.channelHandle ?: "@CaspierChannel",
                        )
                    }
                },
            )
        }
    }

    fun resendOtpCode() {
        val current = _loginState.value
        if (current.resendSecondsLeft > 0 || current.isSendingOtp) return
        val phone = current.normalizedPhone.ifBlank { current.phoneInput }
        viewModelScope.launch {
            _loginState.update { it.copy(isSendingOtp = true, errorMessage = null, requiredChannelUrl = null) }
            repository.sendTelegramOtp(phone).fold(
                onSuccess = {
                    triggerSparkleBurst()
                    _loginState.update {
                        it.copy(
                            isSendingOtp = false,
                            otpInput = "",
                            infoMessage = "کد جدید به تلگرام شما ارسال شد.",
                            requiredChannelUrl = null,
                        )
                    }
                    startResendCountdown(60)
                },
                onFailure = { e ->
                    val chEx = e as? ChannelMembershipRequiredException
                    _loginState.update {
                        it.copy(
                            isSendingOtp = false,
                            errorMessage = e.message ?: "ارسال مجدد کد ناموفق بود.",
                            requiredChannelUrl = chEx?.channelUrl,
                            requiredChannelHandle = chEx?.channelHandle ?: "@CaspierChannel",
                        )
                    }
                },
            )
        }
    }

    fun verifyOtpCode() {
        val current = _loginState.value
        if (current.isVerifyingOtp) return
        if (current.otpInput.length != 6) {
            _loginState.update { it.copy(errorMessage = "کد ۶ رقمی ارسال‌شده در تلگرام را وارد کنید.") }
            return
        }
        val phone = current.normalizedPhone.ifBlank {
            repository.normalizePhone(current.phoneInput) ?: current.phoneInput
        }

        viewModelScope.launch {
            _loginState.update { it.copy(isVerifyingOtp = true, errorMessage = null) }
            repository.verifyTelegramOtp(phone, current.otpInput).fold(
                onSuccess = { waitlist ->
                    countdownJob?.cancel()
                    triggerSparkleBurst()
                    _loginState.update {
                        it.copy(
                            isVerifyingOtp = false,
                            otpInput = "",
                            errorMessage = null,
                        )
                    }
                    applyMemberState(waitlist)
                    _sessionState.value = AppSessionState.Authenticated(
                        telegramUserId = waitlist.telegramUserId,
                        phoneNumber = waitlist.phoneNumber ?: phone,
                    )
                },
                onFailure = { e ->
                    _loginState.update {
                        it.copy(
                            isVerifyingOtp = false,
                            errorMessage = e.message ?: "کد واردشده معتبر نیست.",
                        )
                    }
                },
            )
        }
    }

    fun refreshWaitlist() {
        val session = _sessionState.value as? AppSessionState.Authenticated ?: return
        viewModelScope.launch {
            loadWaitlist(session.telegramUserId, session.phoneNumber, forceChannelCheck = true)
        }
    }

    private suspend fun loadWaitlist(
        telegramUserId: String,
        phone: String?,
        forceChannelCheck: Boolean = false,
    ) {
        _waitlistState.value = WaitlistUiState.Loading
        repository.loadWaitlistState(telegramUserId, phone, forceChannelCheck = forceChannelCheck).fold(
            onSuccess = { state ->
                applyMemberState(state)
            },
            onFailure = { e ->
                _waitlistState.value = WaitlistUiState.Error(
                    e.message ?: "دریافت وضعیت پرونده با خطا روبه‌رو شد."
                )
            },
        )
    }

    private fun applyMemberState(state: WaitlistState) {
        _waitlistState.value = WaitlistUiState.Success(state)
        _policyForm.update { form ->
            val prefill = state.policySignature?.takeIf { it.isNotBlank() }
                ?: state.name.takeIf { it.isNotBlank() && it != "عضو کاسپیر" }.orEmpty()
            form.copy(
                agreed = form.agreed || state.policyAccepted,
                signature = form.signature.ifBlank { prefill },
                errorMessage = null,
            )
        }
        _screeningForm.update { form ->
            form.copy(
                goal = form.goal.ifBlank { state.screeningAnswers.goal },
                motivation = form.motivation.ifBlank { state.screeningAnswers.motivation },
                evidence = form.evidence.ifBlank { state.screeningAnswers.evidence },
                commitment = form.commitment.ifBlank { state.screeningAnswers.commitment },
            )
        }
        if (state.mainAppUnlocked) {
            loadWorkspaceNotes()
            loadRelayMessages()
        } else if (!state.channelRequired) {
            loadRelayMessages()
        }
    }

    // ---------------- Policy Charter & Digital Signature ----------------

    fun onPolicyAgreedChange(agreed: Boolean) {
        _policyForm.update { it.copy(agreed = agreed, errorMessage = null) }
    }

    fun onPolicySignatureChange(value: String) {
        _policyForm.update { it.copy(signature = value.take(80), errorMessage = null) }
    }

    fun submitPolicySignature() {
        val session = _sessionState.value as? AppSessionState.Authenticated ?: return
        val form = _policyForm.value
        if (form.isSubmitting) return
        if (!form.agreed) {
            _policyForm.update { it.copy(errorMessage = "برای ادامه باید تمام بندهای منشور و خط مشی را بپذیرید.") }
            return
        }
        val cleanSig = form.signature.trim().replace(Regex("\\s+"), " ")
        if (cleanSig.length < 2) {
            _policyForm.update { it.copy(errorMessage = "لطفاً نام و نام خانوادگی خود را به‌عنوان امضای دیجیتال وارد کنید.") }
            return
        }
        viewModelScope.launch {
            _policyForm.update { it.copy(isSubmitting = true, errorMessage = null) }
            repository.signPolicy(
                telegramUserId = session.telegramUserId,
                cachedPhone = session.phoneNumber,
                agreed = true,
                signature = cleanSig,
            ).fold(
                onSuccess = { updated ->
                    triggerSparkleBurst()
                    _policyForm.update {
                        it.copy(
                            isSubmitting = false,
                            agreed = true,
                            signature = updated.policySignature ?: cleanSig,
                            errorMessage = null,
                        )
                    }
                    applyMemberState(updated)
                    _toastMessage.value = "منشور کاسپیر با امضای دیجیتال شما ثبت شد."
                },
                onFailure = { e ->
                    _policyForm.update {
                        it.copy(
                            isSubmitting = false,
                            errorMessage = e.message ?: "ثبت امضای منشور انجام نشد.",
                        )
                    }
                },
            )
        }
    }

    // ---------------- Screening Questionnaire ----------------

    fun onScreeningGoalChange(value: String) {
        _screeningForm.update { it.copy(goal = value.take(600), errorMessage = null) }
    }

    fun onScreeningMotivationChange(value: String) {
        _screeningForm.update { it.copy(motivation = value.take(600), errorMessage = null) }
    }

    fun onScreeningEvidenceChange(value: String) {
        _screeningForm.update { it.copy(evidence = value.take(700), errorMessage = null) }
    }

    fun onScreeningCommitmentChange(value: String) {
        _screeningForm.update { it.copy(commitment = value.take(500), errorMessage = null) }
    }

    fun nextScreeningStep() {
        val current = _screeningForm.value
        val activeValue = when (current.stepIndex) {
            0 -> current.goal.trim()
            1 -> current.motivation.trim()
            2 -> current.evidence.trim()
            else -> current.commitment.trim()
        }
        val minLen = when (current.stepIndex) {
            0 -> 14
            1 -> 14
            2 -> 12
            else -> 8
        }
        if (activeValue.length < minLen) {
            _screeningForm.update {
                it.copy(errorMessage = "پاسخ این بخش خیلی کوتاه است؛ دست‌کم ${minLen.toPersianDigits()} نویسه شفاف بنویسید.")
            }
            return
        }
        if (current.stepIndex < 3) {
            _screeningForm.update { it.copy(stepIndex = current.stepIndex + 1, errorMessage = null) }
        } else {
            submitScreeningApplication()
        }
    }

    fun prevScreeningStep() {
        _screeningForm.update {
            if (it.stepIndex > 0) it.copy(stepIndex = it.stepIndex - 1, errorMessage = null) else it
        }
    }

    fun goToScreeningStep(index: Int) {
        _screeningForm.update {
            it.copy(stepIndex = index.coerceIn(0, 3), errorMessage = null)
        }
    }

    fun submitScreeningApplication() {
        val session = _sessionState.value as? AppSessionState.Authenticated ?: return
        val form = _screeningForm.value
        if (form.isSubmitting) return
        viewModelScope.launch {
            _screeningForm.update { it.copy(isSubmitting = true, errorMessage = null) }
            repository.submitScreening(
                telegramUserId = session.telegramUserId,
                cachedPhone = session.phoneNumber,
                goal = form.goal,
                motivation = form.motivation,
                evidence = form.evidence,
                commitment = form.commitment,
            ).fold(
                onSuccess = { updated ->
                    triggerSparkleBurst()
                    _screeningForm.update { it.copy(isSubmitting = false, errorMessage = null) }
                    applyMemberState(updated)
                    _toastMessage.value = "پرونده گزینش ثبت شد و در ارزیابی قرار گرفت."
                },
                onFailure = { e ->
                    _screeningForm.update {
                        it.copy(
                            isSubmitting = false,
                            errorMessage = e.message ?: "ارسال پرونده با خطا روبه‌رو شد.",
                        )
                    }
                },
            )
        }
    }

    // ---------------- Workspace Notes, Analysis & Relay ----------------

    fun loadWorkspaceNotes() {
        viewModelScope.launch {
            _workspaceState.update { it.copy(isLoadingNotes = true) }
            repository.loadWorkspaceNotes().fold(
                onSuccess = { items ->
                    _workspaceState.update { it.copy(isLoadingNotes = false, notes = items) }
                },
                onFailure = {
                    _workspaceState.update { it.copy(isLoadingNotes = false) }
                },
            )
        }
    }

    fun onNoteTitleChange(value: String) {
        _workspaceState.update { it.copy(noteTitleInput = value.take(120)) }
    }

    fun onNoteBodyChange(value: String) {
        _workspaceState.update { it.copy(noteBodyInput = value.take(4000)) }
    }

    fun onAnalyzeInputChange(value: String) {
        _workspaceState.update { it.copy(analyzeInput = value.take(2500)) }
    }

    fun createWorkspaceNote() {
        val ws = _workspaceState.value
        val title = ws.noteTitleInput.trim()
        val body = ws.noteBodyInput.trim()
        if (title.isEmpty() || body.isEmpty()) {
            _toastMessage.value = "عنوان و متن یادداشت نمی‌تواند خالی باشد."
            return
        }
        if (ws.isSavingNote) return
        viewModelScope.launch {
            _workspaceState.update { it.copy(isSavingNote = true) }
            repository.createWorkspaceNote(title, body, ws.analyzeResult).fold(
                onSuccess = { created ->
                    _workspaceState.update {
                        it.copy(
                            isSavingNote = false,
                            noteTitleInput = "",
                            noteBodyInput = "",
                            notes = listOf(created) + it.notes.filterNot { n -> n.id == created.id },
                        )
                    }
                    _toastMessage.value = "یادداشت در کارپوشه ذخیره شد."
                },
                onFailure = { e ->
                    _workspaceState.update { it.copy(isSavingNote = false) }
                    _toastMessage.value = e.message ?: "ذخیرهٔ یادداشت ناموفق بود."
                },
            )
        }
    }

    fun deleteWorkspaceNote(noteId: Long) {
        viewModelScope.launch {
            repository.deleteWorkspaceNote(noteId).fold(
                onSuccess = {
                    _workspaceState.update { ws ->
                        ws.copy(notes = ws.notes.filterNot { it.id == noteId })
                    }
                },
                onFailure = { e ->
                    _toastMessage.value = e.message ?: "حذف یادداشت انجام نشد."
                },
            )
        }
    }

    fun analyzeWorkspaceBrief() {
        val text = _workspaceState.value.analyzeInput.trim().ifBlank { _workspaceState.value.noteBodyInput.trim() }
        if (text.length < 8) {
            _toastMessage.value = "برای تحلیل، متن کوتاه‌تری کمتر از ۸ نویسه وارد نکنید."
            return
        }
        if (_workspaceState.value.isAnalyzing) return
        viewModelScope.launch {
            _workspaceState.update { it.copy(isAnalyzing = true) }
            repository.analyzeWorkspaceBrief(text).fold(
                onSuccess = { (mode, analysis) ->
                    _workspaceState.update {
                        it.copy(
                            isAnalyzing = false,
                            analyzeMode = mode,
                            analyzeResult = analysis,
                        )
                    }
                },
                onFailure = { e ->
                    _workspaceState.update { it.copy(isAnalyzing = false) }
                    _toastMessage.value = e.message ?: "تحلیل انجام نشد."
                },
            )
        }
    }

    fun loadRelayMessages() {
        viewModelScope.launch {
            _workspaceState.update { it.copy(isLoadingRelay = true) }
            repository.loadRelayMessages().fold(
                onSuccess = { msgs ->
                    _workspaceState.update { it.copy(isLoadingRelay = false, relayMessages = msgs) }
                },
                onFailure = {
                    _workspaceState.update { it.copy(isLoadingRelay = false) }
                },
            )
        }
    }

    fun onRelayInputChange(value: String) {
        _workspaceState.update { it.copy(relayInput = value.take(2000)) }
    }

    fun sendRelayMessage() {
        val text = _workspaceState.value.relayInput.trim()
        if (text.isEmpty() || _workspaceState.value.isSendingRelay) return
        viewModelScope.launch {
            _workspaceState.update { it.copy(isSendingRelay = true) }
            repository.sendRelayMessage(text).fold(
                onSuccess = { msg ->
                    _workspaceState.update {
                        it.copy(
                            isSendingRelay = false,
                            relayInput = "",
                            relayMessages = it.relayMessages + msg,
                        )
                    }
                    _toastMessage.value = "پیام شما در صف انتقال مستقیم به مدیریت ثبت شد."
                },
                onFailure = { e ->
                    _workspaceState.update { it.copy(isSendingRelay = false) }
                    _toastMessage.value = e.message ?: "ارسال پیام ناموفق بود."
                },
            )
        }
    }

    fun runAdminSelfTest() {
        val session = _sessionState.value as? AppSessionState.Authenticated ?: return
        if (_isMutating.value) return
        viewModelScope.launch {
            _isMutating.value = true
            repository.runAdminSelfTest(session.telegramUserId, session.phoneNumber).fold(
                onSuccess = { resetState ->
                    _isMutating.value = false
                    _screeningForm.value = ScreeningFormState(stepIndex = 0)
                    applyMemberState(resetState)
                    _toastMessage.value = "پرونده ادمین برای تست گزینش و ورود به مرحله پرسش اول بازگشت."
                },
                onFailure = { e ->
                    _isMutating.value = false
                    _toastMessage.value = e.message ?: "بازنشانی آزمایشی انجام نشد."
                },
            )
        }
    }

    fun revealInviteCode() {
        val session = _sessionState.value as? AppSessionState.Authenticated ?: return
        viewModelScope.launch {
            repository.revealInviteCode(session.telegramUserId, session.phoneNumber).fold(
                onSuccess = { state ->
                    applyMemberState(state)
                    triggerSparkleBurst()
                },
                onFailure = { e ->
                    _toastMessage.value = e.message ?: "گشودن کد دعوت با خطا مواجه شد."
                },
            )
        }
    }

    fun optOutWaitlist() {
        val session = _sessionState.value as? AppSessionState.Authenticated ?: return
        viewModelScope.launch {
            _isMutating.value = true
            repository.optOutUser(session.telegramUserId).fold(
                onSuccess = {
                    _isMutating.value = false
                    _toastMessage.value = "اطلاعات شما با موفقیت از سامانه پاک شد."
                    _policyForm.value = PolicyFormState()
                    _screeningForm.value = ScreeningFormState()
                    _workspaceState.value = WorkspaceUiState()
                    _loginState.value = LoginUiState(activeBotUsername = repository.botUsername)
                    _sessionState.value = AppSessionState.Unauthenticated
                },
                onFailure = { e ->
                    _isMutating.value = false
                    _toastMessage.value = e.message ?: "لغو عضویت انجام نشد."
                },
            )
        }
    }

    fun signOut() {
        viewModelScope.launch {
            repository.signOut()
            countdownJob?.cancel()
            _policyForm.value = PolicyFormState()
            _screeningForm.value = ScreeningFormState()
            _workspaceState.value = WorkspaceUiState()
            _loginState.value = LoginUiState(activeBotUsername = repository.botUsername)
            _sessionState.value = AppSessionState.Unauthenticated
        }
    }

    private fun startResendCountdown(seconds: Int) {
        countdownJob?.cancel()
        countdownJob = viewModelScope.launch {
            var remaining = seconds
            while (remaining >= 0) {
                _loginState.update { it.copy(resendSecondsLeft = remaining) }
                if (remaining == 0) break
                delay(1_000L)
                remaining--
            }
        }
    }
}
