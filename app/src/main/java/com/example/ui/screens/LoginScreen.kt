package com.example.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.CubicBezierEasing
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
import androidx.compose.material.icons.rounded.Campaign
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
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
import com.example.ui.components.LiquidGlassSurface
import com.example.ui.components.MonoMetaLabel
import com.example.ui.components.tactilePress
import com.example.ui.theme.CasperTheme
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.util.TelegramConnector
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val AppleOutEase = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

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
    val colors = CasperTheme.colors
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val density = LocalDensity.current
    val imeBottomPx = WindowInsets.ime.getBottom(density)
    val isImeVisible = imeBottomPx > with(density) { 48.dp.toPx() }
    val scrollState = rememberScrollState()

    val logoSize by animateDpAsState(
        targetValue = if (isImeVisible) 110.dp else 192.dp,
        animationSpec = spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow),
        label = "login_logo_ime_size",
    )

    var showHeader by remember { mutableStateOf(false) }
    var showLogo by remember { mutableStateOf(false) }
    var showForm by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        showHeader = true
        delay(55)
        showLogo = true
        delay(85)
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
                .widthIn(max = 500.dp)
                .verticalScroll(scrollState)
                .padding(horizontal = 24.dp, vertical = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Spacer(modifier = Modifier.height(if (isImeVisible) 2.dp else 14.dp))

            AnimatedVisibility(
                visible = showHeader,
                enter = fadeIn(tween(420, easing = AppleOutEase)) + slideInVertically(
                    animationSpec = tween(420, easing = AppleOutEase),
                    initialOffsetY = { -it / 3 },
                ),
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .background(colors.accent, CircleShape),
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = stringResource(R.string.brand_casper),
                            style = MaterialTheme.typography.titleLarge.copy(
                                fontSize = if (isImeVisible) 18.sp else 20.sp,
                                fontWeight = FontWeight.Bold,
                            ),
                            color = colors.ink,
                        )
                    }
                    if (!isImeVisible) {
                        Spacer(modifier = Modifier.height(4.dp))
                        MonoMetaLabel(
                            text = "احراز هویت امن و پیگیری پرونده",
                            color = colors.muted,
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(if (isImeVisible) 2.dp else 8.dp))

            AnimatedVisibility(
                visible = showLogo,
                enter = fadeIn(tween(520, easing = AppleOutEase)),
            ) {
                InteractiveCasperLogo(
                    onTapBurst = onLogoTapBurst,
                    size = logoSize,
                )
            }

            Spacer(modifier = Modifier.height(if (isImeVisible) 4.dp else 10.dp))

            AnimatedVisibility(
                visible = showForm,
                enter = fadeIn(tween(460, easing = AppleOutEase)) + slideInVertically(
                    animationSpec = tween(460, easing = AppleOutEase),
                    initialOffsetY = { it / 5 },
                ),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    AnimatedContent(
                        targetState = state.step,
                        transitionSpec = {
                            (fadeIn(tween(280, easing = AppleOutEase)) + slideInHorizontally(
                                animationSpec = tween(320, easing = AppleOutEase),
                            ) { w -> if (targetState == LoginStep.OTP_ENTRY) -w / 6 else w / 6 })
                                .togetherWith(
                                    fadeOut(tween(180)) + slideOutHorizontally { w ->
                                        if (targetState == LoginStep.OTP_ENTRY) w / 6 else -w / 6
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
                        Spacer(modifier = Modifier.height(18.dp))
                        Text(
                            text = stringResource(R.string.secrets_hint),
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.muted,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(horizontal = 12.dp),
                        )
                    }

                    Spacer(modifier = Modifier.height(28.dp))
                    MonoMetaLabel(
                        text = stringResource(R.string.tagline),
                        color = colors.muted.copy(alpha = 0.6f),
                    )
                    Spacer(modifier = Modifier.height(14.dp))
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
    val colors = CasperTheme.colors
    val bringIntoViewRequester = remember { BringIntoViewRequester() }
    val scope = rememberCoroutineScope()

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "ورود به پروندهٔ کاسپیر",
            style = MaterialTheme.typography.headlineMedium.copy(
                fontWeight = FontWeight.Bold,
                fontSize = 24.sp,
            ),
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "شمارهٔ همراه متصل به ربات تلگرام را بنویسید تا کد ورود یک‌بارمصرف برایتان ارسال شود.",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(max = 320.dp),
        )
        Spacer(modifier = Modifier.height(24.dp))

        LiquidGlassSurface(shapeRadius = 24.dp, contentPadding = 20.dp) {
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
                            color = colors.muted.copy(alpha = 0.60f),
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.PhoneAndroid,
                            contentDescription = "شمارهٔ همراه",
                            tint = colors.accentHighlight,
                        )
                    },
                    singleLine = true,
                    textStyle = MaterialTheme.typography.titleMedium.copy(
                        fontFamily = JetBrainsMonoFontFamily,
                        fontSize = 18.sp,
                        letterSpacing = 1.8.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Phone,
                        imeAction = ImeAction.Send,
                    ),
                    keyboardActions = KeyboardActions(onSend = { onSendOtp() }),
                    shape = RoundedCornerShape(16.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = colors.accent,
                        unfocusedBorderColor = colors.hairline,
                        focusedTextColor = colors.ink,
                        unfocusedTextColor = colors.ink,
                        focusedContainerColor = colors.fieldBackgroundFocused,
                        unfocusedContainerColor = colors.fieldBackground,
                        cursorColor = colors.accent,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .bringIntoViewRequester(bringIntoViewRequester)
                        .onFocusChanged { fs ->
                            if (fs.isFocused) {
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
                Spacer(modifier = Modifier.height(12.dp))
                Text(
                    text = state.errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.bad,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (!state.requiredChannelUrl.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(12.dp))
                OutlinedButton(
                    onClick = { onOpenChannel(state.requiredChannelUrl) },
                    shape = CircleShape,
                    border = BorderStroke(0.8.dp, colors.accent.copy(alpha = 0.50f)),
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = colors.accentSoft,
                        contentColor = colors.accentHighlight,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .tactilePress()
                        .testTag("login_channel_gate_button"),
                ) {
                    Icon(Icons.Rounded.Campaign, contentDescription = "کانال", modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("عضویت در کانال رسمی (${state.requiredChannelHandle})")
                }
            }

            Spacer(modifier = Modifier.height(16.dp))
            Button(
                onClick = onSendOtp,
                enabled = !state.isSendingOtp,
                shape = CircleShape,
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.accent,
                    contentColor = colors.onAccent,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .tactilePress()
                    .testTag("send_otp_button"),
            ) {
                if (state.isSendingOtp) {
                    CircularProgressIndicator(
                        color = colors.onAccent,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Text("در حال ارسال کلید...")
                } else {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = "ارسال کد تأیید",
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("دریافت کلید ورود از تلگرام")
                }
            }
        }

        Spacer(modifier = Modifier.height(14.dp))
        TextButton(
            onClick = onOpenBot,
            modifier = Modifier
                .height(48.dp)
                .tactilePress()
                .testTag("open_bot_start_button"),
        ) {
            Text(
                text = "گشودن ربات کاسپیر (@${state.activeBotUsername})",
                style = MaterialTheme.typography.labelLarge,
                color = colors.muted,
            )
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
    val colors = CasperTheme.colors
    val focusRequester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val bringIntoViewRequester = remember { BringIntoViewRequester() }
    val scope = rememberCoroutineScope()

    LaunchedEffect(state.step) {
        if (state.step == LoginStep.OTP_ENTRY) {
            delay(200)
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
            text = "کد شش‌رقمی تلگرام",
            style = MaterialTheme.typography.headlineMedium.copy(
                fontWeight = FontWeight.Bold,
                fontSize = 24.sp,
            ),
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "کد ارسال‌شده برای ${maskPhone(state.normalizedPhone)} را وارد کنید.",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(22.dp))

        LiquidGlassSurface(shapeRadius = 24.dp, contentPadding = 20.dp) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MonoMetaLabel(text = "کد یک‌بارمصرف", color = colors.accentHighlight)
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
                        tint = colors.muted,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text("تغییر شماره", color = colors.muted)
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
                    color = colors.ok,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (!state.errorMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = state.errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.bad,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Spacer(modifier = Modifier.height(16.dp))
            Button(
                onClick = onVerifyOtp,
                enabled = !state.isVerifyingOtp && state.otpInput.length == 6,
                shape = CircleShape,
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.accent,
                    contentColor = colors.onAccent,
                    disabledContainerColor = colors.accent.copy(alpha = 0.25f),
                    disabledContentColor = colors.muted,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .tactilePress()
                    .testTag("verify_otp_button"),
            ) {
                if (state.isVerifyingOtp) {
                    CircularProgressIndicator(
                        color = colors.onAccent,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Text("در حال بررسی...")
                } else {
                    Icon(
                        imageVector = Icons.Rounded.CheckCircle,
                        contentDescription = "تأیید و ورود",
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("تأیید و ورود به پرونده")
                }
            }
        }

        Spacer(modifier = Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(
                onClick = onOpenBot,
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp)
                    .testTag("open_telegram_bot_button"),
            ) {
                Text("گشودن تلگرام", color = colors.accentHighlight)
            }

            TextButton(
                onClick = onResendOtp,
                enabled = state.resendSecondsLeft == 0 && !state.isSendingOtp,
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
                    color = if (state.resendSecondsLeft == 0) colors.ink else colors.muted,
                )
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
    val colors = CasperTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val interactionSource = remember { MutableInteractionSource() }
    val pulseTransition = rememberInfiniteTransition(label = "otp_cursor")
    val cursorAlpha by pulseTransition.animateFloat(
        initialValue = 0.2f,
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
                                targetValue = if (ch.isNotEmpty()) 1.035f else 1f,
                                animationSpec = spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMedium),
                                label = "otp_cell_scale_$index",
                            )

                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(54.dp)
                                    .graphicsLayer {
                                        scaleX = popScale
                                        scaleY = popScale
                                    }
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(
                                        if (ch.isNotEmpty()) colors.accentSoft else colors.fieldBackground
                                    )
                                    .border(
                                        width = if (isActive) 1.5.dp else 0.8.dp,
                                        color = when {
                                            isActive -> colors.accent
                                            ch.isNotEmpty() -> colors.accent.copy(alpha = 0.50f)
                                            else -> colors.hairline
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
                                            fontSize = 21.sp,
                                            fontWeight = FontWeight.Bold,
                                            fontFeatureSettings = "tnum",
                                        ),
                                        color = colors.ink,
                                    )
                                } else if (isActive && code.length < 6) {
                                    Box(
                                        modifier = Modifier
                                            .width(2.dp)
                                            .height(22.dp)
                                            .background(colors.accent.copy(alpha = cursorAlpha)),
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
