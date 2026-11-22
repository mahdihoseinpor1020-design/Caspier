package com.example.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp

private val CasperDarkColorScheme = darkColorScheme(
    primary = CasperSapphire,
    onPrimary = CasperPearl,
    primaryContainer = CasperSapphireSoft,
    onPrimaryContainer = CasperIceBlue,
    secondary = CasperIceBlue,
    onSecondary = CasperObsidian,
    secondaryContainer = CasperPanelElevated,
    onSecondaryContainer = CasperTextSecondary,
    tertiary = CasperGold,
    onTertiary = CasperObsidian,
    background = CasperObsidian,
    onBackground = CasperPearl,
    surface = CasperPanel,
    onSurface = CasperPearl,
    surfaceVariant = CasperDeepNight,
    onSurfaceVariant = CasperMuted,
    outline = CasperBorder,
    outlineVariant = CasperLine,
    error = CasperCoral,
    onError = CasperObsidian,
)

private val CasperShapes = Shapes(
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(26.dp),
)

@Composable
fun CasperTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = CasperDarkColorScheme,
        typography = CasperTypography,
        shapes = CasperShapes,
        content = content,
    )
}
