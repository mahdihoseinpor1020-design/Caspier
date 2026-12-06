package com.caspier.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection

object CaspierColors {
    val Background = Color(0xFF0B0F1A)
    val Surface = Color(0xFF131A2C)
    val Accent = Color(0xFF7C5CFF)
    val TextPrimary = Color(0xFFF4F6FB)
    val TextMuted = Color(0xFF9AA4BF)
    val Hairline = Color(0x26FFFFFF)
}

private val CaspierDarkColorScheme = darkColorScheme(
    primary = CaspierColors.Accent,
    onPrimary = Color.White,
    background = CaspierColors.Background,
    onBackground = CaspierColors.TextPrimary,
    surface = CaspierColors.Surface,
    onSurface = CaspierColors.TextPrimary,
    surfaceVariant = CaspierColors.Surface,
    onSurfaceVariant = CaspierColors.TextMuted,
)

@Composable
fun CaspierTheme(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        MaterialTheme(
            colorScheme = CaspierDarkColorScheme,
            content = content,
        )
    }
}
