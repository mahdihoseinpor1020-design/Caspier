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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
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
import com.example.ui.components.CosmicBackground
import com.example.ui.screens.LoginScreen
import com.example.ui.screens.WaitlistScreen
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperPanelElevated
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        window.setBackgroundDrawableResource(R.color.casper_obsidian)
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
    val snackbarHostState = remember { SnackbarHostState() }

    val sessionState by viewModel.sessionState.collectAsStateWithLifecycle()
    val loginState by viewModel.loginState.collectAsStateWithLifecycle()
    val waitlistState by viewModel.waitlistState.collectAsStateWithLifecycle()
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
            contentColor = CasperPearl,
            contentWindowInsets = WindowInsets.systemBars,
            snackbarHost = {
                SnackbarHost(hostState = snackbarHostState) { data ->
                    Snackbar(
                        snackbarData = data,
                        containerColor = CasperPanelElevated,
                        contentColor = CasperPearl,
                        actionColor = CasperIceBlue,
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
                        fadeIn(tween(300)).togetherWith(fadeOut(tween(220)))
                    },
                    label = "casper_root_session",
                ) { session ->
                    when (session) {
                        is AppSessionState.Checking -> {
                            Box(
                                modifier = Modifier.fillMaxSize(),
                                contentAlignment = Alignment.Center,
                            ) {
                                CircularProgressIndicator(color = CasperIceBlue)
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
                            )
                        }

                        is AppSessionState.Authenticated -> {
                            WaitlistScreen(
                                waitlistState = waitlistState,
                                isMutating = isMutating,
                                botUsername = viewModel.repository.botUsername,
                                onLogoTapBurst = viewModel::triggerSparkleBurst,
                                onRefresh = viewModel::refreshWaitlist,
                                onRevealInvite = viewModel::revealInviteCode,
                                onOptOut = viewModel::optOutWaitlist,
                                onSignOut = viewModel::signOut,
                                onShowMessage = viewModel::showToast,
                            )
                        }
                    }
                }
            }
        }
    }
}
