package com.example.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.unit.dp

val LocalCasperColors = staticCompositionLocalOf { AppleLightColors }

object CasperTheme {
    val colors: CasperExtendedColors
        @Composable
        @ReadOnlyComposable
        get() = LocalCasperColors.current
}

private val AppleLightMaterialScheme = lightColorScheme(
    primary = AppleLightColors.accent,
    onPrimary = AppleLightColors.onAccent,
    primaryContainer = AppleLightColors.accentSoft,
    onPrimaryContainer = AppleLightColors.accentHighlight,
    secondary = AppleLightColors.accentHighlight,
    onSecondary = AppleLightColors.onAccent,
    secondaryContainer = AppleLightColors.surfaceMuted,
    onSecondaryContainer = AppleLightColors.textSecondary,
    tertiary = AppleLightColors.ok,
    onTertiary = AppleLightColors.onAccent,
    background = AppleLightColors.canvas,
    onBackground = AppleLightColors.ink,
    surface = AppleLightColors.surface,
    onSurface = AppleLightColors.ink,
    surfaceVariant = AppleLightColors.surfaceMuted,
    onSurfaceVariant = AppleLightColors.muted,
    outline = AppleLightColors.hairline,
    outlineVariant = AppleLightColors.hairlineSoft,
    error = AppleLightColors.bad,
    onError = AppleLightColors.onAccent,
)

private val AppleDarkMaterialScheme = darkColorScheme(
    primary = AppleDarkColors.accent,
    onPrimary = AppleDarkColors.onAccent,
    primaryContainer = AppleDarkColors.accentSoft,
    onPrimaryContainer = AppleDarkColors.accentHighlight,
    secondary = AppleDarkColors.accentHighlight,
    onSecondary = AppleDarkColors.onAccent,
    secondaryContainer = AppleDarkColors.surfaceElevated,
    onSecondaryContainer = AppleDarkColors.textSecondary,
    tertiary = AppleDarkColors.ok,
    onTertiary = AppleDarkColors.onAccent,
    background = AppleDarkColors.canvas,
    onBackground = AppleDarkColors.ink,
    surface = AppleDarkColors.surface,
    onSurface = AppleDarkColors.ink,
    surfaceVariant = AppleDarkColors.canvasDeep,
    onSurfaceVariant = AppleDarkColors.muted,
    outline = AppleDarkColors.hairline,
    outlineVariant = AppleDarkColors.hairlineSoft,
    error = AppleDarkColors.bad,
    onError = AppleDarkColors.onAccent,
)

private val CasperShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(26.dp),
)

@Composable
fun CasperTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val extendedColors = if (darkTheme) AppleDarkColors else AppleLightColors
    val materialScheme = if (darkTheme) AppleDarkMaterialScheme else AppleLightMaterialScheme

    CompositionLocalProvider(LocalCasperColors provides extendedColors) {
        MaterialTheme(
            colorScheme = materialScheme,
            typography = CasperTypography,
            shapes = CasperShapes,
            content = content,
        )
    }
}
