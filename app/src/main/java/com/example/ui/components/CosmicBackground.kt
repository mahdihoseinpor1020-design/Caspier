package com.example.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import com.example.ui.theme.CasperTheme

@Composable
fun CosmicBackground(
    burstSignal: Int,
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    val colors = CasperTheme.colors
    val transition = rememberInfiniteTransition(label = "apple_ambient_canvas")
    val drift by transition.animateFloat(
        initialValue = -0.05f,
        targetValue = 0.05f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 12000, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "ambient_drift",
    )
    val breathe by transition.animateFloat(
        initialValue = 0.80f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 7500),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "ambient_breathe",
    )
    val ripple = remember { Animatable(0f) }

    LaunchedEffect(burstSignal) {
        if (burstSignal > 0) {
            ripple.snapTo(0f)
            ripple.animateTo(1f, animationSpec = tween(durationMillis = 680))
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(colors.canvas),
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height

            val primaryGlowAlpha = if (colors.isDark) 0.11f else 0.075f
            val secondaryGlowAlpha = if (colors.isDark) 0.045f else 0.035f

            val heroCenter = Offset(w * (0.5f + drift), h * 0.18f)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.accent.copy(alpha = primaryGlowAlpha * breathe),
                        colors.accentHighlight.copy(alpha = (primaryGlowAlpha * 0.35f) * breathe),
                        Color.Transparent,
                    ),
                    center = heroCenter,
                    radius = size.minDimension * 0.85f,
                ),
                center = heroCenter,
                radius = size.minDimension * 0.85f,
            )

            val lowerCenter = Offset(w * (0.35f - drift * 0.7f), h * 0.82f)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        colors.ok.copy(alpha = secondaryGlowAlpha),
                        Color.Transparent,
                    ),
                    center = lowerCenter,
                    radius = size.minDimension * 0.68f,
                ),
                center = lowerCenter,
                radius = size.minDimension * 0.68f,
            )

            val t = ripple.value
            if (t > 0f && t < 1f) {
                val ease = 1f - (1f - t) * (1f - t)
                drawCircle(
                    color = colors.accent.copy(alpha = (1f - ease) * 0.28f),
                    radius = size.minDimension * (0.14f + 0.36f * ease),
                    center = Offset(w * 0.5f, h * 0.22f),
                    style = Stroke(width = 1.2.dp.toPx()),
                )
            }
        }
        content()
    }
}
