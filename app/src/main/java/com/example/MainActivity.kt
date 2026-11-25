package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.ui.AppSessionState
import com.example.ui.MainViewModel
import com.example.ui.WaitlistUiState
import com.example.ui.components.CosmicBackground
import com.example.ui.screens.AdmissionGateScreen
import com.example.ui.screens.LoginScreen
import com.example.ui.screens.MainWorkspaceScreen
import com.example.ui.theme.CasperTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(
                android.graphics.Color.TRANSPARENT,
                android.graphics.Color.TRANSPARENT,
            ),
            navigationBarStyle = SystemBarStyle.auto(
                android.graphics.Color.TRANSPARENT,
                android.graphics.Color.TRANSPARENT,
            ),
        )
        super.onCreate(savedInstanceState)
        window.setBackgroundDrawableResource(R.color.casper_canvas)
        setContent {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                CasperTheme {
                    CasperAppRoot()
                }
            }
        }
    }
}

@Composable
fun CasperAppRoot(
    viewModel: MainViewModel = viewModel(),
) {
    val colors = CasperTheme.colors
    val snackbarHostState = remember { SnackbarHostState() }

    val sessionState by viewModel.sessionState.collectAsStateWithLifecycle()
    val loginState by viewModel.loginState.collectAsStateWithLifecycle()
    val waitlistState by viewModel.waitlistState.collectAsStateWithLifecycle()
    val policyForm by viewModel.policyForm.collectAsStateWithLifecycle()
    val screeningForm by viewModel.screeningForm.collectAsStateWithLifecycle()
    val workspaceState by viewModel.workspaceState.collectAsStateWithLifecycle()
    val sparkleBurstSignal by viewModel.sparkleBurstSignal.collectAsStateWithLifecycle()
    val toastMessage by viewModel.toastMessage.collectAsStateWithLifecycle()
    val isMutating by viewModel.isMutating.collectAsStateWithLifecycle()

    LaunchedEffect(toastMessage) {
        val msg = toastMessage
        if (!msg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearToast()
        }
    }

    CosmicBackground(burstSignal = sparkleBurstSignal) {
        Scaffold(
            containerColor = Color.Transparent,
            contentColor = colors.ink,
            contentWindowInsets = WindowInsets.statusBars,
            snackbarHost = {
                SnackbarHost(
                    hostState = snackbarHostState,
                    modifier = Modifier.navigationBarsPadding(),
                ) { data ->
                    Snackbar(
                        snackbarData = data,
                        containerColor = colors.surfaceElevated,
                        contentColor = colors.ink,
                        actionColor = colors.accentHighlight,
                    )
                }
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                AnimatedContent(
                    targetState = sessionState,
                    transitionSpec = {
                        fadeIn(tween(260)).togetherWith(fadeOut(tween(180)))
                    },
                    label = "casper_root_session",
                ) { session ->
                    when (session) {
                        is AppSessionState.Checking -> {
                            Box(
                                modifier = Modifier.fillMaxSize(),
                                contentAlignment = Alignment.Center,
                            ) {
                                CircularProgressIndicator(color = colors.accent)
                            }
                        }

                        is AppSessionState.Unauthenticated -> {
                            LoginScreen(
                                state = loginState,
                                connectionStatus = viewModel.connectionStatus,
                                onPhoneChange = viewModel::onPhoneChanged,
                                onOtpChange = viewModel::onOtpChanged,
                                onSendOtp = viewModel::sendOtpCode,
                                onResendOtp = viewModel::resendOtpCode,
                                onVerifyOtp = viewModel::verifyOtpCode,
                                onBackToPhone = viewModel::backToPhoneEntry,
                                onLogoTapBurst = viewModel::triggerSparkleBurst,
                                onShowMessage = viewModel::showToast,
                                modifier = Modifier.navigationBarsPadding(),
                            )
                        }

                        is AppSessionState.Authenticated -> {
                            val member = (waitlistState as? WaitlistUiState.Success)?.waitlist
                            if (member != null && member.mainAppUnlocked && !member.channelRequired && member.policyAccepted) {
                                MainWorkspaceScreen(
                                    state = member,
                                    workspaceState = workspaceState,
                                    isMutating = isMutating,
                                    onLogoTapBurst = viewModel::triggerSparkleBurst,
                                    onRefresh = viewModel::refreshWaitlist,
                                    onNoteTitleChange = viewModel::onNoteTitleChange,
                                    onNoteBodyChange = viewModel::onNoteBodyChange,
                                    onCreateNote = viewModel::createWorkspaceNote,
                                    onDeleteNote = viewModel::deleteWorkspaceNote,
                                    onAnalyzeInputChange = viewModel::onAnalyzeInputChange,
                                    onAnalyzeBrief = viewModel::analyzeWorkspaceBrief,
                                    onRelayInputChange = viewModel::onRelayInputChange,
                                    onSendRelay = viewModel::sendRelayMessage,
                                    onRefreshRelay = viewModel::loadRelayMessages,
                                    onRevealInvite = viewModel::revealInviteCode,
                                    onRunAdminSelfTest = viewModel::runAdminSelfTest,
                                    onOptOut = viewModel::optOutWaitlist,
                                    onSignOut = viewModel::signOut,
                                    onShowMessage = viewModel::showToast,
                                )
                            } else {
                                AdmissionGateScreen(
                                    waitlistState = waitlistState,
                                    policyForm = policyForm,
                                    screeningForm = screeningForm,
                                    workspaceState = workspaceState,
                                    isMutating = isMutating,
                                    botUsername = viewModel.repository.botUsername,
                                    onLogoTapBurst = viewModel::triggerSparkleBurst,
                                    onRefresh = viewModel::refreshWaitlist,
                                    onPolicyAgreedChange = viewModel::onPolicyAgreedChange,
                                    onPolicySignatureChange = viewModel::onPolicySignatureChange,
                                    onSubmitPolicy = viewModel::submitPolicySignature,
                                    onGoalChange = viewModel::onScreeningGoalChange,
                                    onMotivationChange = viewModel::onScreeningMotivationChange,
                                    onEvidenceChange = viewModel::onScreeningEvidenceChange,
                                    onCommitmentChange = viewModel::onScreeningCommitmentChange,
                                    onNextScreeningStep = viewModel::nextScreeningStep,
                                    onPrevScreeningStep = viewModel::prevScreeningStep,
                                    onGoToScreeningStep = viewModel::goToScreeningStep,
                                    onRevealInvite = viewModel::revealInviteCode,
                                    onRelayInputChange = viewModel::onRelayInputChange,
                                    onSendRelay = viewModel::sendRelayMessage,
                                    onRefreshRelay = viewModel::loadRelayMessages,
                                    onRunAdminSelfTest = viewModel::runAdminSelfTest,
                                    onOptOut = viewModel::optOutWaitlist,
                                    onSignOut = viewModel::signOut,
                                    onShowMessage = viewModel::showToast,
                                    modifier = Modifier.navigationBarsPadding(),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
