package com.caspier.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.sp

val CaspierBg = Color(0xFF0B0F1A)
val CaspierBgElevated = Color(0xFF13192B)
val CaspierSurface = Color(0xFF171E33)
val CaspierGlass = Color(0xD9151C2F)
val CaspierGlassSoft = Color(0x991A2238)
val CaspierBorder = Color(0x28FFFFFF)
val CaspierBorderAccent = Color(0x667C5CFF)

val CaspierAccent = Color(0xFF7C5CFF)
val CaspierAccentDeep = Color(0xFF4A2FD6)
val CaspierVioletSoft = Color(0xFFA78BFA)
val CaspierTeal = Color(0xFF2DD4BF)
val CaspierSuccess = Color(0xFF22C55E)
val CaspierWarning = Color(0xFFF59E0B)
val CaspierDanger = Color(0xFFEF4444)

val CaspierTextPrimary = Color(0xFFF8FAFC)
val CaspierTextSecondary = Color(0xFF94A3B8)
val CaspierTextMuted = Color(0xFF64748B)

private val CosmicColorScheme = darkColorScheme(
    primary = CaspierAccent,
    onPrimary = Color.White,
    primaryContainer = CaspierAccentDeep,
    onPrimaryContainer = CaspierTextPrimary,
    secondary = CaspierTeal,
    onSecondary = Color(0xFF042F2E),
    background = CaspierBg,
    onBackground = CaspierTextPrimary,
    surface = CaspierSurface,
    onSurface = CaspierTextPrimary,
    surfaceVariant = CaspierBgElevated,
    onSurfaceVariant = CaspierTextSecondary,
    error = CaspierDanger,
    onError = Color.White,
    outline = CaspierBorder,
)

private val CosmicTypography = Typography(
    headlineLarge = TextStyle(fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 36.sp),
    headlineMedium = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Bold, lineHeight = 32.sp),
    titleLarge = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.Bold, lineHeight = 26.sp),
    titleMedium = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.sp),
    bodyLarge = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Normal, lineHeight = 24.sp),
    bodyMedium = TextStyle(fontSize = 13.5.sp, fontWeight = FontWeight.Normal, lineHeight = 21.sp),
    labelLarge = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Bold, lineHeight = 20.sp),
    labelMedium = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium, lineHeight = 18.sp),
)

@Composable
fun CaspierTheme(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        MaterialTheme(
            colorScheme = CosmicColorScheme,
            typography = CosmicTypography,
            content = content,
        )
    }
}

private val PERSIAN_DIGITS = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')

fun toPersianDigits(input: String): String {
    val sb = StringBuilder(input.length)
    for (ch in input) {
        if (ch in '0'..'9') sb.append(PERSIAN_DIGITS[ch - '0']) else sb.append(ch)
    }
    return sb.toString()
}

fun formatFaNumber(value: Int): String = toPersianDigits("%,d".format(value).replace(',', '،'))

fun formatFaPercent(value: Int): String = "${toPersianDigits(value.coerceIn(0, 100).toString())}٪"
