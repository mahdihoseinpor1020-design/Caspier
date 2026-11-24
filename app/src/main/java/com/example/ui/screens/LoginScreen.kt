package com.example.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.ConnectionConfigStatus
import com.example.data.maskPhone
import com.example.data.toPersianDigits
import com.example.ui.LoginStep
import com.example.ui.LoginUiState
import com.example.ui.components.InteractiveCasperLogo
import com.example.ui.theme.CasperBorder
import com.example.ui.theme.CasperCoral
import com.example.ui.theme.CasperDeepNight
import com.example.ui.theme.CasperEmerald
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperMuted
import com.example.ui.theme.CasperObsidian
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperSapphire
import com.example.ui.theme.CasperTextSecondary
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.SpaceGroteskFontFamily
import com.example.util.TelegramConnector
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun LoginScreen(
    state: LoginUiState,
    connectionStatus: ConnectionConfigStatus,
    onPhoneChange: (String) -> Unit,
    onOtpChange: (String) -> Unit,
    onSendOtp: () -> Unit,
    onResendOtp: () -> Unit,
    onVerifyOtp: () -> Unit,
    onBackToPhone: () -> Unit,
    onLogoTapBurst: () -> Unit,
    onShowMessage: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val density = LocalDensity.current
    val imeBottomPx = WindowInsets.ime.getBottom(density)
    val isImeVisible = imeBottomPx > with(density) { 48.dp.toPx() }
    val scrollState = rememberScrollState()

    val logoSize by animateDpAsState(
        targetValue = if (isImeVisible) 118.dp else 192.dp,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMediumLow),
        label = "login_logo_ime_size",
    )

    var showHeader by remember { mutableStateOf(false) }
    var showLogo by remember { mutableStateOf(false) }
    var showForm by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        showHeader = true
        delay(80)
        showLogo = true
        delay(100)
        showForm = true
    }

    BackHandler(enabled = state.step == LoginStep.OTP_ENTRY) {
        onBackToPhone()
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .imePadding(),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 520.dp)
                .verticalScroll(scrollState)
                .padding(horizontal = 20.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Top,
        ) {
            Spacer(modifier = Modifier.height(if (isImeVisible) 2.dp else 10.dp))
            AnimatedVisibility(
                visible = showHeader,
                enter = fadeIn(tween(380)) + slideInVertically(
                    animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy),
                    initialOffsetY = { -it / 2 },
                ),
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = stringResource(R.string.brand_casper),
                        style = MaterialTheme.typography.displaySmall.copy(
                            fontFamily = SpaceGroteskFontFamily,
                            fontSize = if (isImeVisible) 21.sp else 26.sp,
                            letterSpacing = 7.sp,
                            fontWeight = FontWeight.Bold,
                        ),
                        color = CasperIceBlue,
                    )
                    if (!isImeVisible) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Surface(
                            shape = CircleShape,
                            color = Color(0xCC0D121E),
                            border = BorderStroke(1.dp, CasperIceBlue.copy(alpha = 0.26f)),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .clip(CircleShape)
                                        .background(CasperIceBlue),
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = "OBSIDIAN EDITION",
                                    style = MaterialTheme.typography.labelMedium.copy(
                                        fontFamily = JetBrainsMonoFontFamily,
                                        letterSpacing = 2.4.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    ),
                                    color = CasperIceBlue,
                                )
                            }
                        }
                    }
                }
            }

            AnimatedVisibility(
                visible = showLogo,
                enter = fadeIn(tween(460)) + slideInVertically(
                    animationSpec = spring(
                        dampingRatio = Spring.DampingRatioLowBouncy,
                        stiffness = Spring.StiffnessLow,
                    ),
                    initialOffsetY = { -it / 4 },
                ),
            ) {
                InteractiveCasperLogo(
                    onTapBurst = onLogoTapBurst,
                    size = logoSize,
                )
            }

            AnimatedVisibility(
                visible = showForm,
                enter = fadeIn(tween(420)) + slideInVertically(
                    animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy),
                    initialOffsetY = { it / 3 },
                ),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    AnimatedContent(
                        targetState = state.step,
                        transitionSpec = {
                            (fadeIn(tween(240)) + slideInHorizontally { width ->
                                if (targetState == LoginStep.OTP_ENTRY) -width / 5 else width / 5
                            }).togetherWith(
                                fadeOut(tween(180)) + slideOutHorizontally { width ->
                                    if (targetState == LoginStep.OTP_ENTRY) width / 5 else -width / 5
                                }
                            )
                        },
                        label = "login_step_transition",
                    ) { step ->
                        when (step) {
                            LoginStep.PHONE_ENTRY -> {
                                PhoneStepContent(
                                    state = state,
                                    onPhoneChange = onPhoneChange,
                                    onSendOtp = {
                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                        onSendOtp()
                                    },
                                    onOpenBot = {
                                        TelegramConnector.openTelegramUrl(
                                            context = context,
                                            urlOrPath = "https://t.me/${state.activeBotUsername}",
                                            onInfo = onShowMessage,
                                        )
                                    },
                                    onOpenChannel = { chUrl ->
                                        TelegramConnector.openTelegramUrl(
                                            context = context,
                                            urlOrPath = chUrl,
                                            onInfo = onShowMessage,
                                        )
                                    },
                                )
                            }

                            LoginStep.OTP_ENTRY -> {
                                OtpStepContent(
                                    state = state,
                                    onOtpChange = { value ->
                                        if (value.length > state.otpInput.length) {
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                        }
                                        onOtpChange(value)
                                    },
                                    onVerifyOtp = onVerifyOtp,
                                    onResendOtp = onResendOtp,
                                    onBackToPhone = onBackToPhone,
                                    onOpenBot = {
                                        TelegramConnector.openTelegramUrl(
                                            context = context,
                                            urlOrPath = "https://t.me/${state.activeBotUsername}",
                                            onInfo = onShowMessage,
                                        )
                                    },
                                )
                            }
                        }
                    }

                    val otpBackendReady = connectionStatus.workerConfigured ||
                        (connectionStatus.supabaseConfigured && connectionStatus.botTokenConfigured)
                    if (!otpBackendReady) {
                        Spacer(modifier = Modifier.height(14.dp))
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = CasperDeepNight.copy(alpha = 0.85f),
                            border = BorderStroke(1.dp, CasperBorder),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = stringResource(R.string.secrets_hint),
                                style = MaterialTheme.typography.labelMedium,
                                color = CasperMuted,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(20.dp))
                    Text(
                        text = stringResource(R.string.tagline),
                        style = MaterialTheme.typography.labelLarge.copy(
                            fontFamily = SpaceGroteskFontFamily,
                            letterSpacing = 2.4.sp,
                        ),
                        color = CasperMuted.copy(alpha = 0.65f),
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PhoneStepContent(
    state: LoginUiState,
    onPhoneChange: (String) -> Unit,
    onSendOtp: () -> Unit,
    onOpenBot: () -> Unit,
    onOpenChannel: (String) -> Unit,
) {
    val bringIntoViewRequester = remember { BringIntoViewRequester() }
    val scope = rememberCoroutineScope()

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "گذرنامهٔ فهرست انتظار کاسپیر",
            style = MaterialTheme.typography.headlineMedium,
            color = CasperPearl,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "شمارهٔ همراه متصل به ربات را وارد کنید تا کلید ورود یک‌بارمصرف برایتان ارسال شود.",
            style = MaterialTheme.typography.bodyMedium,
            color = CasperTextSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(16.dp))

        FrostedLoginCard {
            Text(
                text = "شمارهٔ همراه",
                style = MaterialTheme.typography.labelLarge,
                color = CasperIceBlue,
            )
            Spacer(modifier = Modifier.height(8.dp))

            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                OutlinedTextField(
                    value = state.phoneInput,
                    onValueChange = onPhoneChange,
                    placeholder = {
                        Text(
                            text = "09123456789",
                            style = MaterialTheme.typography.titleMedium.copy(
                                fontFamily = JetBrainsMonoFontFamily,
                                letterSpacing = 1.6.sp,
                            ),
                            color = CasperMuted.copy(alpha = 0.55f),
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.PhoneAndroid,
                            contentDescription = "شمارهٔ همراه",
                            tint = CasperIceBlue,
                        )
                    },
                    singleLine = true,
                    textStyle = MaterialTheme.typography.titleMedium.copy(
                        fontFamily = JetBrainsMonoFontFamily,
                        fontSize = 18.sp,
                        letterSpacing = 1.6.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Phone,
                        imeAction = ImeAction.Send,
                    ),
                    keyboardActions = KeyboardActions(
                        onSend = { onSendOtp() },
                    ),
                    shape = RoundedCornerShape(16.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = CasperIceBlue,
                        unfocusedBorderColor = CasperBorder,
                        focusedTextColor = CasperPearl,
                        unfocusedTextColor = CasperPearl,
                        focusedContainerColor = CasperObsidian.copy(alpha = 0.72f),
                        unfocusedContainerColor = CasperObsidian.copy(alpha = 0.56f),
                        cursorColor = CasperIceBlue,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .bringIntoViewRequester(bringIntoViewRequester)
                        .onFocusChanged { focusState ->
                            if (focusState.isFocused) {
                                scope.launch {
                                    delay(160)
                                    bringIntoViewRequester.bringIntoView()
                                }
                            }
                        }
                        .testTag("phone_number_input"),
                )
            }

            if (!state.errorMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = state.errorMessage,
                    style = MaterialTheme.typography.bodyMedium,
                    color = CasperCoral,
                )
            }

            if (!state.requiredChannelUrl.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedButton(
                    onClick = { onOpenChannel(state.requiredChannelUrl) },
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, CasperIceBlue.copy(alpha = 0.55f)),
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = CasperSapphire.copy(alpha = 0.14f),
                        contentColor = CasperIceBlue,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("login_channel_gate_button"),
                ) {
                    Text("✦ عضویت در کانال رسمی کاسپیر (${state.requiredChannelHandle})")
                }
            }

            Spacer(modifier = Modifier.height(14.dp))
            Button(
                onClick = onSendOtp,
                enabled = !state.isSendingOtp,
                shape = RoundedCornerShape(16.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = CasperSapphire,
                    contentColor = CasperPearl,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .testTag("send_otp_button"),
            ) {
                if (state.isSendingOtp) {
                    CircularProgressIndicator(
                        color = CasperPearl,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Text("در حال ارسال کد...")
                } else {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = "ارسال کد تأیید",
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("دریافت کد از ربات تلگرام")
                }
            }

            Spacer(modifier = Modifier.height(10.dp))
            OutlinedButton(
                onClick = onOpenBot,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, CasperBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("open_bot_start_button"),
            ) {
                Text("باز کردن ربات تلگرام (@${state.activeBotUsername})", color = CasperTextSecondary)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun OtpStepContent(
    state: LoginUiState,
    onOtpChange: (String) -> Unit,
    onVerifyOtp: () -> Unit,
    onResendOtp: () -> Unit,
    onBackToPhone: () -> Unit,
    onOpenBot: () -> Unit,
) {
    val focusRequester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val bringIntoViewRequester = remember { BringIntoViewRequester() }
    val scope = rememberCoroutineScope()

    LaunchedEffect(state.step) {
        if (state.step == LoginStep.OTP_ENTRY) {
            delay(220)
            runCatching {
                focusRequester.requestFocus()
                keyboard?.show()
                bringIntoViewRequester.bringIntoView()
            }
        }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "تأیید کد یک‌بارمصرف",
            style = MaterialTheme.typography.headlineMedium,
            color = CasperPearl,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "کد ۶ رقمی ارسال‌شده از ربات تلگرام برای شمارهٔ ${maskPhone(state.normalizedPhone)} را وارد کنید.",
            style = MaterialTheme.typography.bodyMedium,
            color = CasperTextSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(16.dp))

        FrostedLoginCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "کد ۶ رقمی تلگرام",
                    style = MaterialTheme.typography.labelLarge,
                    color = CasperIceBlue,
                )
                TextButton(
                    onClick = onBackToPhone,
                    contentPadding = PaddingValues(horizontal = 8.dp),
                    modifier = Modifier
                        .height(48.dp)
                        .testTag("edit_phone_button"),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                        contentDescription = "تغییر شماره",
                        tint = CasperMuted,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text("تغییر شماره", color = CasperMuted)
                }
            }

            Spacer(modifier = Modifier.height(8.dp))
            SixDigitOtpBoxes(
                code = state.otpInput,
                onCodeChange = onOtpChange,
                focusRequester = focusRequester,
                onDone = onVerifyOtp,
                modifier = Modifier
                    .bringIntoViewRequester(bringIntoViewRequester)
                    .onFocusChanged { fs ->
                        if (fs.isFocused) {
                            scope.launch {
                                delay(160)
                                bringIntoViewRequester.bringIntoView()
                            }
                        }
                    },
            )

            if (!state.infoMessage.isNullOrBlank() && state.errorMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = state.infoMessage,
                    style = MaterialTheme.typography.labelMedium,
                    color = CasperEmerald,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (!state.errorMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = state.errorMessage,
                    style = MaterialTheme.typography.bodyMedium,
                    color = CasperCoral,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Spacer(modifier = Modifier.height(14.dp))
            Button(
                onClick = onVerifyOtp,
                enabled = !state.isVerifyingOtp && state.otpInput.length == 6,
                shape = RoundedCornerShape(16.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = CasperSapphire,
                    contentColor = CasperPearl,
                    disabledContainerColor = CasperSapphire.copy(alpha = 0.35f),
                    disabledContentColor = CasperPearl.copy(alpha = 0.55f),
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .testTag("verify_otp_button"),
            ) {
                if (state.isVerifyingOtp) {
                    CircularProgressIndicator(
                        color = CasperPearl,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Text("در حال بررسی کد...")
                } else {
                    Icon(
                        imageVector = Icons.Rounded.CheckCircle,
                        contentDescription = "تأیید و ورود",
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("تأیید و ورود به فهرست انتظار")
                }
            }

            Spacer(modifier = Modifier.height(10.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = onOpenBot,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, CasperBorder),
                    modifier = Modifier
                        .weight(1f)
                        .height(48.dp)
                        .testTag("open_telegram_bot_button"),
                ) {
                    Text("باز کردن تلگرام", color = CasperIceBlue)
                }

                OutlinedButton(
                    onClick = onResendOtp,
                    enabled = state.resendSecondsLeft == 0 && !state.isSendingOtp,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, CasperBorder),
                    modifier = Modifier
                        .weight(1f)
                        .height(48.dp)
                        .testTag("resend_otp_button"),
                ) {
                    Text(
                        text = if (state.resendSecondsLeft > 0) {
                            "ارسال مجدد (${state.resendSecondsLeft.toPersianDigits()})"
                        } else {
                            "ارسال مجدد کد"
                        },
                        color = if (state.resendSecondsLeft == 0) CasperPearl else CasperMuted,
                    )
                }
            }
        }
    }
}

@Composable
private fun SixDigitOtpBoxes(
    code: String,
    onCodeChange: (String) -> Unit,
    focusRequester: FocusRequester,
    onDone: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val interactionSource = remember { MutableInteractionSource() }
    val pulseTransition = rememberInfiniteTransition(label = "otp_cursor")
    val cursorAlpha by pulseTransition.animateFloat(
        initialValue = 0.25f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(620),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "otp_cursor_alpha",
    )

    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Box(
            modifier = modifier
                .fillMaxWidth()
                .clickable(
                    interactionSource = interactionSource,
                    indication = null,
                ) {
                    runCatching { focusRequester.requestFocus() }
                    keyboard?.show()
                },
        ) {
            BasicTextField(
                value = code,
                onValueChange = onCodeChange,
                singleLine = true,
                cursorBrush = SolidColor(Color.Transparent),
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.NumberPassword,
                    imeAction = ImeAction.Done,
                ),
                keyboardActions = KeyboardActions(onDone = { onDone() }),
                modifier = Modifier
                    .fillMaxWidth()
                    .focusRequester(focusRequester)
                    .testTag("otp_code_input"),
                decorationBox = {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        repeat(6) { index ->
                            val ch = code.getOrNull(index)?.toString().orEmpty()
                            val isActive = index == code.length.coerceAtMost(5)
                            val popScale by animateFloatAsState(
                                targetValue = if (ch.isNotEmpty()) 1.03f else 1f,
                                animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy),
                                label = "otp_cell_scale_$index",
                            )

                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(56.dp)
                                    .graphicsLayer {
                                        scaleX = popScale
                                        scaleY = popScale
                                    }
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(
                                        if (ch.isNotEmpty()) {
                                            CasperSapphire.copy(alpha = 0.16f)
                                        } else {
                                            CasperObsidian.copy(alpha = 0.72f)
                                        }
                                    )
                                    .border(
                                        width = if (isActive) 1.5.dp else 1.dp,
                                        color = when {
                                            isActive -> CasperIceBlue
                                            ch.isNotEmpty() -> CasperSapphire.copy(alpha = 0.7f)
                                            else -> CasperBorder
                                        },
                                        shape = RoundedCornerShape(14.dp),
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (ch.isNotEmpty()) {
                                    Text(
                                        text = ch,
                                        style = MaterialTheme.typography.headlineMedium.copy(
                                            fontFamily = JetBrainsMonoFontFamily,
                                            fontSize = 22.sp,
                                            fontWeight = FontWeight.Bold,
                                            fontFeatureSettings = "tnum",
                                        ),
                                        color = CasperPearl,
                                    )
                                } else if (isActive && code.length < 6) {
                                    Box(
                                        modifier = Modifier
                                            .width(2.dp)
                                            .height(22.dp)
                                            .background(CasperIceBlue.copy(alpha = cursorAlpha)),
                                    )
                                }
                            }
                        }
                    }
                },
            )
        }
    }
}

@Composable
private fun FrostedLoginCard(
    content: @Composable () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = Color(0xDC0E131E),
        border = BorderStroke(
            width = 1.dp,
            brush = Brush.verticalGradient(
                colors = listOf(Color(0x33FFFFFF), Color(0x188DB2FF), Color(0x0EFFFFFF)),
            ),
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp),
        ) {
            content()
        }
    }
}
