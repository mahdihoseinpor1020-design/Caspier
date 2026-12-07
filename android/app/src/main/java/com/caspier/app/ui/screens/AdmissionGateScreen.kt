package com.caspier.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.Campaign
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Verified
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.caspier.app.model.MedalItem
import com.caspier.app.model.RelayMessage
import com.caspier.app.model.WaitlistState
import com.caspier.app.ui.components.CosmicBackground
import com.caspier.app.ui.components.CosmicCard
import com.caspier.app.ui.components.GlowPrimaryButton
import com.caspier.app.ui.components.InteractiveCaspierLogo
import com.caspier.app.ui.components.SectionHeaderRow
import com.caspier.app.ui.components.SoftSecondaryButton
import com.caspier.app.ui.components.StatusPillBadge
import com.caspier.app.ui.theme.CaspierAccent
import com.caspier.app.ui.theme.CaspierBg
import com.caspier.app.ui.theme.CaspierBgElevated
import com.caspier.app.ui.theme.CaspierBorder
import com.caspier.app.ui.theme.CaspierDanger
import com.caspier.app.ui.theme.CaspierSuccess
import com.caspier.app.ui.theme.CaspierSurface
import com.caspier.app.ui.theme.CaspierTeal
import com.caspier.app.ui.theme.CaspierTextMuted
import com.caspier.app.ui.theme.CaspierTextPrimary
import com.caspier.app.ui.theme.CaspierTextSecondary
import com.caspier.app.ui.theme.CaspierVioletSoft
import com.caspier.app.ui.theme.CaspierWarning
import com.caspier.app.ui.theme.formatFaNumber
import com.caspier.app.ui.theme.toPersianDigits
import com.caspier.app.viewmodel.CaspierUiState

private val POLICY_CLAUSES = listOf(
    "۱. اصالت و صداقت داده‌ها" to
        "تمامی اطلاعات، شواهد و پاسخ‌های ثبت‌شده باید واقعی، اختصاصی و متعلق به خود شما باشد؛ اطلاعات ساختگی موجب لغو پرونده است.",
    "۲. حفظ عضویت رسمی" to
        "عضویت فعال در کانال رسمی کاسپیر (@CaspierChannel) برای پایداری احراز هویت و دریافت پیام‌های برگزیدگان الزامی است.",
    "۳. گزینش مرحله‌ای با ظرفیت محدود" to
        "در نوبت نخست فقط احراز هویت انجام می‌شود؛ پرسش‌نامه پس از گشایش مدیریت و انتخاب رسمی برایتان فعال می‌گردد.",
    "۴. حریم خصوصی و اختیار مالکیت" to
        "شماره و داده‌های پرونده صرفاً برای احراز امن و بررسی اختصاصی استفاده می‌شود و هر لحظه با «حذف پرونده» پاک خواهد شد.",
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AdmissionGateScreen(
    state: CaspierUiState,
    onRefresh: () -> Unit,
    onPolicyAgreed: (Boolean) -> Unit,
    onPolicySignature: (String) -> Unit,
    onSubmitPolicy: () -> Unit,
    onGoalChange: (String) -> Unit,
    onMotivationChange: (String) -> Unit,
    onCommitmentChange: (String) -> Unit,
    onGoToScreeningStep: (Int) -> Unit,
    onPrevScreeningStep: () -> Unit,
    onNextOrSubmitScreening: () -> Unit,
    onRevealInvite: () -> Unit,
    onRelayDraftChange: (String) -> Unit,
    onSendRelay: () -> Unit,
    onRefreshRelay: () -> Unit,
    onAdminSelfTest: () -> Unit,
    onOptOut: () -> Unit,
    onSignOut: () -> Unit,
    onOpenUrl: (String) -> Unit,
    onShareText: (String) -> Unit,
    onToast: (String) -> Unit,
) {
    val wl = state.waitlist
    val clipboard = LocalClipboardManager.current
    var selectedMedal by remember { mutableStateOf<MedalItem?>(null) }
    var showOptOutDialog by remember { mutableStateOf(false) }

    CosmicBackground {
        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier.fillMaxSize(),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .navigationBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 18.dp, vertical = 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // Header
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(
                        shape = RoundedCornerShape(999.dp),
                        color = CaspierSurface,
                        border = BorderStroke(1.dp, CaspierBorder),
                        modifier = Modifier.clickable(onClick = onSignOut),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.Logout,
                                contentDescription = "خروج",
                                tint = CaspierVioletSoft,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("خروج", color = CaspierTextSecondary, fontSize = 13.sp)
                        }
                    }

                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            text = "کاسپیر",
                            color = CaspierTextPrimary,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Text(
                            text = "گزینش روزانه ۰ تا ${toPersianDigits((wl?.dailyCap ?: 3).toString())} پرونده",
                            color = CaspierVioletSoft,
                            fontSize = 11.5.sp,
                        )
                    }

                    IconButton(onClick = onRefresh) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = "به‌روزرسانی",
                            tint = CaspierTextSecondary,
                        )
                    }
                }

                Spacer(modifier = Modifier.height(6.dp))
                InteractiveCaspierLogo(size = 118.dp)
                Spacer(modifier = Modifier.height(8.dp))

                if (!state.bannerMessage.isNullOrBlank()) {
                    CosmicCard(accentBorder = true) {
                        Text(
                            text = state.bannerMessage,
                            color = CaspierWarning,
                            fontSize = 13.sp,
                            lineHeight = 20.sp,
                        )
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                }

                if (wl == null) {
                    CosmicCard {
                        Text(
                            text = "در حال بازیابی پرونده...",
                            color = CaspierTextPrimary,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.align(Alignment.CenterHorizontally),
                        )
                    }
                } else if (wl.channelRequired) {
                    // Mandatory Telegram channel membership gate
                    CosmicCard(accentBorder = true) {
                        StatusPillBadge("الزام عضویت رسمی", CaspierWarning)
                        Spacer(modifier = Modifier.height(10.dp))
                        Text(
                            text = "برای ادامه، عضو کانال رسمی کاسپیر بمانید",
                            color = CaspierTextPrimary,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = "عضویت شما در کانال ${wl.channelHandle} هنوز تأیید نشده است. پس از عضویت، دکمهٔ «بررسی مجدد عضویت» را بزنید.",
                            color = CaspierTextSecondary,
                            fontSize = 13.5.sp,
                            lineHeight = 21.sp,
                        )
                        if (!wl.channelError.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(wl.channelError, color = CaspierDanger, fontSize = 12.5.sp)
                        }
                        Spacer(modifier = Modifier.height(14.dp))
                        if (wl.channelUrl.isNotBlank()) {
                            SoftSecondaryButton(
                                text = "عضویت در ${wl.channelHandle}",
                                onClick = { onOpenUrl(wl.channelUrl) },
                                borderColor = CaspierAccent.copy(alpha = 0.55f),
                                textColor = CaspierVioletSoft,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                        }
                        GlowPrimaryButton(
                            text = "بررسی مجدد عضویت",
                            onClick = onRefresh,
                            loading = state.isRefreshing,
                        )
                    }
                } else {
                    // User identity & waitlist position card
                    CosmicCard(accentBorder = true) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "سلام، ${wl.name}",
                                    color = CaspierTextPrimary,
                                    fontSize = 19.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = "وضعیت پرونده: ${waitlistStatusLabel(wl.status)} · ${screeningStageLabel(wl.screeningStage)}",
                                    color = CaspierTextSecondary,
                                    fontSize = 12.5.sp,
                                    modifier = Modifier.padding(top = 3.dp),
                                )
                            }
                            StatusPillBadge(
                                label = if (wl.mainAppUnlocked) "دسترسی باز" else "صف گزینش",
                                color = if (wl.mainAppUnlocked) CaspierSuccess else CaspierVioletSoft,
                            )
                        }

                        Spacer(modifier = Modifier.height(14.dp))
                        HorizontalDivider(color = CaspierBorder)
                        Spacer(modifier = Modifier.height(14.dp))

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceEvenly,
                        ) {
                            GateMetricTile(
                                label = "جایگاه در صف",
                                value = if (wl.position > 0) "٪".take(0) + "#${formatFaNumber(wl.position)}" else "—",
                            )
                            GateMetricTile(
                                label = "اعضای تأییدشده",
                                value = formatFaNumber(wl.totalVerified),
                            )
                            GateMetricTile(
                                label = "دعوت موفق",
                                value = formatFaNumber(wl.referrals),
                            )
                        }

                        if (!wl.adminNote.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(12.dp))
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = CaspierAccent.copy(alpha = 0.12f),
                                border = BorderStroke(1.dp, CaspierAccent.copy(alpha = 0.35f)),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = "یادداشت تیم بررسی: ${wl.adminNote}",
                                    color = CaspierTextPrimary,
                                    fontSize = 12.5.sp,
                                    lineHeight = 20.sp,
                                    modifier = Modifier.padding(12.dp),
                                )
                            }
                        }

                        if (!wl.aiSummary.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(10.dp))
                            Text(
                                text = "تحلیل پرونده (${toPersianDigits((wl.aiScore ?: 0).toString())}٪): ${wl.aiSummary}",
                                color = CaspierTextSecondary,
                                fontSize = 12.5.sp,
                                lineHeight = 20.sp,
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(14.dp))

                    // Step 1: 4-Clause Policy Charter + Digital Signature
                    if (!wl.policyAccepted) {
                        PolicyCharterCard(
                            agreed = state.policyAgreed,
                            signature = state.policySignature,
                            loading = state.isMutating,
                            onAgreedChange = onPolicyAgreed,
                            onSignatureChange = onPolicySignature,
                            onSubmit = onSubmitPolicy,
                        )
                        Spacer(modifier = Modifier.height(14.dp))
                    } else {
                        // Signed confirmation banner
                        CosmicCard {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Verified,
                                    contentDescription = null,
                                    tint = CaspierSuccess,
                                    modifier = Modifier.size(22.dp),
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "منشور کاسپیر امضا شده است",
                                        color = CaspierTextPrimary,
                                        fontSize = 14.5.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                    Text(
                                        text = "امضای دیجیتال: ${wl.policySignature ?: wl.name}",
                                        color = CaspierTextSecondary,
                                        fontSize = 12.sp,
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(14.dp))
                    }

                    // Step 2: 3-Step Screening Questionnaire (only after policy signed)
                    if (wl.policyAccepted && shouldShowQuestionnaire(wl)) {
                        ScreeningWizardCard(
                            state = state,
                            onGoalChange = onGoalChange,
                            onMotivationChange = onMotivationChange,
                            onCommitmentChange = onCommitmentChange,
                            onGoToStep = onGoToScreeningStep,
                            onPrevStep = onPrevScreeningStep,
                            onNextOrSubmit = onNextOrSubmitScreening,
                        )
                        Spacer(modifier = Modifier.height(14.dp))
                    } else if (wl.policyAccepted && !wl.screeningOpen) {
                        CosmicCard {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Lock,
                                    contentDescription = null,
                                    tint = CaspierVioletSoft,
                                )
                                Column {
                                    Text(
                                        text = "پرونده در نوبت ارزیابی قرار دارد",
                                        color = CaspierTextPrimary,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                    Text(
                                        text = "هویت و منشور شما ثبت شده است. به‌محض باز شدن ظرفیت نوبت شما، پرسش‌نامه یا دسترسی اپ اصلی فعال می‌شود و از تلگرام خبر می‌دهیم.",
                                        color = CaspierTextSecondary,
                                        fontSize = 12.5.sp,
                                        lineHeight = 20.sp,
                                        modifier = Modifier.padding(top = 4.dp),
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(14.dp))
                    }

                    // 6 Medals Showcase
                    MedalsGridCard(
                        medals = wl.medals,
                        onSelectMedal = { selectedMedal = it },
                    )
                    Spacer(modifier = Modifier.height(14.dp))

                    // Invite Code & Share Card
                    InviteCard(
                        wl = wl,
                        loading = state.isMutating,
                        onReveal = onRevealInvite,
                        onCopy = { txt ->
                            clipboard.setText(AnnotatedString(txt))
                            onToast("کد و لینک دعوت در حافظه کپی شد.")
                        },
                        onShare = { txt -> onShareText(txt) },
                    )
                    Spacer(modifier = Modifier.height(14.dp))

                    // Direct Relay with Admin Team
                    DirectRelaySection(
                        messages = state.relayMessages,
                        draft = state.relayDraft,
                        loading = state.isMutating,
                        onDraftChange = onRelayDraftChange,
                        onSend = onSendRelay,
                        onRefresh = onRefreshRelay,
                    )
                    Spacer(modifier = Modifier.height(14.dp))

                    // Admin Self-Test button if admin
                    if (wl.isAdmin) {
                        SoftSecondaryButton(
                            text = "آزمون کامل گزینش مدیر (Self-Test)",
                            onClick = onAdminSelfTest,
                            borderColor = CaspierTeal.copy(alpha = 0.55f),
                            textColor = CaspierTeal,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                    }

                    // Delete dossier / opt-out
                    TextButton(onClick = { showOptOutDialog = true }) {
                        Icon(
                            imageVector = Icons.Rounded.DeleteOutline,
                            contentDescription = null,
                            tint = CaspierDanger,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = "انصراف و حذف دائمی پرونده",
                            color = CaspierDanger,
                            fontSize = 13.sp,
                        )
                    }
                    Spacer(modifier = Modifier.height(18.dp))
                }
            }
        }
    }

    selectedMedal?.let { medal ->
        ModalBottomSheet(
            onDismissRequest = { selectedMedal = null },
            containerColor = CaspierSurface,
            contentColor = CaspierTextPrimary,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 18.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(medal.icon, fontSize = 44.sp)
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = medal.title,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold,
                    color = CaspierTextPrimary,
                )
                Spacer(modifier = Modifier.height(6.dp))
                StatusPillBadge(
                    label = if (medal.unlocked) "دریافت‌شده" else "قفل است",
                    color = if (medal.unlocked) CaspierSuccess else CaspierTextMuted,
                )
                Spacer(modifier = Modifier.height(12.dp))
                Text(
                    text = medal.hint,
                    color = CaspierTextSecondary,
                    fontSize = 14.sp,
                    lineHeight = 22.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(22.dp))
            }
        }
    }

    if (showOptOutDialog) {
        AlertDialog(
            onDismissRequest = { showOptOutDialog = false },
            containerColor = CaspierSurface,
            title = { Text("حذف پرونده از کاسپیر", color = CaspierTextPrimary, fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    "با تأیید این گزینه، تمام اطلاعات، جایگاه صف و امتیازهای شما به صورت دائمی پاک می‌شود. آیا مطمئن هستید؟",
                    color = CaspierTextSecondary,
                    fontSize = 13.5.sp,
                    lineHeight = 21.sp,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showOptOutDialog = false
                        onOptOut()
                    },
                ) {
                    Text("بله، حذف شود", color = CaspierDanger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showOptOutDialog = false }) {
                    Text("انصراف", color = CaspierTextPrimary)
                }
            },
        )
    }
}

@Composable
private fun GateMetricTile(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = value,
            color = CaspierTextPrimary,
            fontSize = 18.sp,
            fontWeight = FontWeight.ExtraBold,
        )
        Text(
            text = label,
            color = CaspierTextSecondary,
            fontSize = 11.5.sp,
            modifier = Modifier.padding(top = 2.dp),
        )
    }
}

@Composable
private fun PolicyCharterCard(
    agreed: Boolean,
    signature: String,
    loading: Boolean,
    onAgreedChange: (Boolean) -> Unit,
    onSignatureChange: (String) -> Unit,
    onSubmit: () -> Unit,
) {
    CosmicCard(accentBorder = true) {
        SectionHeaderRow(
            title = "منشور اخلاقی و حریم خصوصی کاسپیر",
            subtitle = "پیش از ورود به مرحله بعد، بندهای زیر را بخوانید و امضا کنید",
        )
        Spacer(modifier = Modifier.height(12.dp))

        POLICY_CLAUSES.forEach { (title, body) ->
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = CaspierBgElevated,
                border = BorderStroke(1.dp, CaspierBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
            ) {
                Column(modifier = Modifier.padding(12.dp)) {
                    Text(title, color = CaspierVioletSoft, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(body, color = CaspierTextSecondary, fontSize = 12.5.sp, lineHeight = 20.sp)
                }
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .clickable { onAgreedChange(!agreed) }
                .padding(vertical = 4.dp),
        ) {
            Checkbox(
                checked = agreed,
                onCheckedChange = onAgreedChange,
                colors = CheckboxDefaults.colors(checkedColor = CaspierAccent),
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text(
                text = "تمام بندهای منشور کاسپیر را خوانده‌ام و با صداقت می‌پذیرم.",
                color = CaspierTextPrimary,
                fontSize = 13.sp,
            )
        }

        Spacer(modifier = Modifier.height(8.dp))
        OutlinedTextField(
            value = signature,
            onValueChange = onSignatureChange,
            singleLine = true,
            label = { Text("امضای دیجیتال (نام و نام خانوادگی)") },
            leadingIcon = { Icon(Icons.Rounded.Edit, contentDescription = null, tint = CaspierVioletSoft) },
            shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = CaspierAccent,
                unfocusedBorderColor = CaspierBorder,
                focusedContainerColor = CaspierBgElevated,
                unfocusedContainerColor = CaspierBgElevated,
                focusedTextColor = CaspierTextPrimary,
                unfocusedTextColor = CaspierTextPrimary,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(modifier = Modifier.height(12.dp))
        GlowPrimaryButton(
            text = "تأیید و امضای منشور",
            onClick = onSubmit,
            loading = loading,
        )
    }
}

@Composable
private fun ScreeningWizardCard(
    state: CaspierUiState,
    onGoalChange: (String) -> Unit,
    onMotivationChange: (String) -> Unit,
    onCommitmentChange: (String) -> Unit,
    onGoToStep: (Int) -> Unit,
    onPrevStep: () -> Unit,
    onNextOrSubmit: () -> Unit,
) {
    val step = state.screeningStep.coerceIn(0, 2)
    val titles = listOf(
        "گام ۱ از ۳ · هدف تحصیلی و کنکوری شما",
        "گام ۲ از ۳ · چرا کاسپیر و روال مطالعه؟",
        "گام ۳ از ۳ · تعهد هفتگی و نظم",
    )
    val prompts = listOf(
        "رشته، پایه و هدف دقیق خودتان را در آزمون پیش‌رو توضیح دهید (حداقل ۲۵ نویسه).",
        "بزرگ‌ترین چالشی که می‌خواهید در کاسپیر حل کنید چیست؟ (حداقل ۲۵ نویسه).",
        "چند ساعت در هفته به‌صورت منظم تمرین می‌کنید و چگونه پیگیری را حفظ می‌کنید؟ (حداقل ۲۰ نویسه).",
    )
    val currentValue = when (step) {
        0 -> state.goalDraft
        1 -> state.motivationDraft
        else -> state.commitmentDraft
    }
    val onCurrentChange = when (step) {
        0 -> onGoalChange
        1 -> onMotivationChange
        else -> onCommitmentChange
    }

    CosmicCard(accentBorder = true) {
        SectionHeaderRow(
            title = "پرسش‌نامهٔ گزینش اختصاصی",
            subtitle = titles[step],
        )
        Spacer(modifier = Modifier.height(10.dp))
        LinearProgressIndicator(
            progress = { (step + 1) / 3f },
            color = CaspierAccent,
            trackColor = CaspierBgElevated,
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(RoundedCornerShape(999.dp)),
        )

        Spacer(modifier = Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("هدف", "انگیزه", "تعهد").forEachIndexed { idx, label ->
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (idx == step) CaspierAccent.copy(alpha = 0.22f) else CaspierBgElevated,
                    border = BorderStroke(1.dp, if (idx == step) CaspierAccent else CaspierBorder),
                    modifier = Modifier.clickable { onGoToStep(idx) },
                ) {
                    Text(
                        text = label,
                        color = if (idx == step) CaspierVioletSoft else CaspierTextSecondary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(12.dp))
        Text(
            text = prompts[step],
            color = CaspierTextSecondary,
            fontSize = 13.sp,
            lineHeight = 20.sp,
        )
        Spacer(modifier = Modifier.height(8.dp))

        OutlinedTextField(
            value = currentValue,
            onValueChange = onCurrentChange,
            minLines = 4,
            maxLines = 6,
            placeholder = { Text("پاسخ دقیق خود را بنویسید...", color = CaspierTextMuted) },
            shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = CaspierAccent,
                unfocusedBorderColor = CaspierBorder,
                focusedContainerColor = CaspierBgElevated,
                unfocusedContainerColor = CaspierBgElevated,
                focusedTextColor = CaspierTextPrimary,
                unfocusedTextColor = CaspierTextPrimary,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(modifier = Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (step > 0) {
                SoftSecondaryButton(
                    text = "مرحله قبل",
                    onClick = onPrevStep,
                    modifier = Modifier.weight(1f),
                )
            }
            GlowPrimaryButton(
                text = if (step < 2) "مرحله بعد" else "ثبت و ارسال به بررسی",
                onClick = onNextOrSubmit,
                loading = state.isMutating,
                modifier = Modifier.weight(1.4f),
            )
        }
    }
}

@Composable
fun MedalsGridCard(
    medals: List<MedalItem>,
    onSelectMedal: (MedalItem) -> Unit,
) {
    CosmicCard {
        val unlockedCount = medals.count { it.unlocked }
        SectionHeaderRow(
            title = "نشان‌های افتخار کاسپیر",
            subtitle = "${toPersianDigits(unlockedCount.toString())} از ${toPersianDigits(medals.size.toString())} نشان فعال شده",
        )
        Spacer(modifier = Modifier.height(12.dp))
        val rows = medals.chunked(3)
        rows.forEach { rowItems ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rowItems.forEach { medal ->
                    Surface(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(16.dp))
                            .clickable { onSelectMedal(medal) },
                        shape = RoundedCornerShape(16.dp),
                        color = if (medal.unlocked) CaspierAccent.copy(alpha = 0.14f) else CaspierBgElevated,
                        border = BorderStroke(
                            width = 1.dp,
                            color = if (medal.unlocked) CaspierAccent.copy(alpha = 0.45f) else CaspierBorder,
                        ),
                    ) {
                        Column(
                            modifier = Modifier.padding(vertical = 12.dp, horizontal = 6.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Text(
                                text = if (medal.unlocked) medal.icon else "🔒",
                                fontSize = 24.sp,
                            )
                            Spacer(modifier = Modifier.height(5.dp))
                            Text(
                                text = medal.title,
                                color = if (medal.unlocked) CaspierTextPrimary else CaspierTextMuted,
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                textAlign = TextAlign.Center,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun InviteCard(
    wl: WaitlistState,
    loading: Boolean,
    onReveal: () -> Unit,
    onCopy: (String) -> Unit,
    onShare: (String) -> Unit,
) {
    CosmicCard {
        SectionHeaderRow(
            title = "کد دعوت اختصاصی",
            subtitle = "هر دعوت تأییدشده جایگاه و شانس شما را بالاتر می‌برد",
        )
        Spacer(modifier = Modifier.height(12.dp))
        if (!wl.inviteRevealed) {
            GlowPrimaryButton(
                text = "نمایش و فعال‌سازی کد دعوت",
                onClick = onReveal,
                loading = loading,
            )
        } else {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = CaspierBgElevated,
                border = BorderStroke(1.dp, CaspierAccent.copy(alpha = 0.45f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = wl.inviteCode.ifBlank { "CSP-MEMBER" },
                        color = CaspierVioletSoft,
                        fontSize = 19.sp,
                        fontWeight = FontWeight.ExtraBold,
                        letterSpacing = 2.sp,
                    )
                    if (!wl.inviteLink.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = wl.inviteLink,
                            color = CaspierTextSecondary,
                            fontSize = 11.5.sp,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
            Spacer(modifier = Modifier.height(10.dp))
            val sharePayload = buildString {
                append("با کد دعوت اختصاصی من به کاسپیر بپیوندید: ")
                append(wl.inviteCode)
                if (!wl.inviteLink.isNullOrBlank()) {
                    append("\n")
                    append(wl.inviteLink)
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                SoftSecondaryButton(
                    text = "کپی کد",
                    onClick = { onCopy(sharePayload) },
                    modifier = Modifier.weight(1f),
                )
                SoftSecondaryButton(
                    text = "اشتراک‌گذاری",
                    onClick = { onShare(sharePayload) },
                    borderColor = CaspierAccent.copy(alpha = 0.55f),
                    textColor = CaspierVioletSoft,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
fun DirectRelaySection(
    messages: List<RelayMessage>,
    draft: String,
    loading: Boolean,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onRefresh: () -> Unit,
) {
    CosmicCard {
        SectionHeaderRow(
            title = "گفت‌وگوی مستقیم با تیم بررسی",
            subtitle = "ارسال پیام یا پاسخ تکمیلی بدون خروج از اپلیکیشن",
            trailing = {
                IconButton(onClick = onRefresh) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = "به‌روزرسانی پیام‌ها",
                        tint = CaspierTextSecondary,
                    )
                }
            },
        )
        Spacer(modifier = Modifier.height(10.dp))

        if (messages.isEmpty()) {
            Text(
                text = "هنوز پیامی ثبت نشده است؛ اگر توضیح یا مدرکی برای تیم بررسی دارید این‌جا بنویسید.",
                color = CaspierTextMuted,
                fontSize = 12.5.sp,
            )
        } else {
            messages.takeLast(8).forEach { msg ->
                val isAdmin = msg.senderRole != "member"
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = if (isAdmin) CaspierAccent.copy(alpha = 0.16f) else CaspierBgElevated,
                    border = BorderStroke(
                        1.dp,
                        if (isAdmin) CaspierAccent.copy(alpha = 0.45f) else CaspierBorder,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 6.dp),
                ) {
                    Column(modifier = Modifier.padding(10.dp)) {
                        Text(
                            text = if (isAdmin) "تیم بررسی کاسپیر" else "شما",
                            color = if (isAdmin) CaspierVioletSoft else CaspierTeal,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = msg.body,
                            color = CaspierTextPrimary,
                            fontSize = 13.sp,
                            lineHeight = 20.sp,
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = onDraftChange,
                placeholder = { Text("پیام خود را بنویسید...", color = CaspierTextMuted) },
                maxLines = 3,
                shape = RoundedCornerShape(14.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = CaspierAccent,
                    unfocusedBorderColor = CaspierBorder,
                    focusedContainerColor = CaspierBgElevated,
                    unfocusedContainerColor = CaspierBgElevated,
                    focusedTextColor = CaspierTextPrimary,
                    unfocusedTextColor = CaspierTextPrimary,
                ),
                modifier = Modifier.weight(1f),
            )
            Surface(
                shape = CircleShape,
                color = CaspierAccent,
                modifier = Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .clickable(enabled = !loading && draft.isNotBlank(), onClick = onSend),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = "ارسال پیام",
                        tint = Color.White,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
        }
    }
}

private fun shouldShowQuestionnaire(wl: WaitlistState): Boolean {
    if (!wl.screeningOpen) return false
    return wl.screeningStage in setOf("not_started", "q_goal", "q_motivation", "q_commitment", "needs_evidence")
}

private fun waitlistStatusLabel(status: String): String = when (status) {
    "verified" -> "تأییدشده"
    "rejected" -> "لغوشده"
    else -> "در انتظار تایید"
}

private fun screeningStageLabel(stage: String): String = when (stage) {
    "not_started" -> "شروع‌نشده"
    "q_goal" -> "تکمیل هدف"
    "q_motivation" -> "تکمیل انگیزه"
    "q_commitment" -> "تکمیل تعهد"
    "under_review" -> "در حال بررسی"
    "needs_evidence" -> "نیازمند تکمیل"
    "admitted" -> "پذیرفته‌شده"
    "waitlist" -> "لیست انتظار"
    "rejected" -> "پذیرفته‌نشده"
    else -> stage
}
