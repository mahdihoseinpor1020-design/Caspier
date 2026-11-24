package com.example.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateIntAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.MedalInfo
import com.example.data.WaitlistState
import com.example.data.WaitlistStatus
import com.example.data.toPersianDigits
import com.example.ui.WaitlistUiState
import com.example.ui.components.InteractiveCasperLogo
import com.example.ui.components.MedalInspectorSheet
import com.example.ui.components.MedalTile
import com.example.ui.theme.CasperBorder
import com.example.ui.theme.CasperCoral
import com.example.ui.theme.CasperDeepNight
import com.example.ui.theme.CasperEmerald
import com.example.ui.theme.CasperGold
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperMuted
import com.example.ui.theme.CasperObsidian
import com.example.ui.theme.CasperPanel
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperSapphire
import com.example.ui.theme.CasperTextSecondary
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.SpaceGroteskFontFamily
import com.example.util.TelegramConnector

@Composable
fun WaitlistScreen(
    waitlistState: WaitlistUiState,
    isMutating: Boolean,
    botUsername: String,
    onLogoTapBurst: () -> Unit,
    onRefresh: () -> Unit,
    onRevealInvite: () -> Unit,
    onOptOut: () -> Unit,
    onSignOut: () -> Unit,
    onShowMessage: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var selectedMedal by remember { mutableStateOf<MedalInfo?>(null) }
    var showOptOutConfirm by remember { mutableStateOf(false) }

    Box(
        modifier = modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 560.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                OutlinedButton(
                    onClick = onSignOut,
                    border = BorderStroke(1.dp, CasperBorder),
                    shape = CircleShape,
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = Color(0x0EFFFFFF),
                        contentColor = CasperTextSecondary,
                    ),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
                    modifier = Modifier
                        .height(48.dp)
                        .testTag("sign_out_button"),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Logout,
                        contentDescription = "خروج از حساب",
                        tint = CasperIceBlue,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("خروج", style = MaterialTheme.typography.labelLarge)
                }

                Surface(
                    shape = CircleShape,
                    color = Color(0xCC0D121E),
                    border = BorderStroke(1.dp, CasperIceBlue.copy(alpha = 0.24f)),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(CasperIceBlue),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = "OBSIDIAN",
                            style = MaterialTheme.typography.labelMedium.copy(
                                fontFamily = JetBrainsMonoFontFamily,
                                letterSpacing = 2.sp,
                            ),
                            color = CasperIceBlue,
                        )
                    }
                }

                IconButton(
                    onClick = onRefresh,
                    modifier = Modifier
                        .size(48.dp)
                        .testTag("refresh_waitlist_button"),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = "به‌روزرسانی وضعیت فهرست انتظار",
                        tint = CasperMuted,
                    )
                }
            }

            Spacer(modifier = Modifier.height(2.dp))

            Text(
                text = stringResource(R.string.brand_casper),
                style = MaterialTheme.typography.titleMedium.copy(
                    fontFamily = SpaceGroteskFontFamily,
                    letterSpacing = 6.sp,
                    fontWeight = FontWeight.Bold,
                ),
                color = CasperIceBlue,
            )

            InteractiveCasperLogo(
                onTapBurst = onLogoTapBurst,
                size = 208.dp,
            )

            when (waitlistState) {
                is WaitlistUiState.Loading -> {
                    Text(
                        text = "در حال دریافت وضعیت فهرست انتظار...",
                        style = MaterialTheme.typography.headlineMedium,
                        color = CasperPearl,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    CircularProgressIndicator(color = CasperIceBlue)
                }

                is WaitlistUiState.Error -> {
                    Text(
                        text = "ارتباط با سرور برقرار نشد",
                        style = MaterialTheme.typography.headlineMedium,
                        color = CasperPearl,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = waitlistState.message,
                        style = MaterialTheme.typography.bodyMedium,
                        color = CasperTextSecondary,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    GlassPanel {
                        Button(
                            onClick = onRefresh,
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = CasperSapphire),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("retry_waitlist_button"),
                        ) {
                            Text("تلاش دوباره")
                        }
                    }
                }

                is WaitlistUiState.Success -> {
                    WaitlistContent(
                        state = waitlistState.waitlist,
                        isMutating = isMutating,
                        botUsername = botUsername,
                        onMedalClick = { selectedMedal = it },
                        onRevealInvite = onRevealInvite,
                        onVerifyChannel = onRefresh,
                        onCopyInvite = { text ->
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("Casper Invite", text))
                            onShowMessage("کد و پیوند دعوت در حافظه کپی شد.")
                        },
                        onShareInvite = { state ->
                            val link = state.inviteLink.orEmpty()
                            val shareMsg = "${context.getString(R.string.share_waitlist_text)}\n$link"
                            val intent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, shareMsg)
                            }
                            context.startActivity(Intent.createChooser(intent, "دعوت از همراهان"))
                        },
                        onOpenTelegramUrl = { tgUrl ->
                            TelegramConnector.openTelegramUrl(
                                context = context,
                                urlOrPath = tgUrl,
                                onInfo = onShowMessage,
                            )
                        },
                        onOpenWebsite = { url ->
                            runCatching {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                            }
                        },
                        onRequestOptOut = { showOptOutConfirm = true },
                    )
                }
            }

            Spacer(modifier = Modifier.height(22.dp))
            Text(
                text = stringResource(R.string.tagline),
                style = MaterialTheme.typography.labelLarge.copy(
                    fontFamily = SpaceGroteskFontFamily,
                    letterSpacing = 2.4.sp,
                ),
                color = CasperMuted.copy(alpha = 0.68f),
            )
            Spacer(modifier = Modifier.height(20.dp))
        }
    }

    selectedMedal?.let { medal ->
        MedalInspectorSheet(
            medal = medal,
            onDismiss = { selectedMedal = null },
        )
    }

    if (showOptOutConfirm) {
        AlertDialog(
            onDismissRequest = { showOptOutConfirm = false },
            containerColor = CasperPanel,
            titleContentColor = CasperPearl,
            textContentColor = CasperTextSecondary,
            title = { Text("لغو عضویت و پاک‌سازی اطلاعات؟") },
            text = {
                Text("نام، شمارهٔ همراه و شناسهٔ تلگرام شما از فهرست انتظار پاک خواهد شد و جایگاه فعلی لغو می‌شود.")
            },
            confirmButton = {
                Button(
                    onClick = {
                        showOptOutConfirm = false
                        onOptOut()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = CasperCoral),
                    modifier = Modifier.testTag("confirm_opt_out_button"),
                ) {
                    Text("بله، پاک شود", color = CasperPearl)
                }
            },
            dismissButton = {
                TextButton(onClick = { showOptOutConfirm = false }) {
                    Text("انصراف", color = CasperIceBlue)
                }
            },
        )
    }
}

@Composable
private fun WaitlistContent(
    state: WaitlistState,
    isMutating: Boolean,
    botUsername: String,
    onMedalClick: (MedalInfo) -> Unit,
    onRevealInvite: () -> Unit,
    onVerifyChannel: () -> Unit,
    onCopyInvite: (String) -> Unit,
    onShareInvite: (WaitlistState) -> Unit,
    onOpenTelegramUrl: (String) -> Unit,
    onOpenWebsite: (String) -> Unit,
    onRequestOptOut: () -> Unit,
) {
    if (state.channelRequired) {
        Text(
            text = "عضویت در کانال رسمی کاسپیر",
            style = MaterialTheme.typography.headlineMedium,
            color = CasperPearl,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "✦ برای حفظ اصالت حلقهٔ اولیه و نمایش کارت عضویت، نشان‌های فلزی و کلید دعوت، عضویت شما در ${state.channelHandle} بررسی می‌شود.",
            style = MaterialTheme.typography.bodyMedium,
            color = CasperTextSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(16.dp))
        GlassPanel {
            Text(
                text = "VERIFICATION GATE",
                style = MaterialTheme.typography.labelMedium.copy(
                    fontFamily = JetBrainsMonoFontFamily,
                    letterSpacing = 1.6.sp,
                ),
                color = CasperIceBlue,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = "ابتدا در کانال ${state.channelHandle} عضو شوید و سپس دکمهٔ بررسی را لمس کنید.",
                style = MaterialTheme.typography.bodyMedium,
                color = CasperTextSecondary,
            )
            Spacer(modifier = Modifier.height(14.dp))
            Button(
                onClick = { onOpenTelegramUrl(state.channelUrl) },
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = CasperSapphire),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("channel_gate_join_button"),
            ) {
                Text("✦ عضویت در کانال (${state.channelHandle})")
            }
            Spacer(modifier = Modifier.height(10.dp))
            OutlinedButton(
                onClick = onVerifyChannel,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, CasperIceBlue.copy(alpha = 0.45f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("channel_gate_verify_button"),
            ) {
                Text("✓ عضو شدم · بررسی و ادامه", color = CasperPearl)
            }
        }
        return
    }

    if (state.status != WaitlistStatus.VERIFIED) {
        Text(
            text = "تکمیل نام‌نویسی — ${state.name}",
            style = MaterialTheme.typography.headlineMedium,
            color = CasperPearl,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "وضعیت فعلی: ${state.status.labelFa}. برای نهایی‌سازی عضویت، ربات تلگرام را باز کنید.",
            style = MaterialTheme.typography.bodyMedium,
            color = CasperTextSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(14.dp))
        GlassPanel {
            Button(
                onClick = { onOpenTelegramUrl("https://t.me/$botUsername") },
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = CasperSapphire),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("open_bot_complete_waitlist_button"),
            ) {
                Text("باز کردن ربات تلگرام (@$botUsername)")
            }
        }
        return
    }

    val subtitle = when {
        state.referrals == 0 -> "جایگاه شما در صف انتظار ثبت شده است؛ می‌توانید با پیوند اختصاصی خود دیگران را دعوت کنید."
        state.referrals == 1 -> "نخستین همراه با پیوند دعوت شما به جمع پیوست."
        state.referrals < 5 -> "${state.referrals.toPersianDigits()} عضو جدید از طریق دعوت شما ثبت شده‌اند."
        state.referrals < 10 -> "${state.referrals.toPersianDigits()} همراه تأییدشده با معرفی شما عضو فهرست شده‌اند."
        else -> "${state.referrals.toPersianDigits()} عضو تأییدشده در حلقهٔ شما ثبت شده‌اند؛ بالاترین سطح نشان‌ها فعال شد."
    }

    val tehranHour = remember {
        java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("Asia/Tehran"))
            .get(java.util.Calendar.HOUR_OF_DAY)
    }
    val tehranGreeting = when (tehranHour) {
        in 5..11 -> "صبح بخیر"
        in 12..16 -> "سلام"
        in 17..20 -> "عصر بخیر"
        else -> "شب بخیر"
    }

    Text(
        text = "$tehranGreeting ${state.name}، عضو تأییدشدهٔ کاسپیر",
        style = MaterialTheme.typography.headlineMedium,
        color = CasperPearl,
        textAlign = TextAlign.Center,
    )
    Spacer(modifier = Modifier.height(6.dp))
    Text(
        text = subtitle,
        style = MaterialTheme.typography.bodyMedium,
        color = CasperTextSecondary,
        textAlign = TextAlign.Center,
    )
    Spacer(modifier = Modifier.height(16.dp))

    var animateTarget by remember(state.telegramUserId) { mutableStateOf(false) }
    LaunchedEffect(state.position, state.referrals) {
        animateTarget = true
    }
    val posAnim by animateIntAsState(
        targetValue = if (animateTarget) state.position else 0,
        animationSpec = tween(durationMillis = 820, easing = FastOutSlowInEasing),
        label = "waitlist_pos",
    )
    val refAnim by animateIntAsState(
        targetValue = if (animateTarget) state.referrals else 0,
        animationSpec = tween(durationMillis = 820, easing = FastOutSlowInEasing),
        label = "waitlist_refs",
    )

    GlassPanel {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "گذرنامهٔ صف انتظار",
                style = MaterialTheme.typography.labelLarge,
                color = CasperMuted,
            )
            Text(
                text = "RANK PASSPORT",
                style = MaterialTheme.typography.labelSmall.copy(
                    fontFamily = JetBrainsMonoFontFamily,
                    letterSpacing = 1.4.sp,
                ),
                color = CasperIceBlue.copy(alpha = 0.72f),
            )
        }
        Spacer(modifier = Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.weight(1f),
            ) {
                Text(
                    text = "جایگاه در صف",
                    style = MaterialTheme.typography.labelLarge,
                    color = CasperMuted,
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "#${posAnim.toPersianDigits()}",
                    style = MaterialTheme.typography.headlineLarge.copy(
                        fontFeatureSettings = "tnum",
                    ),
                    color = CasperPearl,
                )
                Text(
                    text = "از ${state.totalVerified.toPersianDigits()} عضو تأییدشده",
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontFeatureSettings = "tnum",
                    ),
                    color = CasperTextSecondary,
                )
            }

            Box(
                modifier = Modifier
                    .width(1.dp)
                    .height(64.dp)
                    .background(CasperBorder),
            )

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.weight(1f),
            ) {
                Text(
                    text = "دعوت‌های موفق",
                    style = MaterialTheme.typography.labelLarge,
                    color = CasperMuted,
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = refAnim.toPersianDigits(),
                    style = MaterialTheme.typography.headlineLarge.copy(
                        fontFeatureSettings = "tnum",
                    ),
                    color = CasperIceBlue,
                )
                Text(
                    text = if (state.nextMilestone != null) {
                        val rem = (state.nextMilestone - state.referrals).coerceAtLeast(0)
                        "${rem.toPersianDigits()} دعوت تا نشان بعدی (${state.nextMilestone.toPersianDigits()})"
                    } else {
                        "تمام سطوح دعوت تکمیل شد"
                    },
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontFeatureSettings = "tnum",
                    ),
                    color = CasperTextSecondary,
                )
            }
        }

        state.nextMilestone?.let { nextTarget ->
            Spacer(modifier = Modifier.height(14.dp))
            val progress = (state.referrals.toFloat() / nextTarget.toFloat()).coerceIn(0.04f, 1f)
            LinearProgressIndicator(
                progress = { progress },
                color = CasperSapphire,
                trackColor = CasperDeepNight,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(7.dp)
                    .clip(CircleShape),
            )
        }
    }

    Spacer(modifier = Modifier.height(12.dp))

    GlassPanel {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "نشان‌ها و مدال‌ها",
                style = MaterialTheme.typography.titleMedium,
                color = CasperPearl,
            )
            val unlockedCount = state.medals.count { it.unlocked }
            Surface(
                shape = CircleShape,
                color = CasperSapphire.copy(alpha = 0.20f),
                border = BorderStroke(1.dp, CasperIceBlue.copy(alpha = 0.45f)),
            ) {
                Text(
                    text = "${unlockedCount.toPersianDigits()} از ${state.medals.size.toPersianDigits()}",
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontFeatureSettings = "tnum",
                    ),
                    color = CasperIceBlue,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        }
        Spacer(modifier = Modifier.height(10.dp))
        val rows = state.medals.chunked(3)
        rows.forEachIndexed { rowIdx, rowMedals ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rowMedals.forEachIndexed { colIdx, medal ->
                    MedalTile(
                        medal = medal,
                        index = rowIdx * 3 + colIdx,
                        onClick = { onMedalClick(medal) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            if (rowIdx < rows.lastIndex) {
                Spacer(modifier = Modifier.height(8.dp))
            }
        }
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "برای بررسی جزئیات و چرخش سه‌بعدی روی هر مدال بزنید",
            style = MaterialTheme.typography.labelMedium,
            color = CasperMuted,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
    }

    Spacer(modifier = Modifier.height(12.dp))

    GlassPanel {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    imageVector = Icons.Rounded.Key,
                    contentDescription = "کلید دعوت اختصاصی",
                    tint = CasperGold,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Column {
                    Text(
                        text = "کلید دعوت اختصاصی",
                        style = MaterialTheme.typography.titleMedium,
                        color = CasperPearl,
                    )
                    Text(
                        text = "CIPHER KEY",
                        style = MaterialTheme.typography.labelSmall.copy(
                            fontFamily = JetBrainsMonoFontFamily,
                            letterSpacing = 1.4.sp,
                        ),
                        color = CasperMuted,
                    )
                }
            }
            if (state.inviteRevealed) {
                Surface(
                    shape = CircleShape,
                    color = CasperEmerald.copy(alpha = 0.16f),
                ) {
                    Text(
                        text = "فعال شد",
                        style = MaterialTheme.typography.labelMedium,
                        color = CasperEmerald,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                    )
                }
            }
        }
        Spacer(modifier = Modifier.height(8.dp))

        if (!state.inviteRevealed) {
            Text(
                text = "کد دعوت اختصاصی شما آمادهٔ نمایش است؛ با گشودن آن، نشان «کاشف» نیز فعال می‌شود.",
                style = MaterialTheme.typography.bodyMedium,
                color = CasperTextSecondary,
            )
            Spacer(modifier = Modifier.height(12.dp))
            Button(
                onClick = onRevealInvite,
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = CasperSapphire,
                    contentColor = CasperPearl,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("reveal_invite_button"),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Visibility,
                    contentDescription = "گشودن کد دعوت",
                    modifier = Modifier.size(18.dp),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text("گشودن کد دعوت")
            }
        } else {
            AnimatedVisibility(
                visible = true,
                enter = fadeIn() + expandVertically(),
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = CasperObsidian.copy(alpha = 0.78f),
                        border = BorderStroke(1.dp, CasperSapphire.copy(alpha = 0.48f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = state.inviteCode,
                            style = MaterialTheme.typography.headlineMedium.copy(
                                fontFamily = JetBrainsMonoFontFamily,
                                letterSpacing = 3.2.sp,
                                fontWeight = FontWeight.Bold,
                            ),
                            color = CasperIceBlue,
                            textAlign = TextAlign.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 12.dp),
                        )
                    }
                    if (!state.inviteLink.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = state.inviteLink,
                            style = MaterialTheme.typography.labelMedium.copy(
                                fontFamily = JetBrainsMonoFontFamily,
                            ),
                            color = CasperIceBlue,
                            textAlign = TextAlign.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { onOpenTelegramUrl(state.inviteLink) }
                                .padding(vertical = 8.dp)
                                .testTag("open_telegram_invite_link"),
                        )
                    }
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedButton(
                            onClick = {
                                val copyVal = "${state.inviteCode}\n${state.inviteLink.orEmpty()}".trim()
                                onCopyInvite(copyVal)
                            },
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, CasperBorder),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("copy_invite_button"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.ContentCopy,
                                contentDescription = "کپی کد",
                                tint = CasperPearl,
                                modifier = Modifier.size(17.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("کپی کد", color = CasperPearl)
                        }
                        Button(
                            onClick = { onShareInvite(state) },
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = CasperSapphire),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("share_invite_button"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Share,
                                contentDescription = "دعوت از همراهان",
                                modifier = Modifier.size(17.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("دعوت از همراهان")
                        }
                    }
                }
            }
        }
    }

    Spacer(modifier = Modifier.height(10.dp))
    OutlinedButton(
        onClick = { onOpenTelegramUrl(state.channelUrl) },
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, CasperBorder),
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .testTag("open_official_channel_button"),
    ) {
        Text("✦ کانال رسمی کاسپیر (${state.channelHandle})", color = CasperIceBlue)
    }

    if (!state.siteUrl.isNullOrBlank()) {
        Spacer(modifier = Modifier.height(10.dp))
        OutlinedButton(
            onClick = { onOpenWebsite(state.siteUrl) },
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, CasperBorder),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .testTag("open_casper_site_button"),
        ) {
            Icon(
                imageVector = Icons.Rounded.OpenInBrowser,
                contentDescription = "وب‌سایت کاسپیر",
                tint = CasperPearl,
                modifier = Modifier.size(18.dp),
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text("وب‌سایت کاسپیر", color = CasperPearl)
        }
    }

    Spacer(modifier = Modifier.height(8.dp))
    TextButton(
        onClick = onRequestOptOut,
        enabled = !isMutating,
        modifier = Modifier
            .height(48.dp)
            .testTag("opt_out_button"),
    ) {
        Icon(
            imageVector = Icons.Rounded.DeleteOutline,
            contentDescription = "انصراف و حذف اطلاعات",
            tint = CasperCoral,
            modifier = Modifier.size(17.dp),
        )
        Spacer(modifier = Modifier.width(6.dp))
        Text("انصراف از فهرست انتظار", color = CasperCoral)
    }
}

@Composable
private fun GlassPanel(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(22.dp),
        color = Color(0xDC0E131E),
        border = BorderStroke(
            width = 1.dp,
            brush = Brush.verticalGradient(
                colors = listOf(Color(0x30FFFFFF), Color(0x168DB2FF), Color(0x0DFFFFFF)),
            ),
        ),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
        ) {
            content()
        }
    }
}
