package com.caspier.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.LocalFireDepartment
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material.icons.rounded.Replay
import androidx.compose.material.icons.rounded.Timer
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.caspier.app.model.PracticeQuestion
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
import com.caspier.app.ui.theme.CaspierTeal
import com.caspier.app.ui.theme.CaspierTextMuted
import com.caspier.app.ui.theme.CaspierTextPrimary
import com.caspier.app.ui.theme.CaspierTextSecondary
import com.caspier.app.ui.theme.CaspierVioletSoft
import com.caspier.app.ui.theme.CaspierWarning
import com.caspier.app.ui.theme.formatFaNumber
import com.caspier.app.ui.theme.formatFaPercent
import com.caspier.app.ui.theme.toPersianDigits
import com.caspier.app.viewmodel.CaspierUiState
import com.caspier.app.viewmodel.MainTab
import com.caspier.app.viewmodel.PracticeMode

@Composable
fun HomeDashboardTab(
    state: CaspierUiState,
    onRefreshHome: () -> Unit,
    onAdjustDailyGoal: (Int) -> Unit,
    onSelectFocusPreset: (Int) -> Unit,
    onToggleFocusTimer: () -> Unit,
    onResetFocusTimer: () -> Unit,
    onStartWeakTopic: (String) -> Unit,
    onOpenPractice: () -> Unit,
    onOpenTutor: () -> Unit,
) {
    val home = state.learnHome
    val displayName = home.name.ifBlank { state.waitlist?.name ?: "داوطلب" }
    val goalProgress = (home.studyMinutes.toFloat() / state.dailyGoalMinutes.toFloat()).coerceIn(0f, 1f)

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Hero Greeting & Metrics
        item {
            CosmicCard(accentBorder = true) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "سلام، $displayName",
                            color = CaspierTextPrimary,
                            fontSize = 20.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Text(
                            text = state.studentProfile.label.ifBlank { home.subject },
                            color = CaspierVioletSoft,
                            fontSize = 12.5.sp,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                    if (home.daysToExam != null) {
                        StatusPillBadge(
                            label = "${formatFaNumber(home.daysToExam)} روز تا آزمون",
                            color = CaspierTeal,
                        )
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    MetricBox(
                        icon = "🔥",
                        label = "پیوستگی",
                        value = "${toPersianDigits(home.streakCurrent.toString())} روز",
                    )
                    MetricBox(
                        icon = "🎯",
                        label = "دقت کل",
                        value = formatFaPercent(home.accuracy),
                    )
                    MetricBox(
                        icon = "⚡",
                        label = "تلاش ثبت‌شده",
                        value = formatFaNumber(home.attempts),
                    )
                }
            }
        }

        // Daily Study Goal & Native Pomodoro Focus Timer
        item {
            CosmicCard {
                SectionHeaderRow(
                    title = "تایمر تمرکز و هدف امروز",
                    subtitle = "مطالعهٔ ثبت‌شده: ${formatFaNumber(home.studyMinutes)} از ${formatFaNumber(state.dailyGoalMinutes)} دقیقه",
                    trailing = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconButton(onClick = { onAdjustDailyGoal(-15) }, modifier = Modifier.size(32.dp)) {
                                Icon(Icons.Rounded.Remove, contentDescription = "کاهش هدف", tint = CaspierTextSecondary)
                            }
                            IconButton(onClick = { onAdjustDailyGoal(15) }, modifier = Modifier.size(32.dp)) {
                                Icon(Icons.Rounded.Add, contentDescription = "افزایش هدف", tint = CaspierVioletSoft)
                            }
                        }
                    },
                )
                Spacer(modifier = Modifier.height(8.dp))
                LinearProgressIndicator(
                    progress = { goalProgress },
                    color = CaspierTeal,
                    trackColor = CaspierBgElevated,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(7.dp)
                        .clip(RoundedCornerShape(999.dp)),
                )

                Spacer(modifier = Modifier.height(14.dp))
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = CaspierBgElevated,
                    border = BorderStroke(1.dp, CaspierBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        val mm = state.focusSecondsLeft / 60
                        val ss = state.focusSecondsLeft % 60
                        Text(
                            text = "${toPersianDigits(mm.toString().padStart(2, '0'))}:${toPersianDigits(ss.toString().padStart(2, '0'))}",
                            color = if (state.focusRunning) CaspierTeal else CaspierTextPrimary,
                            fontSize = 36.sp,
                            fontWeight = FontWeight.ExtraBold,
                            letterSpacing = 2.sp,
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf(25, 45, 60).forEach { preset ->
                                val active = state.focusPresetMinutes == preset
                                Surface(
                                    shape = RoundedCornerShape(999.dp),
                                    color = if (active) CaspierAccent.copy(alpha = 0.22f) else Color.Transparent,
                                    border = BorderStroke(1.dp, if (active) CaspierAccent else CaspierBorder),
                                    modifier = Modifier.clickable { onSelectFocusPreset(preset) },
                                ) {
                                    Text(
                                        text = "${toPersianDigits(preset.toString())} دقیقه",
                                        color = if (active) CaspierVioletSoft else CaspierTextSecondary,
                                        fontSize = 12.sp,
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(12.dp))
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            SoftSecondaryButton(
                                text = "بازنشانی",
                                onClick = onResetFocusTimer,
                                modifier = Modifier.weight(1f),
                            )
                            GlowPrimaryButton(
                                text = if (state.focusRunning) "توقف موقت" else "شروع تمرکز",
                                onClick = onToggleFocusTimer,
                                modifier = Modifier.weight(1.4f),
                            )
                        }
                    }
                }
            }
        }

        // Next Action & AI Insight
        item {
            CosmicCard(accentBorder = true) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.AutoAwesome, contentDescription = null, tint = CaspierVioletSoft)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = home.nextAction.ifBlank { "پیشنهاد هوشمند امروز" },
                        color = CaspierTextPrimary,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                if (home.insight.isNotBlank()) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = home.insight,
                        color = CaspierTextSecondary,
                        fontSize = 13.5.sp,
                        lineHeight = 21.sp,
                    )
                }
                Spacer(modifier = Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    GlowPrimaryButton(
                        text = "شروع تمرین هدفمند",
                        onClick = {
                            val weakest = home.weakTopics.firstOrNull()?.topic
                            if (weakest != null) onStartWeakTopic(weakest) else onOpenPractice()
                        },
                        modifier = Modifier.weight(1.2f),
                    )
                    SoftSecondaryButton(
                        text = "پرسش از معلم AI",
                        onClick = onOpenTutor,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        // Weakest Topics Quick Jump
        if (home.weakTopics.isNotEmpty()) {
            item {
                CosmicCard {
                    SectionHeaderRow(
                        title = "اولویت‌های تقویتی شما",
                        subtitle = "لمس هر مبحث، تمرین هوشمند همان فصل را باز می‌کند",
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    home.weakTopics.forEach { w ->
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = CaspierBgElevated,
                            border = BorderStroke(1.dp, CaspierBorder),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 8.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .clickable { onStartWeakTopic(w.topic) },
                        ) {
                            Row(
                                modifier = Modifier.padding(12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = w.topic,
                                    color = CaspierTextPrimary,
                                    fontSize = 13.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.weight(1f),
                                )
                                StatusPillBadge(
                                    label = "تسلط ${formatFaPercent(w.mastery)}",
                                    color = if (w.mastery < 50) CaspierWarning else CaspierTeal,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MetricBox(icon: String, label: String, value: String) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = CaspierBgElevated,
        border = BorderStroke(1.dp, CaspierBorder),
        modifier = Modifier.width(100.dp),
    ) {
        Column(
            modifier = Modifier.padding(vertical = 10.dp, horizontal = 6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(icon, fontSize = 18.sp)
            Spacer(modifier = Modifier.height(4.dp))
            Text(value, color = CaspierTextPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.Bold)
            Text(label, color = CaspierTextSecondary, fontSize = 11.sp)
        }
    }
}

@Composable
fun PracticeAndExamTab(
    state: CaspierUiState,
    onSelectMode: (PracticeMode) -> Unit,
    onSelectSubjectFilter: (String?) -> Unit,
    onLoadNextQuestion: () -> Unit,
    onPickOption: (String) -> Unit,
    onPickConfidence: (String) -> Unit,
    onSubmitAnswer: () -> Unit,
    onStartExam: (Int, Int) -> Unit,
    onSetExamIndex: (Int) -> Unit,
    onAnswerExamQuestion: (String) -> Unit,
    onSubmitExam: () -> Unit,
    onClearExamResult: () -> Unit,
    onLoadMistakes: () -> Unit,
    onPracticeConcept: (String, String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        // Sub-mode switcher
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf(
                PracticeMode.ADAPTIVE to "تمرین هوشمند",
                PracticeMode.EXAM to "آزمون زمان‌دار",
                PracticeMode.MISTAKES to "آزمایشگاه اشتباه",
            ).forEach { (mode, title) ->
                val selected = state.practiceMode == mode
                Surface(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(12.dp))
                        .clickable { onSelectMode(mode) },
                    shape = RoundedCornerShape(12.dp),
                    color = if (selected) CaspierAccent else CaspierBgElevated,
                    border = BorderStroke(1.dp, if (selected) CaspierAccent else CaspierBorder),
                ) {
                    Text(
                        text = title,
                        color = if (selected) Color.White else CaspierTextSecondary,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(vertical = 10.dp),
                    )
                }
            }
        }

        when (state.practiceMode) {
            PracticeMode.ADAPTIVE -> AdaptivePracticeBody(
                state = state,
                onSelectSubjectFilter = onSelectSubjectFilter,
                onLoadNextQuestion = onLoadNextQuestion,
                onPickOption = onPickOption,
                onPickConfidence = onPickConfidence,
                onSubmitAnswer = onSubmitAnswer,
            )
            PracticeMode.EXAM -> TimedExamBody(
                state = state,
                onStartExam = onStartExam,
                onSetExamIndex = onSetExamIndex,
                onAnswerExamQuestion = onAnswerExamQuestion,
                onSubmitExam = onSubmitExam,
                onClearExamResult = onClearExamResult,
            )
            PracticeMode.MISTAKES -> MistakesLabBody(
                state = state,
                onRefresh = onLoadMistakes,
                onPracticeConcept = onPracticeConcept,
            )
        }
    }
}

@Composable
private fun AdaptivePracticeBody(
    state: CaspierUiState,
    onSelectSubjectFilter: (String?) -> Unit,
    onLoadNextQuestion: () -> Unit,
    onPickOption: (String) -> Unit,
    onPickConfidence: (String) -> Unit,
    onSubmitAnswer: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Subject filter chips
        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChipPill(
                    label = "همهٔ درس‌ها",
                    selected = state.selectedSubjectFilter == null && state.selectedTopicFilter == null,
                    onClick = { onSelectSubjectFilter(null) },
                )
                state.learnHome.subjectsMap.forEach { (key, title) ->
                    FilterChipPill(
                        label = title,
                        selected = state.selectedSubjectFilter == key,
                        onClick = { onSelectSubjectFilter(key) },
                    )
                }
            }
        }

        val q = state.currentQuestion
        if (q == null) {
            item {
                CosmicCard {
                    Text(
                        text = if (state.isMutating) "در حال انتخاب سؤال متناسب با سطح شما..." else "برای شروع تمرین آماده هستید؟",
                        color = CaspierTextPrimary,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    GlowPrimaryButton(
                        text = "دریافت سؤال هوشمند",
                        onClick = onLoadNextQuestion,
                        loading = state.isMutating,
                    )
                }
            }
        } else {
            item {
                QuestionCard(
                    question = q,
                    pickedLetter = state.selectedLetter,
                    correctLetter = state.answerFeedback?.correctLetter,
                    onPickOption = onPickOption,
                )
            }

            if (state.answerFeedback == null) {
                item {
                    CosmicCard {
                        Text(
                            text = "میزان اطمینان شما از این پاسخ:",
                            color = CaspierTextSecondary,
                            fontSize = 12.5.sp,
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            listOf(
                                "sure" to "مطمئن بودم",
                                "think" to "فکر می‌کنم",
                                "guess" to "حدس زدم",
                            ).forEach { (id, title) ->
                                val active = state.selectedConfidence == id
                                Surface(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(RoundedCornerShape(12.dp))
                                        .clickable { onPickConfidence(id) },
                                    shape = RoundedCornerShape(12.dp),
                                    color = if (active) CaspierAccent.copy(alpha = 0.22f) else CaspierBgElevated,
                                    border = BorderStroke(1.dp, if (active) CaspierAccent else CaspierBorder),
                                ) {
                                    Text(
                                        text = title,
                                        color = if (active) CaspierVioletSoft else CaspierTextSecondary,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        textAlign = TextAlign.Center,
                                        modifier = Modifier.padding(vertical = 9.dp),
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(12.dp))
                        GlowPrimaryButton(
                            text = "ثبت پاسخ و تحلیل دقیق",
                            onClick = onSubmitAnswer,
                            loading = state.isMutating,
                            enabled = state.selectedLetter != null,
                        )
                    }
                }
            } else {
                val fb = state.answerFeedback
                item {
                    CosmicCard(accentBorder = true) {
                        StatusPillBadge(
                            label = if (fb.correct) "پاسخ صحیح 🎉" else "پاسخ نیاز به بررسی دارد",
                            color = if (fb.correct) CaspierSuccess else CaspierDanger,
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        if (fb.diagnosis.isNotBlank()) {
                            Text(
                                text = "تشخیص یادگیری: ${fb.diagnosis}",
                                color = CaspierVioletSoft,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                        }
                        if (fb.reasoning.isNotBlank()) {
                            Text(
                                text = fb.reasoning,
                                color = CaspierTextPrimary,
                                fontSize = 13.5.sp,
                                lineHeight = 22.sp,
                            )
                        }
                        if (fb.whyTempting.isNotBlank()) {
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = "چرا گزینهٔ اشتباه فریبنده است: ${fb.whyTempting}",
                                color = CaspierWarning,
                                fontSize = 12.5.sp,
                                lineHeight = 20.sp,
                            )
                        }
                        if (fb.insight.isNotBlank()) {
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = fb.insight,
                                color = CaspierTextSecondary,
                                fontSize = 12.5.sp,
                                lineHeight = 20.sp,
                            )
                        }
                        if (!fb.source.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(8.dp))
                            StatusPillBadge(label = fb.source, color = CaspierTeal)
                        }
                        Spacer(modifier = Modifier.height(14.dp))
                        GlowPrimaryButton(
                            text = "سؤال بعدی",
                            onClick = onLoadNextQuestion,
                            loading = state.isMutating,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun QuestionCard(
    question: PracticeQuestion,
    pickedLetter: String?,
    correctLetter: String?,
    onPickOption: (String) -> Unit,
) {
    CosmicCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            StatusPillBadge(
                label = question.topic.ifBlank { "تمرین کنکور" },
                color = CaspierVioletSoft,
            )
            if (!question.source.isNullOrBlank()) {
                Text(
                    text = question.source,
                    color = CaspierTeal,
                    fontSize = 11.sp,
                )
            }
        }
        Spacer(modifier = Modifier.height(12.dp))
        Text(
            text = question.questionText,
            color = CaspierTextPrimary,
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium,
            lineHeight = 25.sp,
        )
        Spacer(modifier = Modifier.height(14.dp))
        question.options.forEach { opt ->
            val isPicked = pickedLetter == opt.letter
            val isCorrect = correctLetter != null && correctLetter == opt.letter
            val isWrongPicked = correctLetter != null && isPicked && !isCorrect
            val bgColor = when {
                isCorrect -> CaspierSuccess.copy(alpha = 0.16f)
                isWrongPicked -> CaspierDanger.copy(alpha = 0.16f)
                isPicked -> CaspierAccent.copy(alpha = 0.22f)
                else -> CaspierBgElevated
            }
            val borderColor = when {
                isCorrect -> CaspierSuccess
                isWrongPicked -> CaspierDanger
                isPicked -> CaspierAccent
                else -> CaspierBorder
            }
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .clickable(enabled = correctLetter == null) { onPickOption(opt.letter) },
                shape = RoundedCornerShape(14.dp),
                color = bgColor,
                border = BorderStroke(1.dp, borderColor),
            ) {
                Row(
                    modifier = Modifier.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(
                        shape = CircleShape,
                        color = if (isPicked || isCorrect) borderColor else CaspierBorder,
                        modifier = Modifier.size(28.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(
                                text = opt.letter,
                                color = Color.White,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Text(
                        text = opt.text,
                        color = CaspierTextPrimary,
                        fontSize = 14.sp,
                        lineHeight = 22.sp,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

@Composable
private fun TimedExamBody(
    state: CaspierUiState,
    onStartExam: (Int, Int) -> Unit,
    onSetExamIndex: (Int) -> Unit,
    onAnswerExamQuestion: (String) -> Unit,
    onSubmitExam: () -> Unit,
    onClearExamResult: () -> Unit,
) {
    val active = state.activeExam
    val result = state.examResult
    var countPick by remember { mutableIntStateOf(10) }
    var minutesPick by remember { mutableIntStateOf(15) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (active != null && active.questions.isNotEmpty()) {
            val idx = state.examIndex.coerceIn(0, active.questions.lastIndex)
            val currentQ = active.questions[idx]
            val mm = state.examRemainingSec / 60
            val ss = state.examRemainingSec % 60

            item {
                CosmicCard(accentBorder = true) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "سؤال ${toPersianDigits((idx + 1).toString())} از ${toPersianDigits(active.questions.size.toString())}",
                            color = CaspierTextPrimary,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        StatusPillBadge(
                            label = "⏱ ${toPersianDigits(mm.toString().padStart(2, '0'))}:${toPersianDigits(ss.toString().padStart(2, '0'))}",
                            color = if (state.examRemainingSec < 60) CaspierDanger else CaspierTeal,
                        )
                    }
                }
            }

            item {
                QuestionCard(
                    question = currentQ,
                    pickedLetter = state.examAnswers.getOrNull(idx),
                    correctLetter = null,
                    onPickOption = onAnswerExamQuestion,
                )
            }

            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SoftSecondaryButton(
                        text = "قبلی",
                        onClick = { onSetExamIndex(idx - 1) },
                        enabled = idx > 0,
                        modifier = Modifier.weight(1f),
                    )
                    if (idx < active.questions.lastIndex) {
                        GlowPrimaryButton(
                            text = "سؤال بعدی",
                            onClick = { onSetExamIndex(idx + 1) },
                            modifier = Modifier.weight(1.2f),
                        )
                    } else {
                        GlowPrimaryButton(
                            text = "ثبت و تصحیح آزمون",
                            onClick = onSubmitExam,
                            loading = state.isMutating,
                            modifier = Modifier.weight(1.3f),
                        )
                    }
                }
            }
        } else if (result != null) {
            item {
                CosmicCard(accentBorder = true) {
                    SectionHeaderRow(
                        title = "کارنامهٔ آزمون زمان‌دار",
                        subtitle = "درصد خام ${formatFaPercent(result.pct)} · تراز کنکوری (با نمره منفی) ${toPersianDigits(result.konkurPct.toString())}٪",
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceEvenly,
                    ) {
                        Text("صحیح: ${toPersianDigits(result.correct.toString())}", color = CaspierSuccess, fontWeight = FontWeight.Bold)
                        Text("غلط: ${toPersianDigits(result.wrong.toString())}", color = CaspierDanger, fontWeight = FontWeight.Bold)
                        Text("نزده: ${toPersianDigits(result.blank.toString())}", color = CaspierTextSecondary, fontWeight = FontWeight.Bold)
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                    GlowPrimaryButton(
                        text = "شروع آزمون جدید",
                        onClick = onClearExamResult,
                    )
                }
            }
            items(result.items) { it ->
                CosmicCard {
                    StatusPillBadge(
                        label = if (it.correct) "صحیح" else if (it.pickedLetter == null) "نزده" else "غلط",
                        color = if (it.correct) CaspierSuccess else if (it.pickedLetter == null) CaspierTextMuted else CaspierDanger,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(it.stem, color = CaspierTextPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = "پاسخ صحیح: ${it.correctLetter} · ${it.explanation}",
                        color = CaspierTextSecondary,
                        fontSize = 12.5.sp,
                        lineHeight = 20.sp,
                    )
                }
            }
        } else {
            item {
                CosmicCard(accentBorder = true) {
                    SectionHeaderRow(
                        title = "آزمون زمان‌دار شبیه‌ساز کنکور",
                        subtitle = "تعداد سؤال و زمان را مشخص کنید تا آزمون متناسب با نقاط ضعف شما ساخته شود",
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text("تعداد سؤال:", color = CaspierTextSecondary, fontSize = 13.sp)
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(5, 10, 20).forEach { n ->
                            FilterChipPill(
                                label = "${toPersianDigits(n.toString())} سؤال",
                                selected = countPick == n,
                                onClick = { countPick = n },
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                    Text("زمان آزمون:", color = CaspierTextSecondary, fontSize = 13.sp)
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(10, 15, 30).forEach { m ->
                            FilterChipPill(
                                label = "${toPersianDigits(m.toString())} دقیقه",
                                selected = minutesPick == m,
                                onClick = { minutesPick = m },
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(16.dp))
                    GlowPrimaryButton(
                        text = "شروع آزمون زمان‌دار",
                        onClick = { onStartExam(countPick, minutesPick) },
                        loading = state.isMutating,
                    )
                }
            }
        }
    }
}

@Composable
private fun MistakesLabBody(
    state: CaspierUiState,
    onRefresh: () -> Unit,
    onPracticeConcept: (String, String) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            SectionHeaderRow(
                title = "آزمایشگاه اشتباهات تکراری",
                subtitle = "تحلیل نقاط گیر مفهومی و تمرین هدفمند روی هر مورد",
                trailing = {
                    SoftSecondaryButton(
                        text = "به‌روزرسانی",
                        onClick = onRefresh,
                    )
                },
            )
        }
        if (state.mistakePatterns.isEmpty()) {
            item {
                CosmicCard {
                    Text(
                        text = "فعلاً الگوی اشتباه ثبت‌شده‌ای ندارید؛ با حل چند سؤال، اشتباهات پرتکرار این‌جا دسته‌بندی می‌شوند.",
                        color = CaspierTextSecondary,
                        fontSize = 13.5.sp,
                        lineHeight = 21.sp,
                    )
                }
            }
        } else {
            items(state.mistakePatterns) { m ->
                CosmicCard(accentBorder = m.missCount >= 3) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(m.concept, color = CaspierTextPrimary, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Text(m.topic, color = CaspierVioletSoft, fontSize = 12.sp)
                        }
                        StatusPillBadge(
                            label = "${toPersianDigits(m.missCount.toString())} بار خطا",
                            color = if (m.missCount >= 3) CaspierDanger else CaspierWarning,
                        )
                    }
                    if (!m.sampleStem.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(m.sampleStem, color = CaspierTextSecondary, fontSize = 13.sp, lineHeight = 20.sp)
                    }
                    if (!m.sampleExplanation.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(m.sampleExplanation, color = CaspierTeal, fontSize = 12.5.sp, lineHeight = 19.sp)
                    }
                    Spacer(modifier = Modifier.height(10.dp))
                    SoftSecondaryButton(
                        text = "تمرین مجدد این مفهوم",
                        onClick = { onPracticeConcept(m.topic, m.concept) },
                        borderColor = CaspierAccent.copy(alpha = 0.55f),
                        textColor = CaspierVioletSoft,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

@Composable
private fun FilterChipPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = if (selected) CaspierAccent.copy(alpha = 0.24f) else CaspierBgElevated,
        border = BorderStroke(1.dp, if (selected) CaspierAccent else CaspierBorder),
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .clickable(onClick = onClick),
    ) {
        Text(
            text = label,
            color = if (selected) CaspierVioletSoft else CaspierTextSecondary,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
        )
    }
}
