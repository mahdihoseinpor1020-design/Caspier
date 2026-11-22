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
                        containerColor = Color(0x0CFFFFFF),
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

                IconButton(
                    onClick = onRefresh,
                    modifier = Modifier
                        .size(48.dp)
                        .testTag("refresh_waitlist_button"),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = "به‌روزرسانی لیست انتظار",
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
                size = 215.dp,
            )

            when (waitlistState) {
                is WaitlistUiState.Loading -> {
                    Text(
                        text = "در حال دریافت وضعیت لیست انتظار...",
                        style = MaterialTheme.typography.headlineMedium,
                        color = CasperPearl,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    CircularProgressIndicator(color = CasperIceBlue)
                }

                is WaitlistUiState.Error -> {
                    Text(
                        text = "یه لحظه ارتباط قطع شد",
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
                        onCopyInvite = { text ->
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("Casper Invite", text))
                            onShowMessage("کد و لینک دعوت کپی شد ✓")
                        },
                        onShareInvite = { state ->
                            val link = state.inviteLink.orEmpty()
                            val shareMsg = "${context.getString(R.string.share_waitlist_text)}\n$link"
                            val intent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, shareMsg)
                            }
                            context.startActivity(Intent.createChooser(intent, "دعوت از دوستان"))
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
                    letterSpacing = 2.sp,
                ),
                color = CasperMuted.copy(alpha = 0.70f),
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
            title = { Text("انصراف و پاک‌سازی اطلاعات؟") },
            text = {
                Text("نام، شماره موبایل و نام کاربری شما از لیست انتظار پاک می‌شود و وضعیت به انصراف تغییر می‌کند.")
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
    onCopyInvite: (String) -> Unit,
    onShareInvite: (WaitlistState) -> Unit,
    onOpenTelegramUrl: (String) -> Unit,
    onOpenWebsite: (String) -> Unit,
    onRequestOptOut: () -> Unit,
) {
    if (state.status != WaitlistStatus.VERIFIED) {
        Text(
            text = "فقط یه قدم تا لیست انتظار مونده ${state.name} ✨",
            style = MaterialTheme.typography.headlineMedium,
            color = CasperPearl,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "وضعیت فعلی: ${state.status.labelFa}. برای تکمیل عضویت، ربات تلگرام را باز کن.",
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
        state.referrals == 0 -> "توی صف انتظار جا گرفتی؛ بقیه رو هم می‌تونی با لینک خودت بیاری"
        state.referrals == 1 -> "یه نفر رو آوردی؛ کارت عالی بود 🌱"
        state.referrals < 5 -> "${state.referrals.toPersianDigits()} نفر با دعوت تو اینجان ✨"
        state.referrals < 10 -> "${state.referrals.toPersianDigits()} نفر با تو اومدن؛ فوق‌العاده‌ست 🔥"
        else -> "${state.referrals.toPersianDigits()} نفر! تو از ستاره‌های کاسپیری 🌟"
    }

    Text(
        text = "${state.name}، توی لیست انتظاری 💙",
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
        animationSpec = tween(durationMillis = 850, easing = FastOutSlowInEasing),
        label = "waitlist_pos",
    )
    val refAnim by animateIntAsState(
        targetValue = if (animateTarget) state.referrals else 0,
        animationSpec = tween(durationMillis = 850, easing = FastOutSlowInEasing),
        label = "waitlist_refs",
    )

    GlassPanel {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.weight(1f),
            ) {
                Text(
                    text = "جایگاه تو",
                    style = MaterialTheme.typography.labelLarge,
                    color = CasperMuted,
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "#${posAnim.toPersianDigits()}",
                    style = MaterialTheme.typography.headlineLarge,
                    color = CasperPearl,
                )
                Text(
                    text = "از ${state.totalVerified.toPersianDigits()} عضو تأییدشده",
                    style = MaterialTheme.typography.labelMedium,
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
                    text = "آدم‌هایی که آوردی",
                    style = MaterialTheme.typography.labelLarge,
                    color = CasperMuted,
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = refAnim.toPersianDigits(),
                    style = MaterialTheme.typography.headlineLarge,
                    color = CasperIceBlue,
                )
                Text(
                    text = if (state.nextMilestone != null) {
                        val rem = (state.nextMilestone - state.referrals).coerceAtLeast(0)
                        "${rem.toPersianDigits()} تا مدال بعدی (${state.nextMilestone.toPersianDigits()})"
                    } else {
                        "همه‌ی پله‌ها باز شد ✨"
                    },
                    style = MaterialTheme.typography.labelMedium,
                    color = CasperTextSecondary,
                )
            }
        }

        state.nextMilestone?.let { nextTarget ->
            Spacer(modifier = Modifier.height(12.dp))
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
                text = "مدال‌های من",
                style = MaterialTheme.typography.titleMedium,
                color = CasperPearl,
            )
            val unlockedCount = state.medals.count { it.unlocked }
            Surface(
                shape = CircleShape,
                color = CasperSapphire.copy(alpha = 0.22f),
                border = BorderStroke(1.dp, CasperIceBlue.copy(alpha = 0.5f)),
            ) {
                Text(
                    text = "${unlockedCount.toPersianDigits()} از ${state.medals.size.toPersianDigits()}",
                    style = MaterialTheme.typography.labelMedium,
                    color = CasperIceBlue,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        }
        Spacer(modifier = Modifier.height(8.dp))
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
                Spacer(modifier = Modifier.height(6.dp))
            }
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = "روی هر مدال بزن تا به‌صورت سه‌بعدی بچرخونیش 👆",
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
                    contentDescription = "کد دعوت اختصاصی",
                    tint = CasperGold,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = "یه راز کوچیک",
                    style = MaterialTheme.typography.titleMedium,
                    color = CasperPearl,
                )
            }
            if (state.inviteRevealed) {
                Surface(
                    shape = CircleShape,
                    color = CasperEmerald.copy(alpha = 0.16f),
                ) {
                    Text(
                        text = "کشف شد ✓",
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
                text = "کد دعوتت زیر یه قفل کوچیکه؛ بزن تا پیداش کنی و مدال «کاشف» بگیری.",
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
                    contentDescription = "کشف کد دعوت",
                    modifier = Modifier.size(18.dp),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text("کشف کد دعوت 🔑")
            }
        } else {
            AnimatedVisibility(
                visible = true,
                enter = fadeIn() + expandVertically(),
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = CasperObsidian.copy(alpha = 0.72f),
                        border = BorderStroke(1.dp, CasperSapphire.copy(alpha = 0.50f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = state.inviteCode,
                            style = MaterialTheme.typography.headlineMedium.copy(
                                fontFamily = SpaceGroteskFontFamily,
                                letterSpacing = 3.sp,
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
                            style = MaterialTheme.typography.labelMedium,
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
                                contentDescription = "دعوت از دوستان",
                                modifier = Modifier.size(17.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("دعوت از دوستان")
                        }
                    }
                }
            }
        }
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
                contentDescription = "سایت کاسپیر",
                tint = CasperPearl,
                modifier = Modifier.size(18.dp),
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text("سایت کاسپیر", color = CasperPearl)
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
        Text("انصراف از لیست انتظار", color = CasperCoral)
    }
}

@Composable
private fun GlassPanel(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(22.dp),
        color = Color(0x0CFFFFFF),
        border = BorderStroke(
            width = 1.dp,
            brush = Brush.linearGradient(
                colors = listOf(Color(0x1FFFFFFF), Color(0x148DB2FF)),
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
