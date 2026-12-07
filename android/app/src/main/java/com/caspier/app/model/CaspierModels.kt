package com.caspier.app.model

data class ScreeningAnswers(
    val goal: String = "",
    val motivation: String = "",
    val evidence: String = "",
    val commitment: String = "",
)

data class MedalItem(
    val id: String,
    val title: String,
    val icon: String,
    val hint: String,
    val unlocked: Boolean,
)

data class WaitlistState(
    val channelRequired: Boolean = false,
    val channelHandle: String = "@CaspierChannel",
    val channelUrl: String = "",
    val channelError: String? = null,
    val telegramUserId: String = "",
    val phoneNumber: String? = null,
    val name: String = "عضو کاسپیر",
    val username: String? = null,
    val status: String = "none",
    val isAdmin: Boolean = false,
    val releaseMode: String = "pre_launch_curated",
    val intakePhase: String = "verify_only",
    val dailyCap: Int = 3,
    val policyAccepted: Boolean = false,
    val policySignature: String? = null,
    val screeningInvited: Boolean = false,
    val screeningOpen: Boolean = false,
    val screeningStage: String = "not_started",
    val screeningAnswers: ScreeningAnswers = ScreeningAnswers(),
    val aiScore: Int? = null,
    val aiVerdict: String? = null,
    val aiSummary: String? = null,
    val adminNote: String? = null,
    val mainAppUnlocked: Boolean = false,
    val position: Int = 0,
    val totalVerified: Int = 0,
    val referrals: Int = 0,
    val inviteRevealed: Boolean = false,
    val inviteCode: String = "",
    val inviteLink: String? = null,
    val medals: List<MedalItem> = defaultMedalDefs(emptyMap()),
    val platformUrl: String? = null,
)

data class RelayMessage(
    val id: Long,
    val senderRole: String,
    val body: String,
    val createdAt: String,
)

data class WorkspaceNote(
    val id: Long,
    val title: String,
    val body: String,
    val aiAnalysis: String? = null,
    val updatedAt: String = "",
)

data class BridgeTicketResult(
    val platformUrl: String,
    val ticket: String,
    val expiresIn: Int,
)

data class PlatformUserSummary(
    val phoneMask: String = "",
    val status: String = "approved",
    val premium: Boolean = false,
    val premiumUntil: String? = null,
)

data class WeakTopicStat(
    val topic: String,
    val mastery: Int,
)

data class RecurringMistakeTag(
    val concept: String,
    val count: Int,
)

data class LearnTopicMeta(
    val id: String,
    val subject: String,
    val grade: Int,
    val title: String,
)

data class LearnHomeData(
    val name: String = "",
    val subject: String = "ریاضی",
    val examDateIso: String? = null,
    val daysToExam: Int? = null,
    val streakCurrent: Int = 0,
    val streakBest: Int = 0,
    val attempts: Int = 0,
    val correct: Int = 0,
    val accuracy: Int = 0,
    val studyMinutes: Int = 0,
    val examsCount: Int = 0,
    val lastExamPct: Int? = null,
    val insight: String = "",
    val nextAction: String = "",
    val weakTopics: List<WeakTopicStat> = emptyList(),
    val recurringMistakes: List<RecurringMistakeTag> = emptyList(),
    val masteryMap: Map<String, Int> = emptyMap(),
    val allTopics: List<LearnTopicMeta> = emptyList(),
    val subjectsMap: Map<String, String> = emptyMap(),
)

data class QuestionOption(
    val letter: String,
    val text: String,
)

data class PracticeQuestion(
    val questionId: String,
    val bankId: String = "",
    val topic: String,
    val conceptTag: String,
    val difficulty: String,
    val questionText: String,
    val options: List<QuestionOption>,
    val subject: String? = null,
    val source: String? = null,
)

data class AnswerFeedback(
    val correct: Boolean,
    val correctLetter: String,
    val reasoning: String,
    val whyTempting: String,
    val diagnosis: String,
    val insight: String,
    val conceptTag: String,
    val topic: String,
    val source: String? = null,
)

data class ActiveExam(
    val examId: String,
    val durationSec: Int,
    val questions: List<PracticeQuestion>,
)

data class ExamReviewItem(
    val topic: String,
    val concept: String,
    val stem: String,
    val correctLetter: String,
    val pickedLetter: String?,
    val correct: Boolean,
    val explanation: String,
)

data class ExamResultSummary(
    val examId: String,
    val n: Int,
    val correct: Int,
    val wrong: Int,
    val blank: Int,
    val pct: Int,
    val konkurPct: Int,
    val items: List<ExamReviewItem>,
)

data class MistakePattern(
    val concept: String,
    val topic: String,
    val missCount: Int,
    val confidenceWrongCount: Int,
    val userLabel: String? = null,
    val sampleStem: String? = null,
    val sampleExplanation: String? = null,
)

data class TutorChatMessage(
    val id: String,
    val role: String,
    val text: String,
    val actions: List<String> = emptyList(),
    val sources: List<String> = emptyList(),
    val isCrisis: Boolean = false,
)

data class CurriculumLesson(
    val key: String,
    val title: String,
    val cite: String,
)

data class CurriculumBook(
    val code: String,
    val title: String,
    val subjectFa: String,
    val grade: Int,
)

data class StudentMemoryNote(
    val id: String,
    val kind: String,
    val text: String,
    val source: String,
)

data class StudentProfileView(
    val grade: Int? = null,
    val stream: String? = null,
    val target: String? = null,
    val label: String = "",
    val style: String = "normal",
    val needsOnboarding: Boolean = false,
    val memory: List<StudentMemoryNote> = emptyList(),
)

data class PremiumStatusView(
    val active: Boolean = false,
    val until: String? = null,
    val aiChatReady: Boolean = true,
    val aiVoiceReady: Boolean = true,
    val ttsReady: Boolean = true,
    val dailyChatLimit: Int = 20,
    val dailyVoiceLimit: Int = 15,
)

fun defaultMedalDefs(unlockedMap: Map<String, Pair<Boolean, String?>>): List<MedalItem> {
    val base = listOf(
        Triple("member", "عضو کاسپیر", "🎖") to "تایید شماره و ورود به صف رسمی کاسپیر",
        Triple("pioneer", "پیش‌گام نخستین", "🚀") to "جزو ۱۰۰ نفر نخست صف رسمی کاسپیر",
        Triple("explorer", "کاشف", "🧭") to "دریافت و فعال‌سازی رمز دعوت اختصاصی",
        Triple("companion", "هم‌مسیر", "🤝") to "معرفی اولین عضو تاییدشده با کد دعوت",
        Triple("bright", "شاخص", "💎") to "معرفی ۵ عضو تاییدشده به کاسپیر",
        Triple("star", "ستاره", "⭐") to "معرفی ۱۰ عضو تاییدشده و درخشش کامل",
    )
    return base.map { (meta, defaultHint) ->
        val state = unlockedMap[meta.first]
        MedalItem(
            id = meta.first,
            title = meta.second,
            icon = meta.third,
            hint = state?.second?.takeIf { it.isNotBlank() } ?: defaultHint,
            unlocked = state?.first == true,
        )
    }
}
