package com.example.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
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
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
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
import com.example.ui.theme.CasperBorder
import com.example.ui.theme.CasperCoral
import com.example.ui.theme.CasperEmerald
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperMuted
import com.example.ui.theme.CasperObsidian
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperSapphire
import com.example.ui.theme.CasperTextSecondary
import com.example.ui.theme.SpaceGroteskFontFamily
import com.example.util.TelegramConnector
import kotlinx.coroutines.delay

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

    var showHeader by remember { mutableStateOf(false) }
    var showLogo by remember { mutableStateOf(false) }
    var showForm by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        showHeader = true
        delay(110)
        showLogo = true
        delay(150)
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
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Top,
        ) {
            Spacer(modifier = Modifier.height(12.dp))
            AnimatedVisibility(
                visible = showHeader,
                enter = fadeIn(tween(420)) + slideInVertically(
                    animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy),
                    initialOffsetY = { -it / 2 },
                ),
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = stringResource(R.string.brand_casper),
                        style = MaterialTheme.typography.displaySmall.copy(
                            fontFamily = SpaceGroteskFontFamily,
                            fontSize = 26.sp,
                            letterSpacing = 7.sp,
                            fontWeight = FontWeight.Bold,
                        ),
                        color = CasperIceBlue,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Surface(
                        shape = CircleShape,
                        color = CasperSapphire.copy(alpha = 0.16f),
                        border = BorderStroke(1.dp, CasperIceBlue.copy(alpha = 0.35f)),
                    ) {
                        Text(
                            text = "WAITLIST",
                            style = MaterialTheme.typography.labelMedium.copy(
                                fontFamily = SpaceGroteskFontFamily,
                                letterSpacing = 3.sp,
                                fontWeight = FontWeight.Bold,
                            ),
                            color = CasperIceBlue,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                        )
                    }
                }
            }

            AnimatedVisibility(
                visible = showLogo,
                enter = fadeIn(tween(520)) + slideInVertically(
                    animationSpec = spring(
                        dampingRatio = Spring.DampingRatioLowBouncy,
                        stiffness = Spring.StiffnessLow,
                    ),
                    initialOffsetY = { -it / 4 },
                ),
            ) {
                InteractiveCasperLogo(
                    onTapBurst = onLogoTapBurst,
                    size = 196.dp,
                )
            }

            AnimatedVisibility(
                visible = showForm,
                enter = fadeIn(tween(480)) + slideInVertically(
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
                            (fadeIn(tween(260)) + slideInHorizontally { width ->
                                if (targetState == LoginStep.OTP_ENTRY) -width / 4 else width / 4
                            }).togetherWith(
                                fadeOut(tween(200)) + slideOutHorizontally { width ->
                                    if (targetState == LoginStep.OTP_ENTRY) width / 4 else -width / 4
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
                    if (!otpBackendReady || !connectionStatus.supabaseConfigured) {
                        Spacer(modifier = Modifier.height(14.dp))
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = Color(0x0AFFFFFF),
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

                    Spacer(modifier = Modifier.height(22.dp))
                    Text(
                        text = stringResource(R.string.tagline),
                        style = MaterialTheme.typography.labelLarge.copy(
                            fontFamily = SpaceGroteskFontFamily,
                            letterSpacing = 2.sp,
                        ),
                        color = CasperMuted.copy(alpha = 0.68f),
                    )
                }
            }
        }
    }
}

@Composable
private fun PhoneStepContent(
    state: LoginUiState,
    onPhoneChange: (String) -> Unit,
    onSendOtp: () -> Unit,
    onOpenBot: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "به لیست انتظار کاسپیر خوش اومدی ✨",
            style = MaterialTheme.typography.headlineMedium,
            color = CasperPearl,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "شماره موبایلت رو وارد کن تا ربات تلگرام کد ورود رو برات پیام کنه 💙",
            style = MaterialTheme.typography.bodyMedium,
            color = CasperTextSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(18.dp))

        FrostedLoginCard {
            Text(
                text = "شماره موبایل",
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
                                fontFamily = SpaceGroteskFontFamily,
                                letterSpacing = 1.5.sp,
                            ),
                            color = CasperMuted.copy(alpha = 0.55f),
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.PhoneAndroid,
                            contentDescription = "شماره موبایل",
                            tint = CasperIceBlue,
                        )
                    },
                    singleLine = true,
                    textStyle = MaterialTheme.typography.titleMedium.copy(
                        fontFamily = SpaceGroteskFontFamily,
                        fontSize = 18.sp,
                        letterSpacing = 1.5.sp,
                        fontWeight = FontWeight.SemiBold,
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
                        focusedContainerColor = CasperObsidian.copy(alpha = 0.55f),
                        unfocusedContainerColor = CasperObsidian.copy(alpha = 0.40f),
                        cursorColor = CasperIceBlue,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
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
                    Text("در حال ارسال به تلگرام...")
                } else {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = "ارسال کد تایید",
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
                Text("شروع ربات تلگرام (@${state.activeBotUsername})", color = CasperTextSecondary)
            }
        }
    }
}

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
    LaunchedEffect(Unit) {
        delay(180)
        runCatching { focusRequester.requestFocus() }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "کد تایید ارسال شد ✉️",
            style = MaterialTheme.typography.headlineMedium,
            color = CasperPearl,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "کد ۶ رقمی پیام‌شده از ربات تلگرام برای شماره ${maskPhone(state.normalizedPhone)} رو وارد کن",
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
                        contentDescription = "تایید و ورود",
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("تایید و ورود به لیست انتظار")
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
) {
    val keyboard = LocalSoftwareKeyboardController.current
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
        BasicTextField(
            value = code,
            onValueChange = onCodeChange,
            singleLine = true,
            cursorBrush = SolidColor(Color.Transparent),
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Number,
                imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(onDone = { onDone() }),
            modifier = Modifier
                .fillMaxWidth()
                .focusRequester(focusRequester)
                .testTag("otp_code_input"),
            decorationBox = {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            runCatching { focusRequester.requestFocus() }
                            keyboard?.show()
                        },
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
                                        CasperObsidian.copy(alpha = 0.55f)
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
                                        fontFamily = SpaceGroteskFontFamily,
                                        fontSize = 22.sp,
                                        fontWeight = FontWeight.Bold,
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

@Composable
private fun FrostedLoginCard(
    content: @Composable () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = Color(0x0DFFFFFF),
        border = BorderStroke(
            width = 1.dp,
            brush = Brush.linearGradient(
                colors = listOf(Color(0x26FFFFFF), Color(0x188DB2FF)),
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
