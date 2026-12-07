package com.caspier.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.caspier.app.media.ImagePickerHelper
import com.caspier.app.ui.screens.AdmissionGateScreen
import com.caspier.app.ui.screens.CaspierSplashOverlay
import com.caspier.app.ui.screens.LoginScreen
import com.caspier.app.ui.screens.MainWorkspaceScreen
import com.caspier.app.ui.screens.OfflineErrorScreen
import com.caspier.app.ui.theme.CaspierBg
import com.caspier.app.ui.theme.CaspierSurface
import com.caspier.app.ui.theme.CaspierTextPrimary
import com.caspier.app.ui.theme.CaspierTextSecondary
import com.caspier.app.ui.theme.CaspierTheme
import com.caspier.app.ui.theme.CaspierVioletSoft
import com.caspier.app.viewmodel.CaspierViewModel
import com.caspier.app.viewmodel.LoginStep
import com.caspier.app.viewmodel.MainTab
import com.caspier.app.viewmodel.UiPhase
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val viewModel: CaspierViewModel by viewModels()
    private var pendingPhotoCallback: ((String?) -> Unit)? = null

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            viewModel.startVoiceRecording()
        } else {
            viewModel.emitToast("برای پرسش صوتی، دسترسی میکروفون لازم است.")
        }
    }

    private val photoPickerLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri: Uri? ->
        val cb = pendingPhotoCallback
        pendingPhotoCallback = null
        if (uri == null || cb == null) return@registerForActivityResult
        lifecycleScope.launch {
            val b64 = ImagePickerHelper.encodeQuestionImageBase64(this@MainActivity, uri)
            if (b64.isNullOrBlank()) {
                viewModel.emitToast("تصویر انتخاب‌شده قابل پردازش نبود؛ عکس واضح‌تری انتخاب کنید.")
                cb(null)
            } else {
                cb(b64)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val darkBarStyle = SystemBarStyle.dark(0xFF0B0F1A.toInt())
        enableEdgeToEdge(
            statusBarStyle = darkBarStyle,
            navigationBarStyle = darkBarStyle,
        )

        setContent {
            CaspierTheme {
                val state by viewModel.uiState.collectAsStateWithLifecycle()
                val scope = rememberCoroutineScope()
                var lastBackPressMs by remember { mutableLongStateOf(0L) }
                var pendingEncodedPhoto by remember { mutableStateOf<String?>(null) }

                LaunchedEffect(Unit) {
                    viewModel.toastEvents.collect { msg ->
                        if (msg.isNotBlank()) {
                            Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show()
                        }
                    }
                }

                BackHandler {
                    when {
                        state.phase == UiPhase.LOGIN && state.loginStep == LoginStep.OTP_VERIFY -> {
                            viewModel.backToPhoneStep()
                        }
                        state.phase == UiPhase.MAIN_APP && state.activeTab != MainTab.HOME -> {
                            viewModel.selectTab(MainTab.HOME)
                        }
                        else -> {
                            val now = System.currentTimeMillis()
                            if (now - lastBackPressMs <= 2000L) {
                                finish()
                            } else {
                                lastBackPressMs = now
                                Toast.makeText(
                                    this@MainActivity,
                                    "برای خروج دوباره بزنید",
                                    Toast.LENGTH_SHORT,
                                ).show()
                            }
                        }
                    }
                }

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(CaspierBg)
                        .let { mod ->
                            if (state.phase == UiPhase.MAIN_APP) {
                                mod.statusBarsPadding().navigationBarsPadding()
                            } else {
                                mod
                            }
                        },
                ) {
                    when (state.phase) {
                        UiPhase.OFFLINE_ERROR -> OfflineErrorScreen(
                            onRetry = { viewModel.retryConnection() },
                        )

                        UiPhase.LOGIN -> LoginScreen(
                            state = state,
                            onPhoneChange = { viewModel.onPhoneChange(it) },
                            onOtpChange = { viewModel.onOtpChange(it) },
                            onSendOtp = { viewModel.sendOtp() },
                            onVerifyOtp = { viewModel.verifyOtp() },
                            onBackToPhone = { viewModel.backToPhoneStep() },
                            onOpenTelegramUrl = { openExternalUri(it) },
                        )

                        UiPhase.GATE_AND_WAITLIST -> AdmissionGateScreen(
                            state = state,
                            onRefresh = { viewModel.refreshWaitlist(checkChannel = true) },
                            onPolicyAgreed = { viewModel.setPolicyAgreed(it) },
                            onPolicySignature = { viewModel.setPolicySignature(it) },
                            onSubmitPolicy = { viewModel.submitPolicy() },
                            onGoalChange = { viewModel.updateGoalDraft(it) },
                            onMotivationChange = { viewModel.updateMotivationDraft(it) },
                            onCommitmentChange = { viewModel.updateCommitmentDraft(it) },
                            onGoToScreeningStep = { viewModel.goToScreeningStep(it) },
                            onPrevScreeningStep = { viewModel.prevScreeningStep() },
                            onNextOrSubmitScreening = { viewModel.nextOrSubmitScreening() },
                            onRevealInvite = { viewModel.revealInvite() },
                            onRelayDraftChange = { viewModel.updateRelayDraft(it) },
                            onSendRelay = { viewModel.sendRelay() },
                            onRefreshRelay = { viewModel.refreshRelay() },
                            onAdminSelfTest = { viewModel.runAdminSelfTest() },
                            onOptOut = { viewModel.optOut() },
                            onSignOut = { viewModel.signOut() },
                            onOpenUrl = { openExternalUri(it) },
                            onShareText = { sharePlainText(it) },
                            onToast = { viewModel.emitToast(it) },
                        )

                        UiPhase.MAIN_APP -> MainWorkspaceScreen(
                            state = state,
                            viewModel = viewModel,
                            onRequestPhotoPick = {
                                pendingPhotoCallback = { b64 ->
                                    if (!b64.isNullOrBlank()) {
                                        pendingEncodedPhoto = b64
                                    }
                                }
                                try {
                                    photoPickerLauncher.launch(
                                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                                    )
                                } catch (_: Throwable) {
                                    pendingPhotoCallback = null
                                    viewModel.emitToast("باز کردن گالری روی این دستگاه انجام نشد.")
                                }
                            },
                            onRequestMicTurn = {
                                if (state.isVoiceRecording) {
                                    viewModel.stopAndSendVoiceRecording()
                                } else {
                                    val granted = ContextCompat.checkSelfPermission(
                                        this@MainActivity,
                                        Manifest.permission.RECORD_AUDIO,
                                    ) == PackageManager.PERMISSION_GRANTED
                                    if (granted) {
                                        viewModel.startVoiceRecording()
                                    } else {
                                        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                    }
                                }
                            },
                            onOpenUrl = { openExternalUri(it) },
                            onShareText = { sharePlainText(it) },
                        )
                    }

                    CaspierSplashOverlay(visible = state.showSplash)
                }

                pendingEncodedPhoto?.let { imgB64 ->
                    AlertDialog(
                        onDismissRequest = { pendingEncodedPhoto = null },
                        containerColor = CaspierSurface,
                        title = {
                            Text(
                                "تصویر سؤال آماده است",
                                color = CaspierTextPrimary,
                                fontWeight = FontWeight.Bold,
                            )
                        },
                        text = {
                            Text(
                                "دوست داری کاسپیر چطور روی این تصویر راهنمایی‌ات کند؟",
                                color = CaspierTextSecondary,
                            )
                        },
                        confirmButton = {
                            TextButton(
                                onClick = {
                                    pendingEncodedPhoto = null
                                    scope.launch { viewModel.submitQuestionPhoto(imgB64, reveal = false) }
                                },
                            ) {
                                Text("راهنمایی گام‌به‌گام", color = CaspierVioletSoft, fontWeight = FontWeight.Bold)
                            }
                        },
                        dismissButton = {
                            TextButton(
                                onClick = {
                                    pendingEncodedPhoto = null
                                    scope.launch { viewModel.submitQuestionPhoto(imgB64, reveal = true) }
                                },
                            ) {
                                Text("راه‌حل کامل", color = CaspierTextPrimary)
                            }
                        },
                    )
                }
            }
        }
    }

    private fun openExternalUri(rawUrl: String) {
        val clean = rawUrl.trim()
        if (clean.isBlank()) return
        val allowed = clean.startsWith("https://") ||
            clean.startsWith("tg://") ||
            clean.startsWith("tel:") ||
            clean.startsWith("mailto:")
        if (!allowed) return

        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(clean))
            startActivity(intent)
        } catch (_: Throwable) {
            Toast.makeText(this, "برنامه‌ای برای باز کردن این پیوند پیدا نشد.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun sharePlainText(text: String) {
        try {
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
            }
            startActivity(Intent.createChooser(intent, "ارسال دعوت‌نامه کاسپیر"))
        } catch (_: Throwable) {
            Toast.makeText(this, "امکان اشتراک‌گذاری نبود.", Toast.LENGTH_SHORT).show()
        }
    }
}
