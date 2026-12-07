package com.caspier.app.ui.screens

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.MenuBook
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.BookmarkAdded
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Phone
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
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
import com.caspier.app.ui.components.CosmicCard
import com.caspier.app.ui.components.GlowPrimaryButton
import com.caspier.app.ui.components.SectionHeaderRow
import com.caspier.app.ui.components.SoftSecondaryButton
import com.caspier.app.ui.components.StatusPillBadge
import com.caspier.app.ui.theme.CaspierAccent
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
import com.caspier.app.ui.theme.formatFaPercent
import com.caspier.app.ui.theme.toPersianDigits
import com.caspier.app.viewmodel.CaspierUiState

@Composable
fun TutorAndVoiceTab(
    state: CaspierUiState,
    onSwitchMode: (String) -> Unit,
    onInputChange: (String) -> Unit,
    onSendText: (String?, Boolean) -> Unit,
    onPickPhotoClick: () -> Unit,
    onMicTap: () -> Unit,
    onCancelRecording: () -> Unit,
    onStopAudioPlayback: () -> Unit,
    onDialEmergency: (String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        // Mode switcher + voice playback pill
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            listOf(
                "socratic" to "معلم سقراطی",
                "counsel" to "مشاور مطالعه",
            ).forEach { (id, title) ->
                val active = state.tutorMode == id
                Surface(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(12.dp))
                        .clickable { onSwitchMode(id) },
                    shape = RoundedCornerShape(12.dp),
                    color = if (active) CaspierAccent else CaspierBgElevated,
                    border = BorderStroke(1.dp, if (active) CaspierAccent else CaspierBorder),
                ) {
                    Text(
                        text = title,
                        color = if (active) Color.White else CaspierTextSecondary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(vertical = 10.dp),
                    )
                }
            }
            if (state.isPlayingTts) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = CaspierTeal.copy(alpha = 0.2f),
                    border = BorderStroke(1.dp, CaspierTeal),
                    modifier = Modifier.clickable(onClick = onStopAudioPlayback),
                ) {
                    Text(
                        text = "توقف صدا",
                        color = CaspierTeal,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 10.dp),
                    )
                }
            }
        }

        // Crisis support cards if triggered
        if (state.tutorCrisisLines.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                state.tutorCrisisLines.forEach { (name, num) ->
                    Surface(
                        modifier = Modifier
                            .weight(1f)
                            .clickable { onDialEmergency(CaspierApiClientTel(num)) },
                        shape = RoundedCornerShape(12.dp),
                        color = CaspierDanger.copy(alpha = 0.16f),
                        border = BorderStroke(1.dp, CaspierDanger.copy(alpha = 0.5f)),
                    ) {
                        Column(
                            modifier = Modifier.padding(8.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Icon(Icons.Rounded.Phone, contentDescription = null, tint = CaspierDanger, modifier = Modifier.size(16.dp))
                            Text(name, color = CaspierTextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            Text(num, color = CaspierDanger, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                }
            }
            Spacer(modifier = Modifier.height(6.dp))
        }

        // Chat transcript
        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(state.tutorMessages, key = { it.id }) { msg ->
                val isUser = msg.role == "user"
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = if (isUser) CaspierAccent.copy(alpha = 0.24f) else CaspierBgElevated,
                    border = BorderStroke(
                        1.dp,
                        when {
                            msg.isCrisis -> CaspierDanger
                            isUser -> CaspierAccent.copy(alpha = 0.55f)
                            else -> CaspierBorder
                        },
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(14.dp)) {
                        Text(
                            text = if (isUser) "شما" else "کاسپیر",
                            color = if (isUser) CaspierVioletSoft else CaspierTeal,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = msg.text,
                            color = CaspierTextPrimary,
                            fontSize = 14.sp,
                            lineHeight = 22.sp,
                        )
                        if (msg.sources.isNotEmpty()) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = "منابع درسی: ${msg.sources.joinToString(" · ")}",
                                color = CaspierTeal,
                                fontSize = 11.5.sp,
                            )
                        }
                        if (msg.actions.isNotEmpty()) {
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                msg.actions.take(2).forEach { act ->
                                    Surface(
                                        shape = RoundedCornerShape(999.dp),
                                        color = CaspierAccent.copy(alpha = 0.16f),
                                        border = BorderStroke(1.dp, CaspierAccent.copy(alpha = 0.4f)),
                                        modifier = Modifier.clickable {
                                            onSendText(act, act.contains("فقط جواب"))
                                        },
                                    ) {
                                        Text(
                                            text = act,
                                            color = CaspierVioletSoft,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Live Voice Recording Strip
        if (state.isVoiceRecording) {
            val orbSize by animateDpAsState(
                targetValue = (38 + (state.voiceAmplitude * 24).toInt()).dp,
                label = "voiceOrb",
            )
            Surface(
                color = CaspierAccent.copy(alpha = 0.18f),
                border = BorderStroke(1.dp, CaspierAccent),
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 6.dp),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    IconButton(onClick = onCancelRecording) {
                        Icon(Icons.Rounded.Close, contentDescription = "لغو", tint = CaspierDanger)
                    }
                    Text(
                        text = "در حال گوش دادن... صحبت کنید",
                        color = CaspierTextPrimary,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Surface(
                        shape = CircleShape,
                        color = CaspierDanger,
                        modifier = Modifier
                            .size(orbSize)
                            .clip(CircleShape)
                            .clickable(onClick = onMicTap),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.Stop, contentDescription = "ارسال صدا", tint = Color.White)
                        }
                    }
                }
            }
        }

        // Bottom Input Bar: Photo Picker + Mic + Text + Send
        Surface(
            color = CaspierSurface,
            border = BorderStroke(1.dp, CaspierBorder),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                IconButton(onClick = onPickPhotoClick, enabled = !state.isMutating) {
                    Icon(
                        imageVector = Icons.Rounded.PhotoCamera,
                        contentDescription = "ارسال عکس سؤال",
                        tint = CaspierVioletSoft,
                    )
                }
                IconButton(onClick = onMicTap, enabled = !state.isMutating) {
                    Icon(
                        imageVector = if (state.isVoiceRecording) Icons.Rounded.Stop else Icons.Rounded.Mic,
                        contentDescription = "پرسش صوتی",
                        tint = if (state.isVoiceRecording) CaspierDanger else CaspierTeal,
                    )
                }
                OutlinedTextField(
                    value = state.tutorInput,
                    onValueChange = onInputChange,
                    placeholder = { Text("سؤال درسی یا مشاوره‌ای بپرس...", color = CaspierTextMuted, fontSize = 13.sp) },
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
                        .size(44.dp)
                        .clip(CircleShape)
                        .clickable(enabled = !state.isMutating && state.tutorInput.isNotBlank()) {
                            onSendText(null, false)
                        },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Rounded.Send, contentDescription = "ارسال", tint = Color.White, modifier = Modifier.size(19.dp))
                    }
                }
            }
        }
    }
}

private fun CaspierApiClientTel(num: String): String {
    val clean = num.replace("۰", "0").replace("۱", "1").replace("۲", "2")
        .replace("۳", "3").replace("۴", "4").replace("۵", "5")
        .replace("۶", "6").replace("۷", "7").replace("۸", "8").replace("۹", "9")
        .filter { it.isDigit() }
    return "tel:$clean"
}

@Composable
fun ProgressAndCurriculumTab(
    state: CaspierUiState,
    onQueryChange: (String) -> Unit,
    onSearch: () -> Unit,
    onPracticeTopic: (String) -> Unit,
) {
    val home = state.learnHome
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            CosmicCard(accentBorder = true) {
                SectionHeaderRow(
                    title = "جست‌وجو در کتاب‌های درسی ۱۴۰۵",
                    subtitle = "پیدا کردن دقیق درس، صفحه و نکات کنکوری کتاب رسمی",
                )
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = state.curriculumQuery,
                        onValueChange = onQueryChange,
                        singleLine = true,
                        placeholder = { Text("مثلاً: میتوکندری، مشتق، خازن...", color = CaspierTextMuted) },
                        leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = CaspierVioletSoft) },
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
                    SoftSecondaryButton(
                        text = "جست‌وجو",
                        onClick = onSearch,
                        enabled = !state.isMutating,
                    )
                }

                if (state.searchLessons.isNotEmpty() || state.searchPassages.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(12.dp))
                    HorizontalDivider(color = CaspierBorder)
                    Spacer(modifier = Modifier.height(8.dp))
                    (state.searchLessons + state.searchPassages).take(8).forEach { hit ->
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = CaspierBgElevated,
                            border = BorderStroke(1.dp, CaspierBorder),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 6.dp),
                        ) {
                            Column(modifier = Modifier.padding(10.dp)) {
                                Text(hit.title, color = CaspierTextPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                                if (hit.cite.isNotBlank()) {
                                    Text(hit.cite, color = CaspierTeal, fontSize = 11.5.sp, modifier = Modifier.padding(top = 2.dp))
                                }
                            }
                        }
                    }
                }
            }
        }

        item {
            CosmicCard {
                SectionHeaderRow(
                    title = "نقشهٔ تسلط بر مباحث",
                    subtitle = "درصد تسلط محاسبه‌شده بر اساس تمرین‌ها و آزمون‌های واقعی شما",
                )
                Spacer(modifier = Modifier.height(10.dp))
                if (home.masteryMap.isEmpty()) {
                    Text(
                        text = "با حل اولین چند سؤال، نمودار تسلط مباحث این‌جا ظاهر می‌شود.",
                        color = CaspierTextSecondary,
                        fontSize = 13.sp,
                    )
                } else {
                    home.masteryMap.entries.sortedBy { it.value }.take(12).forEach { (topic, score) ->
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onPracticeTopic(topic) }
                                .padding(vertical = 6.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(topic, color = CaspierTextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                Text(formatFaPercent(score), color = CaspierVioletSoft, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            LinearProgressIndicator(
                                progress = { (score / 100f).coerceIn(0f, 1f) },
                                color = if (score < 50) CaspierWarning else if (score >= 75) CaspierSuccess else CaspierAccent,
                                trackColor = CaspierBgElevated,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(6.dp)
                                    .clip(RoundedCornerShape(999.dp)),
                            )
                        }
                    }
                }
            }
        }

        if (state.curriculumBooks.isNotEmpty()) {
            item {
                CosmicCard {
                    SectionHeaderRow(
                        title = "کتاب‌های درسی رشتهٔ شما",
                        subtitle = "${toPersianDigits(state.curriculumBooks.size.toString())} کتاب رسمی",
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    state.curriculumBooks.take(12).forEach { book ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.MenuBook,
                                contentDescription = null,
                                tint = CaspierVioletSoft,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = book.title,
                                color = CaspierTextPrimary,
                                fontSize = 13.5.sp,
                                modifier = Modifier.weight(1f),
                            )
                            StatusPillBadge(label = "پایه ${toPersianDigits(book.grade.toString())}", color = CaspierTeal)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ProfileAndSettingsTab(
    state: CaspierUiState,
    onSaveProfile: (Int, String, String, String) -> Unit,
    onMemoryDraftChange: (String) -> Unit,
    onAddMemory: () -> Unit,
    onDeleteMemory: (String) -> Unit,
    onNoteTitleChange: (String) -> Unit,
    onNoteBodyChange: (String) -> Unit,
    onSaveNote: () -> Unit,
    onDeleteNote: (Long) -> Unit,
    onRelayDraftChange: (String) -> Unit,
    onSendRelay: () -> Unit,
    onRefreshRelay: () -> Unit,
    onRevealInvite: () -> Unit,
    onOpenUrl: (String) -> Unit,
    onShareText: (String) -> Unit,
    onSignOut: () -> Unit,
    onOptOut: () -> Unit,
    onToast: (String) -> Unit,
) {
    val prof = state.studentProfile
    val wl = state.waitlist
    val clipboard = LocalClipboardManager.current
    var grade by remember(prof.grade) { mutableIntStateOf(prof.grade ?: 12) }
    var stream by remember(prof.stream) { mutableStateOf(prof.stream ?: "tajrobi") }
    var target by remember(prof.target) { mutableStateOf(prof.target ?: "konkur") }
    var style by remember(prof.style) { mutableStateOf(prof.style) }
    var showOptOutDialog by remember { mutableStateOf(false) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Student Profile & Preferences
        item {
            CosmicCard(accentBorder = true) {
                SectionHeaderRow(
                    title = "پروندهٔ تحصیلی من",
                    subtitle = prof.label.ifBlank { "پایه، رشته و سبک توضیح معلم را تنظیم کنید" },
                )
                Spacer(modifier = Modifier.height(10.dp))
                Text("پایه تحصیلی:", color = CaspierTextSecondary, fontSize = 12.5.sp)
                Spacer(modifier = Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(10 to "دهم", 11 to "یازدهم", 12 to "دوازدهم", 13 to "فارغ‌التحصیل").forEach { (g, t) ->
                        ChoiceChip(label = t, selected = grade == g, onClick = { grade = g }, modifier = Modifier.weight(1f))
                    }
                }
                Spacer(modifier = Modifier.height(10.dp))
                Text("رشته:", color = CaspierTextSecondary, fontSize = 12.5.sp)
                Spacer(modifier = Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("tajrobi" to "تجربی", "riazi" to "ریاضی", "ensani" to "انسانی").forEach { (id, t) ->
                        ChoiceChip(label = t, selected = stream == id, onClick = { stream = id }, modifier = Modifier.weight(1f))
                    }
                }
                Spacer(modifier = Modifier.height(10.dp))
                Text("سبک توضیح معلم هوشمند:", color = CaspierTextSecondary, fontSize = 12.5.sp)
                Spacer(modifier = Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("simple" to "ساده", "normal" to "متعادل", "deep" to "عمیق").forEach { (id, t) ->
                        ChoiceChip(label = t, selected = style == id, onClick = { style = id }, modifier = Modifier.weight(1f))
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
                GlowPrimaryButton(
                    text = "ذخیرهٔ مشخصات تحصیلی",
                    onClick = { onSaveProfile(grade, stream, target, style) },
                    loading = state.isMutating,
                )
            }
        }

        // Premium / Quota card (links externally to Telegram bot)
        item {
            val prem = state.premiumStatus
            CosmicCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.Star, contentDescription = null, tint = CaspierWarning)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = if (prem.active) "اشتراک ویژه فعال است" else "وضعیت سرویس و سهمیهٔ روزانه",
                            color = CaspierTextPrimary,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                    StatusPillBadge(
                        label = if (prem.active) "پرمیوم" else "استاندارد",
                        color = if (prem.active) CaspierSuccess else CaspierVioletSoft,
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = "سهمیه روزانه: ${toPersianDigits(prem.dailyChatLimit.toString())} پیام هوشمند · ${toPersianDigits(prem.dailyVoiceLimit.toString())} مکالمه صوتی",
                    color = CaspierTextSecondary,
                    fontSize = 12.5.sp,
                )
                if (!prem.active) {
                    Spacer(modifier = Modifier.height(10.dp))
                    SoftSecondaryButton(
                        text = "مدیریت و ارتقا در ربات تلگرام",
                        onClick = { onOpenUrl("https://t.me/${state.botUsername}") },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }

        // AI Memory Management
        item {
            CosmicCard {
                SectionHeaderRow(
                    title = "حافظهٔ یادگیری کاسپیر دربارهٔ شما",
                    subtitle = "نکاتی که خودتان اضافه می‌کنید یا معلم از گفت‌وگو یاد می‌گیرد",
                )
                Spacer(modifier = Modifier.height(8.dp))
                prof.memory.forEach { m ->
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = CaspierBgElevated,
                        border = BorderStroke(1.dp, CaspierBorder),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 6.dp),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.BookmarkAdded, contentDescription = null, tint = CaspierTeal, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(m.text, color = CaspierTextPrimary, fontSize = 13.sp, modifier = Modifier.weight(1f))
                            IconButton(onClick = { onDeleteMemory(m.id) }, modifier = Modifier.size(28.dp)) {
                                Icon(Icons.Rounded.DeleteOutline, contentDescription = "حذف", tint = CaspierDanger, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = state.memoryDraft,
                        onValueChange = onMemoryDraftChange,
                        singleLine = true,
                        placeholder = { Text("مثلاً: عصرها بازده بهتری دارم...", color = CaspierTextMuted) },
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
                    SoftSecondaryButton(text = "ثبت", onClick = onAddMemory, enabled = !state.isMutating)
                }
            }
        }

        // Member Notes Studio
        item {
            CosmicCard {
                SectionHeaderRow(
                    title = "دفترچه و تحلیل یادداشت‌ها",
                    subtitle = "ثبت خلاصه درس یا نکات کلیدی همراه با تحلیل هوشمند",
                )
                Spacer(modifier = Modifier.height(8.dp))
                OutlinedTextField(
                    value = state.noteTitleDraft,
                    onValueChange = onNoteTitleChange,
                    singleLine = true,
                    placeholder = { Text("عنوان یادداشت", color = CaspierTextMuted) },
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
                Spacer(modifier = Modifier.height(8.dp))
                OutlinedTextField(
                    value = state.noteBodyDraft,
                    onValueChange = onNoteBodyChange,
                    minLines = 3,
                    maxLines = 5,
                    placeholder = { Text("متن نکته یا خلاصه...", color = CaspierTextMuted) },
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
                Spacer(modifier = Modifier.height(8.dp))
                GlowPrimaryButton(
                    text = "تحلیل و ذخیرهٔ یادداشت",
                    onClick = onSaveNote,
                    loading = state.isMutating,
                )
                if (state.workspaceNotes.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(10.dp))
                    state.workspaceNotes.take(6).forEach { note ->
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = CaspierBgElevated,
                            border = BorderStroke(1.dp, CaspierBorder),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 8.dp),
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(note.title, color = CaspierTextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                                    IconButton(onClick = { onDeleteNote(note.id) }, modifier = Modifier.size(28.dp)) {
                                        Icon(Icons.Rounded.DeleteOutline, contentDescription = "حذف یادداشت", tint = CaspierDanger, modifier = Modifier.size(16.dp))
                                    }
                                }
                                Text(note.body, color = CaspierTextSecondary, fontSize = 12.5.sp, lineHeight = 19.sp)
                                if (!note.aiAnalysis.isNullOrBlank()) {
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(note.aiAnalysis, color = CaspierTeal, fontSize = 12.sp, lineHeight = 18.sp)
                                }
                            }
                        }
                    }
                }
            }
        }

        // Medals & Invite & Relay
        if (wl != null) {
            item {
                MedalsGridCard(
                    medals = wl.medals,
                    onSelectMedal = { onToast("${it.title}: ${it.hint}") },
                )
            }
            item {
                InviteCard(
                    wl = wl,
                    loading = state.isMutating,
                    onReveal = onRevealInvite,
                    onCopy = {
                        clipboard.setText(AnnotatedString(it))
                        onToast("کد دعوت کپی شد.")
                    },
                    onShare = onShareText,
                )
            }
        }

        item {
            DirectRelaySection(
                messages = state.relayMessages,
                draft = state.relayDraft,
                loading = state.isMutating,
                onDraftChange = onRelayDraftChange,
                onSend = onSendRelay,
                onRefresh = onRefreshRelay,
            )
        }

        // Account Exit Actions
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                SoftSecondaryButton(
                    text = "خروج از حساب",
                    onClick = onSignOut,
                    modifier = Modifier.weight(1f),
                )
                SoftSecondaryButton(
                    text = "حذف دائمی پرونده",
                    onClick = { showOptOutDialog = true },
                    borderColor = CaspierDanger.copy(alpha = 0.55f),
                    textColor = CaspierDanger,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(modifier = Modifier.height(16.dp))
        }
    }

    if (showOptOutDialog) {
        AlertDialog(
            onDismissRequest = { showOptOutDialog = false },
            containerColor = CaspierSurface,
            title = { Text("حذف پرونده", color = CaspierTextPrimary, fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    "آیا مطمئن هستید که می‌خواهید پرونده و تمام اطلاعات خود را به صورت دائمی پاک کنید؟",
                    color = CaspierTextSecondary,
                    fontSize = 13.5.sp,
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
private fun ChoiceChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(12.dp),
        color = if (selected) CaspierAccent.copy(alpha = 0.24f) else CaspierBgElevated,
        border = BorderStroke(1.dp, if (selected) CaspierAccent else CaspierBorder),
    ) {
        Text(
            text = label,
            color = if (selected) CaspierVioletSoft else CaspierTextSecondary,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(vertical = 9.dp, horizontal = 4.dp),
        )
    }
}
