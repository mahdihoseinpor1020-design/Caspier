package com.example.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.WorkspacePremium
import androidx.compose.material.icons.rounded.AccountCircle
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.RestartAlt
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.WorkspacePremium
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.MedalInfo
import com.example.data.WaitlistState
import com.example.data.toPersianDigits
import com.example.ui.WorkspaceUiState
import com.example.ui.components.DirectRelayCard
import com.example.ui.components.DockTabSpec
import com.example.ui.components.EditorialDivider
import com.example.ui.components.EditorialMetric
import com.example.ui.components.EditorialStatusPill
import com.example.ui.components.FloatingLiquidGlassDock
import com.example.ui.components.GalleryQuotationCallout
import com.example.ui.components.HairlineMetricStrip
import com.example.ui.components.InteractiveCasperLogo
import com.example.ui.components.LiquidGlassSurface
import com.example.ui.components.MedalInspectorSheet
import com.example.ui.components.MedalTile
import com.example.ui.components.MonoMetaLabel
import com.example.ui.components.tactilePress
import com.example.ui.theme.CasperTheme
import com.example.util.TelegramConnector

enum class WorkspaceTab(val labelFa: String) {
    HUB("هسته"),
    STUDIO("کارپوشه"),
    CIRCLE("نشان‌ها و رله"),
    DOSSIER("پرونده"),
}

private val TabEase = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

@Composable
fun MainWorkspaceScreen(
    state: WaitlistState,
    workspaceState: WorkspaceUiState,
    isMutating: Boolean,
    onLogoTapBurst: () -> Unit,
    onRefresh: () -> Unit,
    onNoteTitleChange: (String) -> Unit,
    onNoteBodyChange: (String) -> Unit,
    onCreateNote: () -> Unit,
    onDeleteNote: (Long) -> Unit,
    onAnalyzeInputChange: (String) -> Unit,
    onAnalyzeBrief: () -> Unit,
    onRelayInputChange: (String) -> Unit,
    onSendRelay: () -> Unit,
    onRefreshRelay: () -> Unit,
    onRevealInvite: () -> Unit,
    onRunAdminSelfTest: () -> Unit,
    onOptOut: () -> Unit,
    onSignOut: () -> Unit,
    onShowMessage: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = CasperTheme.colors
    var activeTab by rememberSaveable { mutableStateOf(WorkspaceTab.HUB) }
    var selectedMedal by remember { mutableStateOf<MedalInfo?>(null) }
    var showOptOutConfirm by remember { mutableStateOf(false) }
    val context = LocalContext.current

    BackHandler(enabled = activeTab != WorkspaceTab.HUB) {
        activeTab = WorkspaceTab.HUB
    }

    val dockTabs = remember {
        listOf(
            DockTabSpec(WorkspaceTab.HUB, "هسته", Icons.Rounded.Dashboard, Icons.Outlined.Dashboard, "workspace_tab_hub"),
            DockTabSpec(WorkspaceTab.STUDIO, "کارپوشه", Icons.Rounded.AutoAwesome, Icons.Outlined.AutoAwesome, "workspace_tab_studio"),
            DockTabSpec(WorkspaceTab.CIRCLE, "نشان‌ها", Icons.Rounded.WorkspacePremium, Icons.Outlined.WorkspacePremium, "workspace_tab_circle"),
            DockTabSpec(WorkspaceTab.DOSSIER, "پرونده", Icons.Rounded.AccountCircle, Icons.Outlined.AccountCircle, "workspace_tab_dossier"),
        )
    }

    BoxWithConstraints(modifier = modifier.fillMaxSize()) {
        val useRail = maxWidth >= 600.dp

        Box(modifier = Modifier.fillMaxSize()) {
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .imePadding(),
            ) {
                if (useRail) {
                    NavigationRail(
                        containerColor = colors.dockBackground,
                        contentColor = colors.ink,
                        modifier = Modifier.fillMaxHeight(),
                    ) {
                        Spacer(modifier = Modifier.height(18.dp))
                        dockTabs.forEach { tab ->
                            val selected = activeTab == tab.id
                            NavigationRailItem(
                                selected = selected,
                                onClick = { activeTab = tab.id },
                                icon = {
                                    Icon(
                                        imageVector = if (selected) tab.selectedIcon else tab.unselectedIcon,
                                        contentDescription = tab.label,
                                    )
                                },
                                label = { Text(tab.label) },
                                colors = NavigationRailItemDefaults.colors(
                                    selectedIconColor = colors.accentHighlight,
                                    selectedTextColor = colors.accentHighlight,
                                    indicatorColor = colors.accentSoft,
                                    unselectedIconColor = colors.muted,
                                    unselectedTextColor = colors.muted,
                                ),
                                modifier = Modifier.testTag("workspace_rail_${tab.id.name.lowercase()}"),
                            )
                        }
                    }
                }

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight(),
                    contentAlignment = Alignment.TopCenter,
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .widthIn(max = 620.dp)
                            .verticalScroll(rememberScrollState())
                            .padding(
                                start = 22.dp,
                                end = 22.dp,
                                top = 12.dp,
                                bottom = if (useRail) 28.dp else 108.dp,
                            ),
                    ) {
                        WorkspaceHeaderBar(
                            state = state,
                            onRefresh = onRefresh,
                        )
                        Spacer(modifier = Modifier.height(14.dp))

                        AnimatedContent(
                            targetState = activeTab,
                            transitionSpec = {
                                (fadeIn(tween(280, easing = TabEase)) + slideInVertically(
                                    animationSpec = tween(300, easing = TabEase),
                                    initialOffsetY = { it / 24 },
                                )).togetherWith(fadeOut(tween(150)))
                            },
                            label = "workspace_tab_switch",
                        ) { tab ->
                            Column(modifier = Modifier.fillMaxWidth()) {
                                when (tab) {
                                    WorkspaceTab.HUB -> HubTabContent(
                                        state = state,
                                        notesCount = workspaceState.notes.size,
                                        onLogoTapBurst = onLogoTapBurst,
                                        onOpenStudio = { activeTab = WorkspaceTab.STUDIO },
                                        onOpenCircle = { activeTab = WorkspaceTab.CIRCLE },
                                        onOpenWeb = { url ->
                                            runCatching {
                                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                                            }
                                        },
                                    )

                                    WorkspaceTab.STUDIO -> StudioTabContent(
                                        workspaceState = workspaceState,
                                        onNoteTitleChange = onNoteTitleChange,
                                        onNoteBodyChange = onNoteBodyChange,
                                        onCreateNote = onCreateNote,
                                        onDeleteNote = onDeleteNote,
                                        onAnalyzeInputChange = onAnalyzeInputChange,
                                        onAnalyzeBrief = onAnalyzeBrief,
                                    )

                                    WorkspaceTab.CIRCLE -> CircleTabContent(
                                        state = state,
                                        workspaceState = workspaceState,
                                        onMedalClick = { selectedMedal = it },
                                        onRevealInvite = onRevealInvite,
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
                                        onRelayInputChange = onRelayInputChange,
                                        onSendRelay = onSendRelay,
                                        onRefreshRelay = onRefreshRelay,
                                    )

                                    WorkspaceTab.DOSSIER -> DossierTabContent(
                                        state = state,
                                        isMutating = isMutating,
                                        onOpenChannel = {
                                            TelegramConnector.openTelegramUrl(context, state.channelUrl, onShowMessage)
                                        },
                                        onRunAdminSelfTest = onRunAdminSelfTest,
                                        onSignOut = onSignOut,
                                        onRequestOptOut = { showOptOutConfirm = true },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (!useRail) {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(108.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    colors = listOf(
                                        Color.Transparent,
                                        colors.canvas.copy(alpha = 0.72f),
                                        colors.canvas.copy(alpha = 0.94f),
                                    ),
                                ),
                            ),
                    )
                    FloatingLiquidGlassDock(
                        tabs = dockTabs,
                        selected = activeTab,
                        onSelect = { activeTab = it },
                        modifier = Modifier.align(Alignment.BottomCenter),
                    )
                }
            }
        }
    }

    selectedMedal?.let { medal ->
        MedalInspectorSheet(medal = medal, onDismiss = { selectedMedal = null })
    }

    if (showOptOutConfirm) {
        AlertDialog(
            onDismissRequest = { showOptOutConfirm = false },
            containerColor = colors.surface,
            titleContentColor = colors.ink,
            textContentColor = colors.textSecondary,
            title = { Text("پاک‌سازی کامل پرونده؟") },
            text = { Text("تمامی داده‌های پرونده شما از سامانه حذف خواهند شد و نیاز به ورود دوباره خواهید داشت.") },
            confirmButton = {
                Button(
                    onClick = {
                        showOptOutConfirm = false
                        onOptOut()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.bad, contentColor = colors.onAccent),
                    modifier = Modifier.testTag("confirm_opt_out_button"),
                ) {
                    Text("حذف کامل")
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
private fun WorkspaceHeaderBar(
    state: WaitlistState,
    onRefresh: () -> Unit,
) {
    val colors = CasperTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column {
            MonoMetaLabel(
                text = if (state.isAdmin) "کاسپیر · پنل مدیریت" else "کاسپیر · فضای اصلی",
                color = colors.accentHighlight,
            )
            Text(
                text = if (state.releaseMode == "open_to_admitted") "انتشار باز" else "نسخه منتخب",
                style = MaterialTheme.typography.labelSmall,
                color = colors.muted,
            )
        }

        IconButton(
            onClick = onRefresh,
            modifier = Modifier
                .size(48.dp)
                .tactilePress()
                .testTag("workspace_refresh_button"),
        ) {
            Icon(Icons.Rounded.Refresh, contentDescription = "به‌روزرسانی", tint = colors.muted)
        }
    }
}

@Composable
private fun HubTabContent(
    state: WaitlistState,
    notesCount: Int,
    onLogoTapBurst: () -> Unit,
    onOpenStudio: () -> Unit,
    onOpenCircle: () -> Unit,
    onOpenWeb: (String) -> Unit,
) {
    val colors = CasperTheme.colors
    val tehranHour = remember {
        java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("Asia/Tehran"))
            .get(java.util.Calendar.HOUR_OF_DAY)
    }
    val greeting = when (tehranHour) {
        in 5..11 -> "صبح بخیر"
        in 12..16 -> "سلام"
        in 17..20 -> "عصر بخیر"
        else -> "شب بخیر"
    }

    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = "$greeting،\n${state.name}",
                style = MaterialTheme.typography.headlineLarge.copy(
                    fontWeight = FontWeight.Bold,
                    fontSize = 27.sp,
                    lineHeight = 36.sp,
                ),
                color = colors.ink,
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = "فضای کار اصلی کاسپیر برای شما گشوده است.",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        InteractiveCasperLogo(onTapBurst = onLogoTapBurst, size = 104.dp)
    }

    Spacer(modifier = Modifier.height(18.dp))
    EditorialDivider()
    Spacer(modifier = Modifier.height(10.dp))

    HairlineMetricStrip(
        metrics = listOf(
            EditorialMetric(state.totalScore.toPersianDigits(), "امتیاز پرونده", highlight = true),
            EditorialMetric("${state.medals.count { it.unlocked }.toPersianDigits()}/${state.medals.size.toPersianDigits()}", "نشان‌ها"),
            EditorialMetric(notesCount.toPersianDigits(), "یادداشت کارپوشه"),
        ),
    )

    Spacer(modifier = Modifier.height(10.dp))
    EditorialDivider()
    Spacer(modifier = Modifier.height(22.dp))

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        LiquidGlassSurface(
            tintWarm = true,
            shapeRadius = 24.dp,
            contentPadding = 18.dp,
            modifier = Modifier
                .weight(1.12f)
                .clip(RoundedCornerShape(24.dp))
                .tactilePress()
                .clickable(onClick = onOpenStudio)
                .testTag("hub_open_studio_button"),
        ) {
            MonoMetaLabel(text = "۰۱ · کارپوشه", color = colors.accentHighlight)
            Spacer(modifier = Modifier.height(12.dp))
            Icon(Icons.Rounded.AutoAwesome, contentDescription = "کارپوشه", tint = colors.accentHighlight, modifier = Modifier.size(26.dp))
            Spacer(modifier = Modifier.height(10.dp))
            Text("کارپوشه و تحلیل", style = MaterialTheme.typography.titleMedium, color = colors.ink)
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = "یادداشت‌ها و ساختاردهی هوشمند متن",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
            )
        }

        LiquidGlassSurface(
            tintWarm = false,
            shapeRadius = 24.dp,
            contentPadding = 18.dp,
            modifier = Modifier
                .weight(0.88f)
                .clip(RoundedCornerShape(24.dp))
                .tactilePress()
                .clickable(onClick = onOpenCircle)
                .testTag("hub_open_circle_button"),
        ) {
            MonoMetaLabel(text = "۰۲ · نشان‌ها", color = colors.muted)
            Spacer(modifier = Modifier.height(12.dp))
            Icon(Icons.Rounded.WorkspacePremium, contentDescription = "نشان‌ها", tint = colors.ink, modifier = Modifier.size(26.dp))
            Spacer(modifier = Modifier.height(10.dp))
            Text("نشان‌ها و رله", style = MaterialTheme.typography.titleMedium, color = colors.ink)
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = "مدال‌ها و گفت‌وگو با تیم",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
            )
        }
    }

    Spacer(modifier = Modifier.height(22.dp))

    GalleryQuotationCallout(
        eyebrow = "معماری ماژولار",
        body = "هستهٔ نسخه اصلی آمادهٔ پذیرش ماژول‌های اختصاصی آینده است و تمام داده‌های شما بی‌وقفه با ربات و مینی‌اپ همگام می‌شود.",
        accent = colors.accent,
    )

    if (!state.appUrl.isNullOrBlank()) {
        Spacer(modifier = Modifier.height(18.dp))
        OutlinedButton(
            onClick = { onOpenWeb(state.appUrl) },
            shape = CircleShape,
            border = BorderStroke(0.8.dp, colors.accent.copy(alpha = 0.45f)),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .tactilePress()
                .testTag("workspace_download_apk_button"),
        ) {
            Icon(Icons.Rounded.Download, contentDescription = "دریافت نسخه", tint = colors.accentHighlight, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(8.dp))
            Text("دریافت فایل نصب رسمی از گیت‌هاب", color = colors.accentHighlight)
        }
    }
}

@Composable
private fun StudioTabContent(
    workspaceState: WorkspaceUiState,
    onNoteTitleChange: (String) -> Unit,
    onNoteBodyChange: (String) -> Unit,
    onCreateNote: () -> Unit,
    onDeleteNote: (Long) -> Unit,
    onAnalyzeInputChange: (String) -> Unit,
    onAnalyzeBrief: () -> Unit,
) {
    val colors = CasperTheme.colors
    Text(
        text = "کارپوشه و استودیو",
        style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold),
        color = colors.ink,
    )
    Spacer(modifier = Modifier.height(4.dp))
    Text(
        text = "ایده‌ها را ساختاردهی کنید و یادداشت‌های ماندگار بسازید.",
        style = MaterialTheme.typography.bodyMedium,
        color = colors.textSecondary,
    )
    Spacer(modifier = Modifier.height(18.dp))

    LiquidGlassSurface(tintWarm = true, shapeRadius = 24.dp, contentPadding = 18.dp) {
        MonoMetaLabel(text = "تحلیلگر متن", color = colors.accentHighlight)
        Spacer(modifier = Modifier.height(6.dp))
        OutlinedTextField(
            value = workspaceState.analyzeInput,
            onValueChange = onAnalyzeInputChange,
            placeholder = { Text("مسئله، ایده یا گزارش کوتاه خود را بنویسید...", color = colors.muted.copy(alpha = 0.65f)) },
            minLines = 3,
            maxLines = 6,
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
                .testTag("studio_analyze_input"),
        )
        Spacer(modifier = Modifier.height(10.dp))
        Button(
            onClick = onAnalyzeBrief,
            enabled = !workspaceState.isAnalyzing,
            shape = CircleShape,
            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .tactilePress()
                .testTag("studio_analyze_button"),
        ) {
            if (workspaceState.isAnalyzing) {
                CircularProgressIndicator(color = colors.onAccent, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.width(8.dp))
                Text("در حال تحلیل...")
            } else {
                Text("تحلیل و ساختاردهی")
            }
        }

        if (!workspaceState.analyzeResult.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(14.dp))
            GalleryQuotationCallout(
                eyebrow = if (workspaceState.analyzeMode == "gemini") "تحلیل هوشمند" else "ساختار خلاصه",
                body = workspaceState.analyzeResult,
                accent = colors.accentHighlight,
            )
        }
    }

    Spacer(modifier = Modifier.height(22.dp))
    EditorialDivider()
    Spacer(modifier = Modifier.height(18.dp))

    MonoMetaLabel(text = "یادداشت تازه")
    Spacer(modifier = Modifier.height(6.dp))
    OutlinedTextField(
        value = workspaceState.noteTitleInput,
        onValueChange = onNoteTitleChange,
        placeholder = { Text("عنوان یادداشت", color = colors.muted.copy(alpha = 0.65f)) },
        singleLine = true,
        shape = RoundedCornerShape(14.dp),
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
            .testTag("note_title_input"),
    )
    Spacer(modifier = Modifier.height(8.dp))
    OutlinedTextField(
        value = workspaceState.noteBodyInput,
        onValueChange = onNoteBodyChange,
        placeholder = { Text("شرح، تصمیم یا گام‌های اجرایی...", color = colors.muted.copy(alpha = 0.65f)) },
        minLines = 3,
        maxLines = 6,
        shape = RoundedCornerShape(14.dp),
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
            .testTag("note_body_input"),
    )
    Spacer(modifier = Modifier.height(10.dp))
    Button(
        onClick = onCreateNote,
        enabled = !workspaceState.isSavingNote,
        shape = CircleShape,
        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .tactilePress()
            .testTag("save_note_button"),
    ) {
        Icon(Icons.Rounded.Add, contentDescription = "ذخیره", modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(if (workspaceState.isSavingNote) "در حال ذخیره..." else "ثبت در کارپوشه")
    }

    Spacer(modifier = Modifier.height(22.dp))
    if (workspaceState.isLoadingNotes) {
        Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = colors.accent)
        }
    } else if (workspaceState.notes.isEmpty()) {
        Text(
            text = "یادداشتی در آرشیو نیست.",
            style = MaterialTheme.typography.bodySmall,
            color = colors.muted,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
    } else {
        workspaceState.notes.forEach { note ->
            EditorialDivider()
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 12.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = note.title,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        color = colors.ink,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = note.body,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary,
                    )
                }
                IconButton(
                    onClick = { onDeleteNote(note.id) },
                    modifier = Modifier.size(48.dp),
                ) {
                    Icon(Icons.Rounded.DeleteOutline, contentDescription = "حذف", tint = colors.bad)
                }
            }
        }
    }
}

@Composable
private fun CircleTabContent(
    state: WaitlistState,
    workspaceState: WorkspaceUiState,
    onMedalClick: (MedalInfo) -> Unit,
    onRevealInvite: () -> Unit,
    onCopyInvite: (String) -> Unit,
    onShareInvite: (WaitlistState) -> Unit,
    onRelayInputChange: (String) -> Unit,
    onSendRelay: () -> Unit,
    onRefreshRelay: () -> Unit,
) {
    val colors = CasperTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column {
            MonoMetaLabel(text = "مدال‌های فلزی")
            Text("نشان‌ها و رله", style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold), color = colors.ink)
        }
        EditorialStatusPill(label = "${state.medals.count { it.unlocked }.toPersianDigits()} از ${state.medals.size.toPersianDigits()}")
    }
    Spacer(modifier = Modifier.height(14.dp))
    state.medals.chunked(3).forEachIndexed { rIdx, row ->
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            row.forEachIndexed { cIdx, medal ->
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
        if (rIdx == 0) Spacer(modifier = Modifier.height(10.dp))
    }

    Spacer(modifier = Modifier.height(22.dp))
    EditorialDivider()
    Spacer(modifier = Modifier.height(18.dp))

    MonoMetaLabel(text = state.inviteCode, color = colors.accentHighlight)
    Spacer(modifier = Modifier.height(4.dp))
    Text("کلید دعوت اختصاصی", style = MaterialTheme.typography.titleLarge, color = colors.ink)
    Spacer(modifier = Modifier.height(10.dp))
    if (!state.inviteRevealed) {
        Button(
            onClick = onRevealInvite,
            shape = CircleShape,
            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .tactilePress()
                .testTag("circle_reveal_invite_button"),
        ) {
            Text("گشودن کلید دعوت")
        }
    } else {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
                onClick = { onCopyInvite("${state.inviteCode}\n${state.inviteLink.orEmpty()}".trim()) },
                shape = CircleShape,
                border = BorderStroke(0.8.dp, colors.hairline),
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp)
                    .tactilePress(),
            ) {
                Icon(Icons.Rounded.ContentCopy, contentDescription = "کپی", tint = colors.ink, modifier = Modifier.size(17.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text("کپی کلید", color = colors.ink)
            }
            Button(
                onClick = { onShareInvite(state) },
                shape = CircleShape,
                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp)
                    .tactilePress(),
            ) {
                Icon(Icons.Rounded.Share, contentDescription = "اشتراک", modifier = Modifier.size(17.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text("ارسال دعوت")
            }
        }
    }

    Spacer(modifier = Modifier.height(22.dp))
    DirectRelayCard(
        messages = workspaceState.relayMessages,
        relayInput = workspaceState.relayInput,
        isLoading = workspaceState.isLoadingRelay,
        isSending = workspaceState.isSendingRelay,
        onRelayInputChange = onRelayInputChange,
        onSendRelay = onSendRelay,
        onRefreshRelay = onRefreshRelay,
    )
}

@Composable
private fun DossierTabContent(
    state: WaitlistState,
    isMutating: Boolean,
    onOpenChannel: () -> Unit,
    onRunAdminSelfTest: () -> Unit,
    onSignOut: () -> Unit,
    onRequestOptOut: () -> Unit,
) {
    val colors = CasperTheme.colors
    MonoMetaLabel(text = "پرونده · شناسه ${state.telegramUserId}", color = colors.accentHighlight)
    Spacer(modifier = Modifier.height(4.dp))
    Text("پرونده و هویت", style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold), color = colors.ink)
    Spacer(modifier = Modifier.height(16.dp))

    if (!state.policySignature.isNullOrBlank()) {
        DossierEntry("امضای دیجیتال منشور (${state.policyVersion ?: state.policyRequiredVersion})", state.policySignature)
    }
    DossierEntry("هدف اعلام‌شده", state.screeningAnswers.goal)
    DossierEntry("انگیزه", state.screeningAnswers.motivation)
    DossierEntry("شواهد و سابقه", state.screeningAnswers.evidence)
    DossierEntry("تعهد اجرایی", state.screeningAnswers.commitment)
    if (!state.aiSummary.isNullOrBlank()) {
        DossierEntry("تحلیل سیستمی (${state.totalScore.toPersianDigits()}/۱۰۰)", state.aiSummary)
    }

    Spacer(modifier = Modifier.height(18.dp))
    OutlinedButton(
        onClick = onOpenChannel,
        shape = CircleShape,
        border = BorderStroke(0.8.dp, colors.hairline),
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .tactilePress(),
    ) {
        Icon(Icons.Rounded.OpenInBrowser, contentDescription = "کانال", tint = colors.textSecondary, modifier = Modifier.size(17.dp))
        Spacer(modifier = Modifier.width(8.dp))
        Text("کانال رسمی کاسپیر (${state.channelHandle})", color = colors.textSecondary)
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
                .testTag("workspace_admin_selftest_button"),
        ) {
            Icon(Icons.Rounded.RestartAlt, contentDescription = "تست ادمین", modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(8.dp))
            Text("بازنشانی آزمایشی ادمین (تست از گام اول)")
        }
    }

    Spacer(modifier = Modifier.height(12.dp))
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        OutlinedButton(
            onClick = onSignOut,
            shape = CircleShape,
            border = BorderStroke(0.8.dp, colors.hairline),
            modifier = Modifier
                .weight(1f)
                .height(48.dp)
                .tactilePress()
                .testTag("workspace_signout_button"),
        ) {
            Icon(Icons.AutoMirrored.Rounded.Logout, contentDescription = "خروج", tint = colors.ink, modifier = Modifier.size(17.dp))
            Spacer(modifier = Modifier.width(6.dp))
            Text("خروج از حساب", color = colors.ink)
        }
        TextButton(
            onClick = onRequestOptOut,
            enabled = !isMutating,
            modifier = Modifier
                .weight(1f)
                .height(48.dp)
                .testTag("workspace_optout_button"),
        ) {
            Icon(Icons.Rounded.DeleteOutline, contentDescription = "حذف", tint = colors.bad, modifier = Modifier.size(17.dp))
            Spacer(modifier = Modifier.width(6.dp))
            Text("حذف پرونده", color = colors.bad)
        }
    }
}

@Composable
private fun DossierEntry(label: String, value: String) {
    if (value.isBlank()) return
    val colors = CasperTheme.colors
    Column(modifier = Modifier.padding(vertical = 8.dp)) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = colors.accentHighlight,
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
        )
        Spacer(modifier = Modifier.height(10.dp))
        EditorialDivider()
    }
}
