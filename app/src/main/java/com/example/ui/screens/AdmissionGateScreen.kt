package com.example.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Campaign
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Draw
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.RestartAlt
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.MedalInfo
import com.example.data.ScreeningStage
import com.example.data.WaitlistState
import com.example.data.WaitlistStatus
import com.example.data.toPersianDigits
import com.example.ui.PolicyFormState
import com.example.ui.ScreeningFormState
import com.example.ui.WaitlistUiState
import com.example.ui.WorkspaceUiState
import com.example.ui.components.AnimatedAppleCheckmark
import com.example.ui.components.DirectRelayCard
import com.example.ui.components.EditorialDivider
import com.example.ui.components.EditorialMetric
import com.example.ui.components.EditorialStatusPill
import com.example.ui.components.GalleryQuotationCallout
import com.example.ui.components.HairlineMetricStrip
import com.example.ui.components.InteractiveCasperLogo
import com.example.ui.components.LiquidGlassSurface
import com.example.ui.components.MedalInspectorSheet
import com.example.ui.components.MedalTile
import com.example.ui.components.MonoMetaLabel
import com.example.ui.components.tactilePress
import com.example.ui.theme.CasperTheme
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.util.TelegramConnector

private val AdmissionEase = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

@Composable
fun AdmissionGateScreen(
    waitlistState: WaitlistUiState,
    policyForm: PolicyFormState,
    screeningForm: ScreeningFormState,
    workspaceState: WorkspaceUiState,
    isMutating: Boolean,
    botUsername: String,
    onLogoTapBurst: () -> Unit,
    onRefresh: () -> Unit,
    onPolicyAgreedChange: (Boolean) -> Unit,
    onPolicySignatureChange: (String) -> Unit,
    onSubmitPolicy: () -> Unit,
    onGoalChange: (String) -> Unit,
    onMotivationChange: (String) -> Unit,
    onEvidenceChange: (String) -> Unit,
    onCommitmentChange: (String) -> Unit,
    onNextScreeningStep: () -> Unit,
    onPrevScreeningStep: () -> Unit,
    onGoToScreeningStep: (Int) -> Unit,
    onRevealInvite: () -> Unit,
    onRelayInputChange: (String) -> Unit,
    onSendRelay: () -> Unit,
    onRefreshRelay: () -> Unit,
    onRunAdminSelfTest: () -> Unit,
    onOptOut: () -> Unit,
    onSignOut: () -> Unit,
    onShowMessage: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = CasperTheme.colors
    val context = LocalContext.current
    var selectedMedal by remember { mutableStateOf<MedalInfo?>(null) }
    var showOptOutConfirm by remember { mutableStateOf(false) }

    val activeMember = (waitlistState as? WaitlistUiState.Success)?.waitlist
    BackHandler(
        enabled = activeMember != null &&
            activeMember.policyAccepted &&
            activeMember.screeningOpen &&
            activeMember.screeningStage.needsQuestionnaire &&
            screeningForm.stepIndex > 0,
    ) {
        onPrevScreeningStep()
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
                .widthIn(max = 560.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 22.dp, vertical = 14.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Surface(
                    shape = CircleShape,
                    color = colors.surface,
                    border = BorderStroke(0.8.dp, colors.hairline),
                    modifier = Modifier
                        .height(48.dp)
                        .clip(CircleShape)
                        .tactilePress()
                        .clickable(onClick = onSignOut)
                        .testTag("sign_out_button"),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 14.dp),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.Logout,
                            contentDescription = "خروج از حساب",
                            tint = colors.accentHighlight,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("خروج", style = MaterialTheme.typography.labelLarge, color = colors.textSecondary)
                    }
                }

                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = stringResource(R.string.brand_casper),
                        style = MaterialTheme.typography.titleMedium.copy(
                            fontWeight = FontWeight.Bold,
                        ),
                        color = colors.ink,
                    )
                    MonoMetaLabel(
                        text = "گزینش روزانه ۰ تا ۳ پرونده",
                        color = colors.accentHighlight,
                    )
                }

                IconButton(
                    onClick = onRefresh,
                    modifier = Modifier
                        .size(48.dp)
                        .tactilePress()
                        .testTag("refresh_admission_button"),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = "به‌روزرسانی پرونده",
                        tint = colors.muted,
                    )
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            InteractiveCasperLogo(
                onTapBurst = onLogoTapBurst,
                size = 142.dp,
            )

            Spacer(modifier = Modifier.height(4.dp))

            when (waitlistState) {
                is WaitlistUiState.Loading -> {
                    Spacer(modifier = Modifier.height(24.dp))
                    Text(
                        text = "در حال بازیابی پرونده...",
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.ink,
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    CircularProgressIndicator(color = colors.accent)
                }

                is WaitlistUiState.Error -> {
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = "ارتباط با سرور برقرار نشد",
                        style = MaterialTheme.typography.headlineSmall,
                        color = colors.ink,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = waitlistState.message,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(20.dp))
                    Button(
                        onClick = onRefresh,
                        shape = CircleShape,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(50.dp)
                            .tactilePress()
                            .testTag("retry_admission_button"),
                    ) {
                        Text("تلاش دوباره")
                    }
                }

                is WaitlistUiState.Success -> {
                    AdmissionBody(
                        state = waitlistState.waitlist,
                        policyForm = policyForm,
                        form = screeningForm,
                        workspaceState = workspaceState,
                        isMutating = isMutating,
                        botUsername = botUsername,
                        onPolicyAgreedChange = onPolicyAgreedChange,
                        onPolicySignatureChange = onPolicySignatureChange,
                        onSubmitPolicy = onSubmitPolicy,
                        onGoalChange = onGoalChange,
                        onMotivationChange = onMotivationChange,
                        onEvidenceChange = onEvidenceChange,
                        onCommitmentChange = onCommitmentChange,
                        onNextStep = onNextScreeningStep,
                        onPrevStep = onPrevScreeningStep,
                        onGoToStep = onGoToScreeningStep,
                        onMedalClick = { selectedMedal = it },
                        onRevealInvite = onRevealInvite,
                        onVerifyChannel = onRefresh,
                        onRelayInputChange = onRelayInputChange,
                        onSendRelay = onSendRelay,
                        onRefreshRelay = onRefreshRelay,
                        onRunAdminSelfTest = onRunAdminSelfTest,
                        onCopyInvite = { text ->
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("Caspier Invite", text))
                            onShowMessage("کد و پیوند دعوت در حافظه کپی شد.")
                        },
                        onShareInvite = { st ->
                            val link = st.inviteLink.orEmpty()
                            val shareMsg = "${context.getString(R.string.share_admission_text)}\n$link"
                            val intent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, shareMsg)
                            }
                            context.startActivity(Intent.createChooser(intent, "دعوت به کاسپیر"))
                        },
                        onOpenUrl = { url ->
                            TelegramConnector.openTelegramUrl(context, url, onShowMessage)
                        },
                        onOpenWeb = { url ->
                            runCatching {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                            }
                        },
                        onRequestOptOut = { showOptOutConfirm = true },
                    )
                }
            }

            Spacer(modifier = Modifier.height(30.dp))
            MonoMetaLabel(
                text = stringResource(R.string.tagline),
                color = colors.muted.copy(alpha = 0.6f),
            )
            Spacer(modifier = Modifier.height(18.dp))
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
            containerColor = colors.surface,
            titleContentColor = colors.ink,
            textContentColor = colors.textSecondary,
            title = { Text("پاک‌سازی کامل پرونده؟") },
            text = {
                Text("نام، شمارهٔ همراه، امضای منشور، پاسخ‌های گزینش و شناسهٔ تلگرام شما از سامانه حذف خواهد شد.")
            },
            confirmButton = {
                Button(
                    onClick = {
                        showOptOutConfirm = false
                        onOptOut()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.bad, contentColor = colors.onAccent),
                    modifier = Modifier.testTag("confirm_opt_out_button"),
                ) {
                    Text("بله، حذف شود")
                }
            },
            dismissButton = {
                TextButton(onClick = { showOptOutConfirm = false }) {
                    Text("انصراف", color = colors.accentHighlight)
                }
            },
        )
    }
}

@Composable
private fun AdmissionBody(
    state: WaitlistState,
    policyForm: PolicyFormState,
    form: ScreeningFormState,
    workspaceState: WorkspaceUiState,
    isMutating: Boolean,
    botUsername: String,
    onPolicyAgreedChange: (Boolean) -> Unit,
    onPolicySignatureChange: (String) -> Unit,
    onSubmitPolicy: () -> Unit,
    onGoalChange: (String) -> Unit,
    onMotivationChange: (String) -> Unit,
    onEvidenceChange: (String) -> Unit,
    onCommitmentChange: (String) -> Unit,
    onNextStep: () -> Unit,
    onPrevStep: () -> Unit,
    onGoToStep: (Int) -> Unit,
    onMedalClick: (MedalInfo) -> Unit,
    onRevealInvite: () -> Unit,
    onVerifyChannel: () -> Unit,
    onRelayInputChange: (String) -> Unit,
    onSendRelay: () -> Unit,
    onRefreshRelay: () -> Unit,
    onRunAdminSelfTest: () -> Unit,
    onCopyInvite: (String) -> Unit,
    onShareInvite: (WaitlistState) -> Unit,
    onOpenUrl: (String) -> Unit,
    onOpenWeb: (String) -> Unit,
    onRequestOptOut: () -> Unit,
) {
    val colors = CasperTheme.colors

    if (state.channelRequired) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            MonoMetaLabel(text = "تأیید عضویت کانال", color = colors.accentHighlight)
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = "تأیید عضویت در کانال رسمی",
                style = MaterialTheme.typography.headlineMedium,
                color = colors.ink,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = "برای حفظ یکپارچگی جمع، عضویت شما در ${state.channelHandle} پیش از ادامه بررسی می‌شود.",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(22.dp))
            LiquidGlassSurface(tintWarm = true) {
                Button(
                    onClick = { onOpenUrl(state.channelUrl) },
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(50.dp)
                        .tactilePress()
                        .testTag("channel_gate_join_button"),
                ) {
                    Icon(Icons.Rounded.Campaign, contentDescription = "کانال", modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("عضویت در کانال (${state.channelHandle})")
                }
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedButton(
                    onClick = onVerifyChannel,
                    shape = CircleShape,
                    border = BorderStroke(0.8.dp, colors.hairline),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .tactilePress()
                        .testTag("channel_gate_verify_button"),
                ) {
                    Icon(Icons.Rounded.CheckCircle, contentDescription = "بررسی", tint = colors.ok, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("عضو شدم · بررسی و ادامه", color = colors.ink)
                }
            }
        }
        return
    }

    if (state.status != WaitlistStatus.VERIFIED) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = "احراز هویت اولیه — ${state.name}",
                style = MaterialTheme.typography.headlineSmall,
                color = colors.ink,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = "وضعیت فعلی: ${state.status.labelFa}. ابتدا در ربات تلگرام تأیید شماره را کامل کنید.",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(18.dp))
            Button(
                onClick = { onOpenUrl("https://t.me/$botUsername") },
                shape = CircleShape,
                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
                    .tactilePress()
                    .testTag("open_bot_complete_admission_button"),
            ) {
                Text("گشودن ربات تلگرام (@$botUsername)")
            }
        }
        return
    }

    if (!state.policyAccepted) {
        PolicyCharterGateCard(
            state = state,
            policyForm = policyForm,
            onAgreedChange = onPolicyAgreedChange,
            onSignatureChange = onPolicySignatureChange,
            onSubmit = onSubmitPolicy,
        )
        Spacer(modifier = Modifier.height(14.dp))
        TextButton(
            onClick = onRequestOptOut,
            enabled = !isMutating,
            modifier = Modifier
                .height(48.dp)
                .testTag("policy_opt_out_button"),
        ) {
            Icon(Icons.Rounded.DeleteOutline, contentDescription = "حذف پرونده", tint = colors.bad, modifier = Modifier.size(17.dp))
            Spacer(modifier = Modifier.width(6.dp))
            Text("انصراف و حذف پرونده", color = colors.bad)
        }
        return
    }

    when {
        !state.screeningOpen && state.screeningStage == ScreeningStage.NOT_STARTED -> {
            VerifyOnlyConfirmedCard(state = state)
        }

        state.screeningStage.needsQuestionnaire -> {
            EditorialScreeningFlow(
                state = state,
                form = form,
                onGoalChange = onGoalChange,
                onMotivationChange = onMotivationChange,
                onEvidenceChange = onEvidenceChange,
                onCommitmentChange = onCommitmentChange,
                onNext = onNextStep,
                onPrev = onPrevStep,
                onGoToStep = onGoToStep,
            )
        }

        else -> {
            OpenEditorialDossier(state = state)
        }
    }

    Spacer(modifier = Modifier.height(28.dp))
    EditorialDivider()
    Spacer(modifier = Modifier.height(24.dp))

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column {
            MonoMetaLabel(text = "مدال‌های فلزی")
            Spacer(modifier = Modifier.height(2.dp))
            Text("کلکسیون نشان‌ها", style = MaterialTheme.typography.titleLarge, color = colors.ink)
        }
        val unlockedCount = state.medals.count { it.unlocked }
        EditorialStatusPill(
            label = "${unlockedCount.toPersianDigits()} از ${state.medals.size.toPersianDigits()}",
        )
    }
    Spacer(modifier = Modifier.height(14.dp))
    state.medals.chunked(3).forEachIndexed { rIdx, rowMedals ->
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            rowMedals.forEachIndexed { cIdx, medal ->
                MedalTile(
                    medal = medal,
                    index = rIdx * 3 + cIdx,
                    onClick = { onMedalClick(medal) },
                    modifier = Modifier
                        .weight(1f)
                        .tactilePress(0.95f),
                )
            }
        }
        if (rIdx < 1) Spacer(modifier = Modifier.height(10.dp))
    }

    Spacer(modifier = Modifier.height(28.dp))
    EditorialDivider()
    Spacer(modifier = Modifier.height(24.dp))

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column {
            MonoMetaLabel(text = "دعوت شخصی")
            Spacer(modifier = Modifier.height(2.dp))
            Text("کلید دعوت اختصاصی", style = MaterialTheme.typography.titleLarge, color = colors.ink)
        }
        if (state.inviteRevealed) {
            EditorialStatusPill(
                label = "گشوده‌شده",
                color = colors.ok,
                backgroundColor = colors.ok.copy(alpha = 0.14f),
                borderColor = colors.ok.copy(alpha = 0.35f),
            )
        }
    }
    Spacer(modifier = Modifier.height(10.dp))

    if (!state.inviteRevealed) {
        Text(
            text = "با گشودن کلید دعوت، نشان «کاشف» نیز برای پروندهٔ شما ضرب می‌شود.",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
        )
        Spacer(modifier = Modifier.height(14.dp))
        Button(
            onClick = onRevealInvite,
            shape = CircleShape,
            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
            modifier = Modifier
                .fillMaxWidth()
                .height(50.dp)
                .tactilePress()
                .testTag("reveal_invite_button"),
        ) {
            Icon(Icons.Rounded.Visibility, contentDescription = "گشودن کلید", modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(8.dp))
            Text("گشودن کلید دعوت")
        }
    } else {
        AnimatedVisibility(visible = true, enter = fadeIn() + expandVertically()) {
            LiquidGlassSurface(tintWarm = true, contentPadding = 18.dp) {
                Text(
                    text = state.inviteCode,
                    style = MaterialTheme.typography.headlineMedium.copy(
                        fontFamily = JetBrainsMonoFontFamily,
                        letterSpacing = 3.5.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    color = colors.accentHighlight,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (!state.inviteLink.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = state.inviteLink,
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = colors.textSecondary,
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onOpenUrl(state.inviteLink) }
                            .padding(vertical = 6.dp)
                            .testTag("open_telegram_invite_link"),
                    )
                }
                Spacer(modifier = Modifier.height(12.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = { onCopyInvite("${state.inviteCode}\n${state.inviteLink.orEmpty()}".trim()) },
                        shape = CircleShape,
                        border = BorderStroke(0.8.dp, colors.hairline),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .tactilePress()
                            .testTag("copy_invite_button"),
                    ) {
                        Icon(Icons.Rounded.ContentCopy, contentDescription = "کپی", tint = colors.ink, modifier = Modifier.size(17.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("کپی", color = colors.ink)
                    }
                    Button(
                        onClick = { onShareInvite(state) },
                        shape = CircleShape,
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .tactilePress()
                            .testTag("share_invite_button"),
                    ) {
                        Icon(Icons.Rounded.Share, contentDescription = "اشتراک", modifier = Modifier.size(17.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("دعوت")
                    }
                }
            }
        }
    }

    Spacer(modifier = Modifier.height(24.dp))

    DirectRelayCard(
        messages = workspaceState.relayMessages,
        relayInput = workspaceState.relayInput,
        isLoading = workspaceState.isLoadingRelay,
        isSending = workspaceState.isSendingRelay,
        onRelayInputChange = onRelayInputChange,
        onSendRelay = onSendRelay,
        onRefreshRelay = onRefreshRelay,
    )

    Spacer(modifier = Modifier.height(18.dp))

    if (!state.appUrl.isNullOrBlank()) {
        OutlinedButton(
            onClick = { onOpenWeb(state.appUrl) },
            shape = CircleShape,
            border = BorderStroke(0.8.dp, colors.accent.copy(alpha = 0.45f)),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .tactilePress()
                .testTag("download_latest_apk_button"),
        ) {
            Icon(Icons.Rounded.Download, contentDescription = "دریافت نسخه", tint = colors.accentHighlight, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(8.dp))
            Text("دریافت آخرین نسخه رسمی اندروید", color = colors.accentHighlight)
        }
        Spacer(modifier = Modifier.height(10.dp))
    }

    OutlinedButton(
        onClick = { onOpenUrl(state.channelUrl) },
        shape = CircleShape,
        border = BorderStroke(0.8.dp, colors.hairline),
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .tactilePress()
            .testTag("open_official_channel_button"),
    ) {
        Icon(Icons.Rounded.OpenInBrowser, contentDescription = "کانال", tint = colors.textSecondary, modifier = Modifier.size(17.dp))
        Spacer(modifier = Modifier.width(8.dp))
        Text("کانال رسمی (${state.channelHandle})", color = colors.textSecondary)
    }

    if (state.isAdmin) {
        Spacer(modifier = Modifier.height(10.dp))
        OutlinedButton(
            onClick = onRunAdminSelfTest,
            enabled = !isMutating,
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
                .testTag("admin_selftest_button"),
        ) {
            Icon(Icons.Rounded.RestartAlt, contentDescription = "تست ادمین", modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(8.dp))
            Text("بازنشانی آزمایشی ادمین (تست از گام اول)")
        }
    }

    Spacer(modifier = Modifier.height(10.dp))
    TextButton(
        onClick = onRequestOptOut,
        enabled = !isMutating,
        modifier = Modifier
            .height(48.dp)
            .testTag("opt_out_button"),
    ) {
        Icon(Icons.Rounded.DeleteOutline, contentDescription = "حذف پرونده", tint = colors.bad, modifier = Modifier.size(17.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text("حذف پرونده از سامانه", color = colors.bad)
    }
}

@Composable
private fun PolicyCharterGateCard(
    state: WaitlistState,
    policyForm: PolicyFormState,
    onAgreedChange: (Boolean) -> Unit,
    onSignatureChange: (String) -> Unit,
    onSubmit: () -> Unit,
) {
    val colors = CasperTheme.colors
    val clauses = remember {
        listOf(
            "۱. اصالت و صداقت داده‌ها" to "تمامی اطلاعات، شواهد و پاسخ‌های ثبت‌شده باید واقعی، اختصاصی و متعلق به خود شما باشد؛ اطلاعات ساختگی موجب لغو پرونده است.",
            "۲. حفظ عضویت رسمی" to "عضویت فعال در کانال رسمی کاسپیر (@CaspierChannel) برای پایداری احراز هویت و دریافت پیام‌های برگزیدگان الزامی است.",
            "۳. گزینش مرحله‌ای با ظرفیت محدود" to "در نوبت نخست فقط احراز هویت انجام می‌شود؛ پرسش‌نامه پس از گشایش مدیریت و انتخاب رسمی برایتان فعال می‌گردد.",
            "۴. حریم خصوصی و اختیار مالکیت" to "شماره و داده‌های پرونده صرفاً برای احراز امن و بررسی اختصاصی استفاده می‌شود و هر لحظه با «حذف پرونده» پاک خواهد شد.",
        )
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        EditorialStatusPill(label = "منشور نسخهٔ ${state.policyRequiredVersion.toPersianDigits()}")
        Spacer(modifier = Modifier.height(10.dp))
        Text(
            text = "قوانین، مقررات و خط مشی کاسپیر",
            style = MaterialTheme.typography.headlineMedium,
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "${state.name} گرامی، پیش از فعال‌سازی پرونده و ورود به مراحل گزینش، منشور زیر را بخوانید و با امضای دیجیتال تأیید کنید.",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(16.dp))

        LiquidGlassSurface(tintWarm = true, shapeRadius = 24.dp, contentPadding = 18.dp) {
            clauses.forEachIndexed { idx, (title, body) ->
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                    color = colors.ink,
                )
                Spacer(modifier = Modifier.height(3.dp))
                Text(
                    text = body,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                )
                if (idx < clauses.lastIndex) {
                    Spacer(modifier = Modifier.height(10.dp))
                    EditorialDivider()
                    Spacer(modifier = Modifier.height(10.dp))
                }
            }

            Spacer(modifier = Modifier.height(14.dp))
            EditorialDivider()
            Spacer(modifier = Modifier.height(10.dp))

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { onAgreedChange(!policyForm.agreed) }
                    .padding(vertical = 4.dp)
                    .testTag("policy_agree_row"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(
                    checked = policyForm.agreed,
                    onCheckedChange = onAgreedChange,
                    colors = CheckboxDefaults.colors(
                        checkedColor = colors.accent,
                        uncheckedColor = colors.muted,
                        checkmarkColor = colors.onAccent,
                    ),
                    modifier = Modifier.testTag("policy_agree_checkbox"),
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = "بندهای چهارگانهٔ منشور، مقررات و خط مشی حریم خصوصی کاسپیر را خواندم و می‌پذیرم.",
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
            }

            Spacer(modifier = Modifier.height(10.dp))
            OutlinedTextField(
                value = policyForm.signature,
                onValueChange = onSignatureChange,
                label = { Text("امضای دیجیتال (نام و نام خانوادگی)") },
                placeholder = { Text("نام کامل خود را بنویسید...", color = colors.muted.copy(alpha = 0.65f)) },
                leadingIcon = {
                    Icon(Icons.Rounded.Draw, contentDescription = "امضای دیجیتال", tint = colors.accentHighlight)
                },
                singleLine = true,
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
                    .testTag("policy_signature_input"),
            )

            if (!policyForm.errorMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = policyForm.errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.bad,
                )
            }

            Spacer(modifier = Modifier.height(16.dp))
            Button(
                onClick = onSubmit,
                enabled = !policyForm.isSubmitting && policyForm.agreed && policyForm.signature.trim().length >= 2,
                shape = CircleShape,
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.accent,
                    contentColor = colors.onAccent,
                    disabledContainerColor = colors.accent.copy(alpha = 0.25f),
                    disabledContentColor = colors.muted,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
                    .tactilePress()
                    .testTag("policy_submit_button"),
            ) {
                if (policyForm.isSubmitting) {
                    CircularProgressIndicator(
                        color = colors.onAccent,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("در حال ثبت امضا...")
                } else {
                    Text("تایید و امضای دیجیتال منشور")
                }
            }
        }
    }
}

@Composable
private fun VerifyOnlyConfirmedCard(state: WaitlistState) {
    val colors = CasperTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("verify_only_confirmed_card"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        AnimatedAppleCheckmark(size = 78.dp, accent = colors.ok)
        Spacer(modifier = Modifier.height(14.dp))
        EditorialStatusPill(
            label = "احراز هویت سرور کامل شد",
            color = colors.ok,
            backgroundColor = colors.ok.copy(alpha = 0.14f),
            borderColor = colors.ok.copy(alpha = 0.35f),
        )
        Spacer(modifier = Modifier.height(10.dp))
        Text(
            text = "هویت شما در کاسپیر تأیید شده است",
            style = MaterialTheme.typography.headlineMedium,
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "پرسش‌های گزینش در این مرحله برای کاربران بسته نگه داشته شده است. به محض گشایش نوبت توسط مدیریت، پیام «شما انتخاب شدید!» برایتان در تلگرام ارسال شده و همین صفحه برای پاسخگویی باز می‌شود.",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(18.dp))

        LiquidGlassSurface(shapeRadius = 22.dp, contentPadding = 16.dp) {
            HairlineMetricStrip(
                metrics = listOf(
                    EditorialMetric(value = state.position.toPersianDigits(), label = "شماره پرونده", highlight = true),
                    EditorialMetric(value = state.referrals.toPersianDigits(), label = "دعوت موفق"),
                    EditorialMetric(value = state.totalVerified.toPersianDigits(), label = "کل تاییدشده‌ها"),
                ),
            )
            if (!state.policySignature.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(8.dp))
                EditorialDivider()
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = "منشور امضاشده توسط: ${state.policySignature}",
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.muted,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun EditorialScreeningFlow(
    state: WaitlistState,
    form: ScreeningFormState,
    onGoalChange: (String) -> Unit,
    onMotivationChange: (String) -> Unit,
    onEvidenceChange: (String) -> Unit,
    onCommitmentChange: (String) -> Unit,
    onNext: () -> Unit,
    onPrev: () -> Unit,
    onGoToStep: (Int) -> Unit,
) {
    val colors = CasperTheme.colors
    val haptic = LocalHapticFeedback.current
    val shortLabels = listOf("هدف", "انگیزه", "شواهد", "تعهد")
    val prompts = listOf(
        "به طور دقیق و شفاف، چه چیزی را می‌خواهید با کاسپیر بسازید یا به سرانجام برسانید؟",
        "چرا این مسیر در همین مقطع برایتان جدی است و چه پیشینه‌ای شما را به این نقطه رسانده؟",
        "قابل‌اتکاترین نمونه کار، لینک، آمار یا سابقه اجرایی خود را بنویسید (شفاف و قابل راستی‌آزمایی).",
        "هفتگی چند ساعت مشخص می‌گذارید و نخستین خروجی ملموس شما طی ۱۴ روز آینده چیست؟",
    )
    val currentVal = when (form.stepIndex) {
        0 -> form.goal
        1 -> form.motivation
        2 -> form.evidence
        else -> form.commitment
    }
    val onChange: (String) -> Unit = when (form.stepIndex) {
        0 -> onGoalChange
        1 -> onMotivationChange
        2 -> onEvidenceChange
        else -> onCommitmentChange
    }
    val progressFrac by animateFloatAsState(
        targetValue = (form.stepIndex + 1) / 4f,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMediumLow),
        label = "screening_progress",
    )

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        MonoMetaLabel(
            text = "گام ${(form.stepIndex + 1).toPersianDigits()} از ۴ · ${state.name}",
            color = colors.accentHighlight,
        )
        Spacer(modifier = Modifier.height(10.dp))

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(3.dp)
                .background(colors.hairline, CircleShape),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(progressFrac)
                    .height(3.dp)
                    .background(colors.accent, CircleShape),
            )
        }

        Spacer(modifier = Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            shortLabels.forEachIndexed { idx, lbl ->
                val isActive = idx == form.stepIndex
                TextButton(
                    onClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        onGoToStep(idx)
                    },
                    contentPadding = PaddingValues(horizontal = 8.dp),
                    modifier = Modifier
                        .height(48.dp)
                        .testTag("screening_step_tab_$idx"),
                ) {
                    Text(
                        text = "${(idx + 1).toPersianDigits()}. $lbl",
                        style = MaterialTheme.typography.labelLarge.copy(
                            fontWeight = if (isActive) FontWeight.Bold else FontWeight.Normal,
                        ),
                        color = if (isActive) colors.accentHighlight else colors.muted,
                    )
                }
            }
        }

        if (state.screeningStage == ScreeningStage.NEEDS_EVIDENCE || !state.adminNote.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(6.dp))
            GalleryQuotationCallout(
                eyebrow = "یادداشت بررسی",
                body = state.adminNote ?: "مدیریت درخواست تکمیل شواهد دقیق‌تری برای این پرونده ثبت کرده است.",
                accent = colors.accentHighlight,
            )
        }

        Spacer(modifier = Modifier.height(10.dp))

        AnimatedContent(
            targetState = form.stepIndex,
            transitionSpec = {
                (fadeIn(tween(260, easing = AdmissionEase)) + slideInHorizontally(tween(300, easing = AdmissionEase)) { w ->
                    if (targetState > initialState) -w / 8 else w / 8
                }).togetherWith(
                    fadeOut(tween(160)) + slideOutHorizontally { w ->
                        if (targetState > initialState) w / 8 else -w / 8
                    }
                )
            },
            label = "screening_question_slide",
        ) { step ->
            Text(
                text = prompts[step],
                style = MaterialTheme.typography.headlineSmall.copy(
                    lineHeight = 32.sp,
                    fontWeight = FontWeight.SemiBold,
                ),
                color = colors.ink,
                textAlign = TextAlign.Start,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        Spacer(modifier = Modifier.height(18.dp))

        LiquidGlassSurface(shapeRadius = 22.dp, contentPadding = 16.dp) {
            OutlinedTextField(
                value = currentVal,
                onValueChange = onChange,
                placeholder = {
                    Text(
                        text = "پاسخ دقیق و بدون کلی‌گویی را اینجا بنویسید...",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted.copy(alpha = 0.65f),
                    )
                },
                minLines = 5,
                maxLines = 8,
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
                    .testTag("screening_answer_input"),
            )

            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "انتخاب روزانه ۰ تا ۳ نفر بر پایه کیفیت شواهد",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.muted,
                )
                MonoMetaLabel(text = "${currentVal.trim().length.toPersianDigits()} نویسه")
            }

            if (!form.errorMessage.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = form.errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.bad,
                )
            }

            Spacer(modifier = Modifier.height(16.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (form.stepIndex > 0) {
                    OutlinedButton(
                        onClick = onPrev,
                        enabled = !form.isSubmitting,
                        shape = CircleShape,
                        border = BorderStroke(0.8.dp, colors.hairline),
                        modifier = Modifier
                            .weight(0.40f)
                            .height(50.dp)
                            .tactilePress()
                            .testTag("screening_prev_button"),
                    ) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowForward, contentDescription = "قبلی", tint = colors.textSecondary, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("قبلی", color = colors.textSecondary)
                    }
                }
                Button(
                    onClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        onNext()
                    },
                    enabled = !form.isSubmitting,
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                    modifier = Modifier
                        .weight(if (form.stepIndex > 0) 0.60f else 1f)
                        .height(50.dp)
                        .tactilePress()
                        .testTag("screening_next_submit_button"),
                ) {
                    if (form.isSubmitting) {
                        CircularProgressIndicator(color = colors.onAccent, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(8.dp))
                        Text("در حال ارزیابی و ثبت...")
                    } else {
                        Text(if (form.stepIndex < 3) "ادامه" else "ارسال نهایی پرونده")
                        if (form.stepIndex < 3) {
                            Spacer(modifier = Modifier.width(6.dp))
                            Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "ادامه", modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OpenEditorialDossier(state: WaitlistState) {
    val colors = CasperTheme.colors
    val stageColor = when (state.screeningStage) {
        ScreeningStage.ADMITTED -> colors.ok
        ScreeningStage.REJECTED -> colors.bad
        else -> colors.accentHighlight
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        EditorialStatusPill(
            label = state.screeningStage.labelFa,
            color = stageColor,
            backgroundColor = stageColor.copy(alpha = 0.14f),
            borderColor = stageColor.copy(alpha = 0.35f),
        )
        Spacer(modifier = Modifier.height(10.dp))
        Text(
            text = "پرونده گزینش — ${state.name}",
            style = MaterialTheme.typography.headlineMedium,
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(16.dp))

        HairlineMetricStrip(
            metrics = listOf(
                EditorialMetric(value = state.signalScore.toPersianDigits(), label = "سیگنال سیستمی"),
                EditorialMetric(value = state.aiScore?.toPersianDigits() ?: "—", label = "ارزیابی هوشمند"),
                EditorialMetric(value = state.totalScore.toPersianDigits(), label = "امتیاز کل", highlight = true),
            ),
        )

        if (!state.aiSummary.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(16.dp))
            GalleryQuotationCallout(
                eyebrow = "جمع‌بندی ارزیابی",
                body = state.aiSummary,
                accent = colors.accent,
            )
        }

        if (!state.adminNote.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(12.dp))
            GalleryQuotationCallout(
                eyebrow = "یادداشت مدیریت",
                body = state.adminNote,
                accent = colors.accentHighlight,
            )
        }

        Spacer(modifier = Modifier.height(14.dp))
        Text(
            text = when (state.screeningStage) {
                ScreeningStage.ADMITTED -> "پذیرش شما ثبت شده است؛ با فعال‌سازی کلید ورود نسخه اصلی، فضا برایتان باز می‌شود."
                ScreeningStage.REJECTED -> "پرونده در این نوبت برگزیده نشد؛ در صورت نیاز می‌توانید پیام مستقیم ارسال کنید."
                else -> "تصمیم نهایی مستقیماً در اختیار مدیریت است و روزانه بین ۰ تا ۳ نفر پذیرفته می‌شوند."
            },
            style = MaterialTheme.typography.bodySmall,
            color = colors.muted,
            textAlign = TextAlign.Center,
        )
    }
}
