package com.example.data

import com.squareup.moshi.Json

enum class WaitlistStatus(val raw: String, val labelFa: String) {
    NONE("none", "ثبت‌نام نشده"),
    INVITED("invited", "دعوت‌شده"),
    AWAITING_CONTACT("awaiting_contact", "منتظر شماره"),
    AWAITING_OTP("awaiting_otp", "منتظر کد"),
    VERIFIED("verified", "تأییدشده"),
    DECLINED("declined", "لغوشده");

    companion object {
        fun fromRaw(value: String?): WaitlistStatus =
            entries.firstOrNull { it.raw == value } ?: NONE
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
        defaultHintFa = "عضو فهرست انتظار کاسپیر شوید",
        editionCode = "SERIES 01",
    ),
    PIONEER(
        key = "pioneer",
        titleFa = "پیش‌گام",
        storyFa = "شما در میان ۱۰۰ عضو نخست فهرست انتظار قرار دارید؛ نشانی ماندگار برای آغازگران.",
        defaultHintFa = "در میان ۱۰۰ جایگاه نخست صف قرار بگیرید",
        editionCode = "TOP 100",
    ),
    EXPLORER(
        key = "explorer",
        titleFa = "کاشف",
        storyFa = "رمز دعوت اختصاصی خود را گشودید و دسترسی مستقیم برای همراهان جدید فعال شد.",
        defaultHintFa = "رمز دعوت اختصاصی خود را بگشایید",
        editionCode = "CIPHER",
    ),
    COMPANION(
        key = "companion",
        titleFa = "هم‌مسیر",
        storyFa = "نخستین همراه با دعوت شما به جمع پیوست و حلقهٔ اولیه شکل گرفت.",
        defaultHintFa = "نخستین همراه را با پیوند اختصاصی دعوت کنید",
        editionCode = "ALLY I",
    ),
    BRIGHT(
        key = "bright",
        titleFa = "شاخص",
        storyFa = "پنج عضو تأییدشده با دعوت شما وارد فهرست شدند و اعتبار حلقهٔ شما تثبیت شد.",
        defaultHintFa = "۵ عضو تأییدشده را از مسیر خود بیاورید",
        editionCode = "TIER V",
    ),
    STAR(
        key = "star",
        titleFa = "ستاره",
        storyFa = "ده همراه تازه از مسیر شما به شبکه پیوستند؛ عالی‌ترین نشان طلایی فهرست انتظار.",
        defaultHintFa = "۱۰ عضو تأییدشده را به جمع کاسپیر دعوت کنید",
        editionCode = "APEX X",
    ),
}

data class MedalInfo(
    val id: MedalId,
    val unlocked: Boolean,
    val hintFa: String,
)

data class WaitlistState(
    val telegramUserId: String,
    val phoneNumber: String? = null,
    val name: String,
    val username: String? = null,
    val status: WaitlistStatus = WaitlistStatus.NONE,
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

data class WaitlistErasePatchDto(
    @Json(name = "first_name") val firstName: String? = null,
    @Json(name = "username") val username: String? = null,
    @Json(name = "phone_number") val phoneNumber: String? = null,
    @Json(name = "otp_hash") val otpHash: String? = null,
    @Json(name = "otp_expires_at") val otpExpiresAt: String? = null,
    @Json(name = "attempts") val attempts: Int = 0,
    @Json(name = "consent_at") val consentAt: String? = null,
    @Json(name = "verified_at") val verifiedAt: String? = null,
    @Json(name = "status") val status: String = "declined",
    @Json(name = "updated_at") val updatedAt: String,
)

fun Int.toPersianDigits(): String = toLong().toPersianDigits()

fun Long.toPersianDigits(): String {
    val formatted = java.text.NumberFormat.getIntegerInstance(java.util.Locale("fa", "IR")).format(this)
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
