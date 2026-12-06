package com.caspier.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Campaign
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Smartphone
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.caspier.app.network.CaspierApiClient
import com.caspier.app.ui.components.CosmicBackground
import com.caspier.app.ui.components.CosmicCard
import com.caspier.app.ui.components.GlowPrimaryButton
import com.caspier.app.ui.components.InteractiveCaspierLogo
import com.caspier.app.ui.components.SoftSecondaryButton
import com.caspier.app.ui.theme.CaspierAccent
import com.caspier.app.ui.theme.CaspierBgElevated
import com.caspier.app.ui.theme.CaspierBorder
import com.caspier.app.ui.theme.CaspierDanger
import com.caspier.app.ui.theme.CaspierSuccess
import com.caspier.app.ui.theme.CaspierTextMuted
import com.caspier.app.ui.theme.CaspierTextPrimary
import com.caspier.app.ui.theme.CaspierTextSecondary
import com.caspier.app.ui.theme.CaspierVioletSoft
import com.caspier.app.ui.theme.toPersianDigits
import com.caspier.app.viewmodel.CaspierUiState
import com.caspier.app.viewmodel.LoginStep

@Composable
fun LoginScreen(
    state: CaspierUiState,
    onPhoneChange: (String) -> Unit,
    onOtpChange: (String) -> Unit,
    onSendOtp: () -> Unit,
    onVerifyOtp: () -> Unit,
    onBackToPhone: () -> Unit,
    onOpenTelegramUrl: (String) -> Unit,
) {
    CosmicBackground {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 22.dp, vertical = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
            ) {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .background(CaspierAccent, CircleShape),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = "کاسپیر",
                    color = CaspierTextPrimary,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
            }
            Text(
                text = "احراز هویت امن و پیگیری پرونده",
                color = CaspierTextSecondary,
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 4.dp),
            )

            Spacer(modifier = Modifier.height(12.dp))
            InteractiveCaspierLogo(size = 152.dp)
            Spacer(modifier = Modifier.height(12.dp))

            if (state.loginStep == LoginStep.PHONE_ENTRY) {
                Text(
                    text = "ورود به پروندهٔ کاسپیر",
                    color = CaspierTextPrimary,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = "شمارهٔ همراه متصل به ربات تلگرام را بنویسید تا کد ورود یک‌بارمصرف برایتان ارسال شود.",
                    color = CaspierTextSecondary,
                    fontSize = 13.5.sp,
                    lineHeight = 21.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(18.dp))

                CosmicCard(accentBorder = true) {
                    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                        OutlinedTextField(
                            value = state.phoneInput,
                            onValueChange = onPhoneChange,
                            singleLine = true,
                            placeholder = { Text("09123456789", color = CaspierTextMuted) },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Rounded.Smartphone,
                                    contentDescription = null,
                                    tint = CaspierVioletSoft,
                                )
                            },
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Phone,
                                imeAction = ImeAction.Send,
                            ),
                            keyboardActions = KeyboardActions(onSend = { onSendOtp() }),
                            textStyle = TextStyle(
                                color = CaspierTextPrimary,
                                fontSize = 18.sp,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = 1.5.sp,
                            ),
                            shape = RoundedCornerShape(16.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = CaspierAccent,
                                unfocusedBorderColor = CaspierBorder,
                                focusedContainerColor = CaspierBgElevated,
                                unfocusedContainerColor = CaspierBgElevated,
                                cursorColor = CaspierAccent,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    if (!state.loginError.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Text(
                            text = state.loginError,
                            color = CaspierDanger,
                            fontSize = 12.5.sp,
                            lineHeight = 19.sp,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    if (!state.requiredChannelUrl.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(12.dp))
                        SoftSecondaryButton(
                            text = "عضویت در کانال رسمی (${state.requiredChannelHandle ?: "@CaspierChannel"})",
                            onClick = { onOpenTelegramUrl(state.requiredChannelUrl) },
                            borderColor = CaspierAccent.copy(alpha = 0.55f),
                            textColor = CaspierVioletSoft,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    Spacer(modifier = Modifier.height(14.dp))
                    GlowPrimaryButton(
                        text = "دریافت کلید ورود از تلگرام",
                        onClick = onSendOtp,
                        loading = state.isMutating,
                        enabled = state.configReady,
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))
                TextButton(
                    onClick = { onOpenTelegramUrl("https://t.me/${state.botUsername}") },
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = null,
                        tint = CaspierVioletSoft,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = "گشودن ربات کاسپیر (@${state.botUsername})",
                        color = CaspierTextSecondary,
                        fontSize = 13.sp,
                    )
                }
            } else {
                Text(
                    text = "کد شش‌رقمی تلگرام",
                    color = CaspierTextPrimary,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = "کد ارسال‌شده برای ${CaspierApiClient.maskPhone(state.normalizedPhone)} را وارد کنید.",
                    color = CaspierTextSecondary,
                    fontSize = 13.5.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(18.dp))

                CosmicCard(accentBorder = true) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "کد یک‌بارمصرف",
                            color = CaspierVioletSoft,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        TextButton(onClick = onBackToPhone) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = null,
                                tint = CaspierTextSecondary,
                                modifier = Modifier.size(15.dp),
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text("تغییر شماره", color = CaspierTextSecondary, fontSize = 12.5.sp)
                        }
                    }

                    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                        OutlinedTextField(
                            value = state.otpInput,
                            onValueChange = onOtpChange,
                            singleLine = true,
                            placeholder = { Text("123456", color = CaspierTextMuted) },
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Number,
                                imeAction = ImeAction.Done,
                            ),
                            keyboardActions = KeyboardActions(onDone = { onVerifyOtp() }),
                            textStyle = TextStyle(
                                color = CaspierTextPrimary,
                                fontSize = 24.sp,
                                fontWeight = FontWeight.Bold,
                                textAlign = TextAlign.Center,
                                letterSpacing = 8.sp,
                            ),
                            shape = RoundedCornerShape(16.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = CaspierAccent,
                                unfocusedBorderColor = CaspierBorder,
                                focusedContainerColor = CaspierBgElevated,
                                unfocusedContainerColor = CaspierBgElevated,
                                cursorColor = CaspierAccent,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        repeat(6) { idx ->
                            val ch = state.otpInput.getOrNull(idx)?.toString() ?: ""
                            Surface(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(44.dp),
                                shape = RoundedCornerShape(12.dp),
                                color = if (ch.isNotEmpty()) CaspierAccent.copy(alpha = 0.18f) else CaspierBgElevated,
                                border = BorderStroke(
                                    width = 1.dp,
                                    color = if (ch.isNotEmpty()) CaspierAccent else CaspierBorder,
                                ),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Text(
                                        text = if (ch.isNotEmpty()) toPersianDigits(ch) else "•",
                                        color = if (ch.isNotEmpty()) CaspierTextPrimary else CaspierTextMuted,
                                        fontSize = 18.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }
                        }
                    }

                    if (!state.loginInfo.isNullOrBlank() && state.loginError.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Text(
                            text = state.loginInfo,
                            color = CaspierSuccess,
                            fontSize = 12.5.sp,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (!state.loginError.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Text(
                            text = state.loginError,
                            color = CaspierDanger,
                            fontSize = 12.5.sp,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    Spacer(modifier = Modifier.height(14.dp))
                    GlowPrimaryButton(
                        text = "تأیید و ورود به پرونده",
                        onClick = onVerifyOtp,
                        loading = state.isMutating,
                        enabled = state.otpInput.length == 6,
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                ) {
                    TextButton(onClick = { onOpenTelegramUrl("https://t.me/${state.botUsername}") }) {
                        Icon(
                            imageVector = Icons.Rounded.Campaign,
                            contentDescription = null,
                            tint = CaspierVioletSoft,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("گشودن تلگرام", color = CaspierVioletSoft, fontSize = 13.sp)
                    }
                    TextButton(
                        onClick = onSendOtp,
                        enabled = state.resendSecondsLeft == 0 && !state.isMutating,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.CheckCircle,
                            contentDescription = null,
                            tint = if (state.resendSecondsLeft == 0) CaspierTextPrimary else CaspierTextMuted,
                            modifier = Modifier.size(15.dp),
                        )
                        Spacer(modifier = Modifier.width(5.dp))
                        Text(
                            text = if (state.resendSecondsLeft > 0) {
                                "ارسال مجدد (${toPersianDigits(state.resendSecondsLeft.toString())})"
                            } else {
                                "ارسال مجدد کد"
                            },
                            color = if (state.resendSecondsLeft == 0) CaspierTextPrimary else CaspierTextMuted,
                            fontSize = 13.sp,
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(22.dp))
            Text(
                text = "کاسپیر · معماری گزینش مرحله‌ای و یادگیری هوشمند",
                color = CaspierTextMuted,
                fontSize = 11.5.sp,
                textAlign = TextAlign.Center,
            )
        }
    }
}
