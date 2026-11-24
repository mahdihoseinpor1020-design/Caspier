package com.example.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.CasperRepository
import com.example.data.ChannelMembershipRequiredException
import com.example.data.ConnectionConfigStatus
import com.example.data.UserPreferencesRepository
import com.example.data.WaitlistState
import com.example.data.toAsciiDigits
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
                    _waitlistState.value = WaitlistUiState.Success(waitlist)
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
                _waitlistState.value = WaitlistUiState.Success(state)
            },
            onFailure = { e ->
                _waitlistState.value = WaitlistUiState.Error(
                    e.message ?: "دریافت وضعیت فهرست انتظار با خطا روبه‌رو شد."
                )
            },
        )
    }

    fun revealInviteCode() {
        val session = _sessionState.value as? AppSessionState.Authenticated ?: return
        viewModelScope.launch {
            repository.revealInviteCode(session.telegramUserId, session.phoneNumber).fold(
                onSuccess = { state ->
                    _waitlistState.value = WaitlistUiState.Success(state)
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
                    _toastMessage.value = "اطلاعات شما از فهرست انتظار پاک شد."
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
