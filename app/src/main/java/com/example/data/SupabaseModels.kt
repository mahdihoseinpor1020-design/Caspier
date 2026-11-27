package com.example.data

import com.squareup.moshi.Json

enum class WaitlistStatus(val raw: String, val labelFa: String) {
    NONE("none", "ثبت‌نام نشده"),
    INVITED("invited", "دعوت‌شده"),
    AWAITING_CONTACT("awaiting_contact", "منتظر شماره"),
    AWAITING_OTP("awaiting_otp", "منتظر کد"),
    VERIFIED("verified", "احراز‌شده"),
    DECLINED("declined", "لغوشده");

    companion object {
        fun fromRaw(value: String?): WaitlistStatus =
            entries.firstOrNull { it.raw == value } ?: NONE
    }
}

enum class ScreeningStage(val raw: String, val labelFa: String) {
    NOT_STARTED("not_started", "آغاز گزینش"),
    Q_GOAL("q_goal", "پرسش ۱: هدف"),
    Q_MOTIVATION("q_motivation", "پرسش ۲: انگیزه"),
    Q_COMMITMENT("q_commitment", "پرسش ۳: تعهد"),
    UNDER_REVIEW("under_review", "در حال ارزیابی سیستمی"),
    READY_FOR_ADMIN("ready_for_admin", "آمادهٔ انتخاب مدیریت"),
    NEEDS_EVIDENCE("needs_evidence", "نیازمند تکمیل توضیح"),
    ADMITTED("admitted", "پذیرفته‌شده"),
    REJECTED("rejected", "عدم پذیرش در این دوره");

    val needsQuestionnaire: Boolean
        get() = this in setOf(NOT_STARTED, Q_GOAL, Q_MOTIVATION, Q_COMMITMENT, NEEDS_EVIDENCE)

    companion object {
        fun fromRaw(value: String?): ScreeningStage = when (value) {
            "q_evidence" -> Q_COMMITMENT
            else -> entries.firstOrNull { it.raw == value } ?: NOT_STARTED
        }
    }
}

enum class MedalId(
    val key: String,
    val titleFa: String,
    val storyFa: String,
    val defaultHintFa: String,
    val editionCode: String,
) {
    MEMBER(
        key = "member",
        titleFa = "عضو کاسپیر",
        storyFa = "هویت شما در شبکهٔ کاسپیر ثبت شد و این نشان اولیه به نام شما ضرب شده است.",
        defaultHintFa = "در ربات تلگرام کاسپیر احراز اولیه را کامل کنید",
        editionCode = "سری یکم",
    ),
    PIONEER(
        key = "pioneer",
        titleFa = "پیش‌گام",
        storyFa = "شما در میان ۱۰۰ پروندهٔ نخست شبکه قرار دارید؛ نشانی ماندگار برای آغازگران.",
        defaultHintFa = "در میان ۱۰۰ پروندهٔ نخست ثبت شوید",
        editionCode = "نخستین صد نفر",
    ),
    EXPLORER(
        key = "explorer",
        titleFa = "کاشف",
        storyFa = "رمز دعوت اختصاصی خود را گشودید و دسترسی مستقیم برای همراهان جدید فعال شد.",
        defaultHintFa = "رمز دعوت اختصاصی خود را بگشایید",
        editionCode = "کلید دعوت",
    ),
    COMPANION(
        key = "companion",
        titleFa = "هم‌مسیر",
        storyFa = "نخستین همراه با دعوت شما به جمع پیوست و حلقهٔ اولیه شکل گرفت.",
        defaultHintFa = "نخستین همراه را با پیوند اختصاصی دعوت کنید",
        editionCode = "همراه یکم",
    ),
    BRIGHT(
        key = "bright",
        titleFa = "شاخص",
        storyFa = "پنج عضو تأییدشده با دعوت شما به جمع پیوستند و اعتبار حلقهٔ شما تثبیت شد.",
        defaultHintFa = "۵ عضو تأییدشده را از مسیر خود بیاورید",
        editionCode = "رده پنجم",
    ),
    STAR(
        key = "star",
        titleFa = "ستاره",
        storyFa = "ده همراه تازه از مسیر شما به شبکه پیوستند؛ برترین نشان تیتانیومی کاسپیر.",
        defaultHintFa = "۱۰ عضو تأییدشده را به جمع کاسپیر دعوت کنید",
        editionCode = "نشان دهم",
    ),
}

data class MedalInfo(
    val id: MedalId,
    val unlocked: Boolean,
    val hintFa: String,
)

data class ScreeningAnswers(
    val goal: String = "",
    val motivation: String = "",
    val evidence: String = "",
    val commitment: String = "",
)

data class MemberNoteItem(
    val id: Long,
    val title: String,
    val body: String,
    val aiAnalysis: String? = null,
    val createdAt: String? = null,
    val updatedAt: String? = null,
)

data class RelayMessageItem(
    val id: Long,
    val senderRole: String,
    val body: String,
    val createdAt: String? = null,
) {
    val isFromAdmin: Boolean get() = senderRole.equals("admin", ignoreCase = true)
}

data class WaitlistState(
    val telegramUserId: String,
    val phoneNumber: String? = null,
    val name: String,
    val username: String? = null,
    val status: WaitlistStatus = WaitlistStatus.NONE,
    val isAdmin: Boolean = false,
    val releaseMode: String = "pre_launch_curated",
    val dailyCap: Int = 3,
    val appAccessGranted: Boolean = false,
    val mainAppUnlocked: Boolean = false,
    val policyVersion: String? = null,
    val policyRequiredVersion: String = "2026-11",
    val policyAccepted: Boolean = false,
    val policyAcceptedAt: String? = null,
    val policySignature: String? = null,
    val intakePhase: String = "verify_only",
    val screeningInvited: Boolean = false,
    val screeningOpen: Boolean = false,
    val screeningStage: ScreeningStage = ScreeningStage.NOT_STARTED,
    val screeningAnswers: ScreeningAnswers = ScreeningAnswers(),
    val signalScore: Int = 0,
    val aiScore: Int? = null,
    val aiVerdict: String? = null,
    val aiSummary: String? = null,
    val totalScore: Int = 0,
    val adminNote: String? = null,
    val admittedAt: String? = null,
    val position: Int = 0,
    val totalVerified: Int = 0,
    val referrals: Int = 0,
    val nextMilestone: Int? = null,
    val joinedIso: String? = null,
    val inviteRevealed: Boolean = false,
    val inviteCode: String = "",
    val inviteLink: String? = null,
    val siteUrl: String? = null,
    val appUrl: String? = null,
    val channelRequired: Boolean = false,
    val channelHandle: String = "@CaspierChannel",
    val channelUrl: String = "https://t.me/CaspierChannel",
    val medals: List<MedalInfo> = emptyList(),
)

data class ConnectionConfigStatus(
    val supabaseConfigured: Boolean,
    val workerConfigured: Boolean,
    val botTokenConfigured: Boolean,
    val botUsername: String,
    val supabaseHost: String?,
    val workerHost: String?,
)

data class WaitlistRowDto(
    @Json(name = "telegram_user_id") val telegramUserId: String,
    @Json(name = "first_name") val firstName: String? = null,
    @Json(name = "username") val username: String? = null,
    @Json(name = "lang") val lang: String? = null,
    @Json(name = "status") val status: String? = null,
    @Json(name = "phone_number") val phoneNumber: String? = null,
    @Json(name = "otp_hash") val otpHash: String? = null,
    @Json(name = "otp_expires_at") val otpExpiresAt: String? = null,
    @Json(name = "attempts") val attempts: Int? = null,
    @Json(name = "referred_by") val referredBy: String? = null,
    @Json(name = "consent_at") val consentAt: String? = null,
    @Json(name = "verified_at") val verifiedAt: String? = null,
    @Json(name = "invite_at") val inviteAt: String? = null,
    @Json(name = "screening_stage") val screeningStage: String? = null,
    @Json(name = "screening_goal") val screeningGoal: String? = null,
    @Json(name = "screening_motivation") val screeningMotivation: String? = null,
    @Json(name = "screening_evidence") val screeningEvidence: String? = null,
    @Json(name = "screening_commitment") val screeningCommitment: String? = null,
    @Json(name = "signal_score") val signalScore: Int? = null,
    @Json(name = "ai_score") val aiScore: Int? = null,
    @Json(name = "ai_verdict") val aiVerdict: String? = null,
    @Json(name = "ai_summary") val aiSummary: String? = null,
    @Json(name = "total_score") val totalScore: Int? = null,
    @Json(name = "admin_note") val adminNote: String? = null,
    @Json(name = "app_access_granted") val appAccessGranted: Boolean? = null,
    @Json(name = "admitted_at") val admittedAt: String? = null,
    @Json(name = "policy_version") val policyVersion: String? = null,
    @Json(name = "policy_accepted_at") val policyAcceptedAt: String? = null,
    @Json(name = "policy_signature") val policySignature: String? = null,
    @Json(name = "screening_invited") val screeningInvited: Boolean? = null,
    @Json(name = "screening_invited_at") val screeningInvitedAt: String? = null,
    @Json(name = "created_at") val createdAt: String? = null,
    @Json(name = "updated_at") val updatedAt: String? = null,
)

data class WaitlistInvitePatchDto(
    @Json(name = "invite_at") val inviteAt: String,
    @Json(name = "updated_at") val updatedAt: String,
)

data class WaitlistOtpPatchDto(
    @Json(name = "otp_hash") val otpHash: String?,
    @Json(name = "otp_expires_at") val otpExpiresAt: String?,
    @Json(name = "attempts") val attempts: Int,
    @Json(name = "updated_at") val updatedAt: String,
)

data class WaitlistVerifyPatchDto(
    @Json(name = "otp_hash") val otpHash: String? = null,
    @Json(name = "otp_expires_at") val otpExpiresAt: String? = null,
    @Json(name = "attempts") val attempts: Int = 0,
    @Json(name = "status") val status: String = "verified",
    @Json(name = "consent_at") val consentAt: String,
    @Json(name = "verified_at") val verifiedAt: String,
    @Json(name = "updated_at") val updatedAt: String,
)

data class WaitlistPolicyPatchDto(
    @Json(name = "policy_version") val policyVersion: String,
    @Json(name = "policy_accepted_at") val policyAcceptedAt: String,
    @Json(name = "policy_signature") val policySignature: String,
    @Json(name = "updated_at") val updatedAt: String,
)

data class WaitlistErasePatchDto(
    @Json(name = "first_name") val firstName: String? = null,
    @Json(name = "username") val username: String? = null,
    @Json(name = "phone_number") val phoneNumber: String? = null,
    @Json(name = "otp_hash") val otpHash: String? = null,
    @Json(name = "otp_expires_at") val otpExpiresAt: String? = null,
    @Json(name = "attempts") val attempts: Int = 0,
    @Json(name = "consent_at") val consentAt: String? = null,
    @Json(name = "verified_at") val verifiedAt: String? = null,
    @Json(name = "policy_version") val policyVersion: String? = null,
    @Json(name = "policy_accepted_at") val policyAcceptedAt: String? = null,
    @Json(name = "policy_signature") val policySignature: String? = null,
    @Json(name = "screening_invited") val screeningInvited: Boolean = false,
    @Json(name = "screening_invited_at") val screeningInvitedAt: String? = null,
    @Json(name = "status") val status: String = "declined",
    @Json(name = "updated_at") val updatedAt: String,
)

fun Int.toPersianDigits(): String = toLong().toPersianDigits()

fun Long.toPersianDigits(): String {
    val formatted = java.text.NumberFormat.getIntegerInstance(java.util.Locale.forLanguageTag("fa-IR")).format(this)
    return formatted.toPersianDigits()
}

fun String.toPersianDigits(): String {
    val map = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')
    val sb = StringBuilder(length)
    for (ch in this) {
        if (ch in '0'..'9') sb.append(map[ch - '0']) else sb.append(ch)
    }
    return sb.toString()
}

fun String.toAsciiDigits(): String {
    val sb = StringBuilder(length)
    for (ch in this) {
        when (ch) {
            in '۰'..'۹' -> sb.append(('0'.code + (ch.code - '۰'.code)).toChar())
            in '٠'..'٩' -> sb.append(('0'.code + (ch.code - '٠'.code)).toChar())
            else -> sb.append(ch)
        }
    }
    return sb.toString()
}

fun maskPhone(phone: String?): String {
    if (phone.isNullOrBlank()) return ""
    return if (phone.length < 7) "••••" else "${phone.take(4)}••••${phone.takeLast(3)}"
}
