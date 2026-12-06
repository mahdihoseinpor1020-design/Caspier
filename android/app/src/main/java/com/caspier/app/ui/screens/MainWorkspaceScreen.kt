package com.caspier.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Insights
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Psychology
import androidx.compose.material.icons.rounded.Quiz
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.caspier.app.ui.components.CosmicBackground
import com.caspier.app.ui.components.InteractiveCaspierLogo
import com.caspier.app.ui.theme.CaspierAccent
import com.caspier.app.ui.theme.CaspierBg
import com.caspier.app.ui.theme.CaspierBorder
import com.caspier.app.ui.theme.CaspierSurface
import com.caspier.app.ui.theme.CaspierTeal
import com.caspier.app.ui.theme.CaspierTextPrimary
import com.caspier.app.ui.theme.CaspierTextSecondary
import com.caspier.app.ui.theme.CaspierVioletSoft
import com.caspier.app.viewmodel.CaspierUiState
import com.caspier.app.viewmodel.CaspierViewModel
import com.caspier.app.viewmodel.MainTab
import com.caspier.app.viewmodel.UiPhase

private data class NavTabItem(
    val tab: MainTab,
    val label: String,
    val icon: ImageVector,
)

private val MAIN_TABS = listOf(
    NavTabItem(MainTab.HOME, "خانه", Icons.Rounded.Home),
    NavTabItem(MainTab.PRACTICE, "تمرین", Icons.Rounded.Quiz),
    NavTabItem(MainTab.TUTOR, "معلم", Icons.Rounded.Psychology),
    NavTabItem(MainTab.PROGRESS, "پیشرفت", Icons.Rounded.Insights),
    NavTabItem(MainTab.PROFILE, "پروفایل", Icons.Rounded.Person),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainWorkspaceScreen(
    state: CaspierUiState,
    viewModel: CaspierViewModel,
    onRequestPhotoPick: () -> Unit,
    onRequestMicTurn: () -> Unit,
    onOpenUrl: (String) -> Unit,
    onShareText: (String) -> Unit,
) {
    // Defense-in-depth UI lock: waitlisted or policy-incomplete sessions never render main workspace
    if (state.phase != UiPhase.MAIN_APP || state.waitlist?.mainAppUnlocked != true || state.waitlist.policyAccepted != true) {
        return
    }

    CosmicBackground {
        Scaffold(
            containerColor = Color.Transparent,
            topBar = {
                Surface(
                    color = CaspierBg.copy(alpha = 0.92f),
                    border = BorderStroke(0.8.dp, CaspierBorder),
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                InteractiveCaspierLogo(size = 34.dp, interactive = false)
                                Spacer(modifier = Modifier.width(8.dp))
                                Column {
                                    Text(
                                        text = "کاسپیر",
                                        color = CaspierTextPrimary,
                                        fontSize = 16.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                    Text(
                                        text = state.studentProfile.label.ifBlank { state.learnHome.subject },
                                        color = CaspierTeal,
                                        fontSize = 11.sp,
                                        maxLines = 1,
                                    )
                                }
                            }

                            IconButton(onClick = { viewModel.refreshMainHome() }) {
                                Icon(
                                    imageVector = Icons.Rounded.Refresh,
                                    contentDescription = "به‌روزرسانی",
                                    tint = CaspierTextSecondary,
                                )
                            }
                        }

                        if (state.isMutating || state.isRefreshing) {
                            LinearProgressIndicator(
                                color = CaspierAccent,
                                trackColor = Color.Transparent,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(2.dp),
                            )
                        }
                    }
                }
            },
            bottomBar = {
                Surface(
                    color = CaspierSurface,
                    border = BorderStroke(0.8.dp, CaspierBorder),
                ) {
                    NavigationBar(
                        containerColor = Color.Transparent,
                        contentColor = CaspierTextPrimary,
                        tonalElevation = 0.dp,
                    ) {
                        MAIN_TABS.forEach { item ->
                            val selected = state.activeTab == item.tab
                            NavigationBarItem(
                                selected = selected,
                                onClick = { viewModel.selectTab(item.tab) },
                                icon = {
                                    Icon(
                                        imageVector = item.icon,
                                        contentDescription = item.label,
                                        modifier = Modifier.size(22.dp),
                                    )
                                },
                                label = {
                                    Text(
                                        text = item.label,
                                        fontSize = 11.sp,
                                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                    )
                                },
                                colors = NavigationBarItemDefaults.colors(
                                    selectedIconColor = CaspierVioletSoft,
                                    selectedTextColor = CaspierVioletSoft,
                                    unselectedIconColor = CaspierTextSecondary,
                                    unselectedTextColor = CaspierTextSecondary,
                                    indicatorColor = CaspierAccent.copy(alpha = 0.22f),
                                ),
                            )
                        }
                    }
                }
            },
            modifier = Modifier
                .fillMaxSize()
                .imePadding(),
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                when (state.activeTab) {
                    MainTab.HOME -> HomeDashboardTab(
                        state = state,
                        onRefreshHome = { viewModel.refreshMainHome() },
                        onAdjustDailyGoal = { viewModel.adjustDailyGoal(it) },
                        onSelectFocusPreset = { viewModel.setFocusPreset(it) },
                        onToggleFocusTimer = { viewModel.toggleFocusTimer() },
                        onResetFocusTimer = { viewModel.resetFocusTimer() },
                        onStartWeakTopic = { viewModel.startWeakTopicPractice(it) },
                        onOpenPractice = { viewModel.selectTab(MainTab.PRACTICE) },
                        onOpenTutor = { viewModel.selectTab(MainTab.TUTOR) },
                    )

                    MainTab.PRACTICE -> PracticeAndExamTab(
                        state = state,
                        onSelectMode = { viewModel.selectPracticeMode(it) },
                        onSelectSubjectFilter = { viewModel.setSubjectFilter(it) },
                        onLoadNextQuestion = { viewModel.loadNextQuestion() },
                        onPickOption = { viewModel.pickOption(it) },
                        onPickConfidence = { viewModel.pickConfidence(it) },
                        onSubmitAnswer = { viewModel.submitAnswer() },
                        onStartExam = { count, mins -> viewModel.startTimedExam(count, mins) },
                        onSetExamIndex = { viewModel.setExamQuestionIndex(it) },
                        onAnswerExamQuestion = { viewModel.answerExamQuestion(it) },
                        onSubmitExam = { viewModel.submitActiveExam() },
                        onClearExamResult = { viewModel.clearExamResult() },
                        onLoadMistakes = { viewModel.loadMistakes() },
                        onPracticeConcept = { topic, concept ->
                            viewModel.selectPracticeMode(com.caspier.app.viewmodel.PracticeMode.ADAPTIVE)
                            viewModel.loadNextQuestion(topic = topic, concept = concept)
                        },
                    )

                    MainTab.TUTOR -> TutorAndVoiceTab(
                        state = state,
                        onSwitchMode = { viewModel.switchTutorMode(it) },
                        onInputChange = { viewModel.updateTutorInput(it) },
                        onSendText = { txt, reveal -> viewModel.sendTutorMessage(txt, reveal) },
                        onPickPhotoClick = onRequestPhotoPick,
                        onMicTap = onRequestMicTurn,
                        onCancelRecording = { viewModel.cancelVoiceRecording() },
                        onStopAudioPlayback = { viewModel.stopAudioPlayback() },
                        onDialEmergency = onOpenUrl,
                    )

                    MainTab.PROGRESS -> ProgressAndCurriculumTab(
                        state = state,
                        onQueryChange = { viewModel.updateCurriculumQuery(it) },
                        onSearch = { viewModel.searchCurriculum() },
                        onPracticeTopic = { viewModel.startWeakTopicPractice(it) },
                    )

                    MainTab.PROFILE -> ProfileAndSettingsTab(
                        state = state,
                        onSaveProfile = { g, s, t, st -> viewModel.saveStudentProfile(g, s, t, st) },
                        onMemoryDraftChange = { viewModel.updateMemoryDraft(it) },
                        onAddMemory = { viewModel.addMemoryNote() },
                        onDeleteMemory = { viewModel.deleteMemoryNote(it) },
                        onNoteTitleChange = { viewModel.updateNoteTitleDraft(it) },
                        onNoteBodyChange = { viewModel.updateNoteBodyDraft(it) },
                        onSaveNote = { viewModel.analyzeAndSaveNote() },
                        onDeleteNote = { viewModel.deleteWorkspaceNote(it) },
                        onRelayDraftChange = { viewModel.updateRelayDraft(it) },
                        onSendRelay = { viewModel.sendRelay() },
                        onRefreshRelay = { viewModel.refreshRelay() },
                        onRevealInvite = { viewModel.revealInvite() },
                        onOpenUrl = onOpenUrl,
                        onShareText = onShareText,
                        onSignOut = { viewModel.signOut() },
                        onOptOut = { viewModel.optOut() },
                        onToast = { viewModel.emitToast(it) },
                    )
                }
            }
        }
    }
}
