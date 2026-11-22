package com.example.ui.components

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
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperObsidian
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperSapphire
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

private data class SparkleParticle(
    var x: Float,
    var y: Float,
    val z: Float,
    val radius: Float,
    val phase: Float,
    val speed: Float,
    val isFourPoint: Boolean,
    val isBlueTint: Boolean,
    val rotationDeg: Float,
    var vx: Float,
    var vy: Float,
    var life: Float,
)

@Composable
fun CosmicBackground(
    burstSignal: Int,
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    val transition = rememberInfiniteTransition(label = "cosmic_mist")
    val mistShift by transition.animateFloat(
        initialValue = -0.12f,
        targetValue = 0.12f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 14000, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "mist_shift",
    )
    val glowPulse by transition.animateFloat(
        initialValue = 0.55f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 5200),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "glow_pulse",
    )

    val particles = remember { mutableStateListOf<SparkleParticle>() }
    var canvasWidth by remember { mutableFloatStateOf(1080f) }
    var canvasHeight by remember { mutableFloatStateOf(2200f) }
    var pointerX by remember { mutableFloatStateOf(-10000f) }
    var pointerY by remember { mutableFloatStateOf(-10000f) }
    var pointerTimeMs by remember { mutableLongStateOf(-10000L) }
    var elapsedSec by remember { mutableFloatStateOf(0f) }

    fun createParticle(burst: Boolean, x: Float? = null, y: Float? = null): SparkleParticle {
        val big = Random.nextFloat() < 0.34f
        return SparkleParticle(
            x = x ?: (Random.nextFloat() * canvasWidth),
            y = y ?: (Random.nextFloat() * canvasHeight),
            z = 0.3f + Random.nextFloat() * 0.7f,
            radius = if (big) 8f + Random.nextFloat() * 7f else 2.2f + Random.nextFloat() * 3.2f,
            phase = Random.nextFloat() * (2f * PI.toFloat()),
            speed = 0.7f + Random.nextFloat() * 1.8f,
            isFourPoint = big,
            isBlueTint = Random.nextFloat() < 0.28f,
            rotationDeg = Random.nextFloat() * 90f,
            vx = if (burst) (Random.nextFloat() - 0.5f) * 9f else (Random.nextFloat() - 0.5f) * 0.28f,
            vy = if (burst) (Random.nextFloat() - 0.7f) * 9f else (-0.18f - Random.nextFloat() * 0.4f),
            life = if (burst) 1f else 99f,
        )
    }

    LaunchedEffect(Unit) {
        if (particles.isEmpty()) {
            repeat(68) { particles.add(createParticle(burst = false)) }
        }
        var lastNanos = 0L
        while (true) {
            withFrameNanos { nowNanos ->
                if (lastNanos == 0L) lastNanos = nowNanos
                val dt = ((nowNanos - lastNanos) / 1_000_000_000f).coerceIn(0f, 0.05f)
                lastNanos = nowNanos
                elapsedSec += dt
                val nowMs = System.currentTimeMillis()
                val pointerActive = (nowMs - pointerTimeMs) < 1400L

                val iterator = particles.listIterator()
                while (iterator.hasNext()) {
                    val p = iterator.next()
                    p.x += p.vx * dt * 60f
                    p.y += p.vy * dt * 60f

                    if (pointerActive) {
                        val dx = p.x - pointerX
                        val dy = p.y - pointerY
                        val d2 = dx * dx + dy * dy
                        val repelRadius = 260f
                        if (d2 < repelRadius * repelRadius) {
                            val d = sqrt(d2) + 1f
                            val push = (1f - d / repelRadius) * 6.5f * dt * 60f
                            p.x += (dx / d) * push
                            p.y += (dy / d) * push
                        }
                    }

                    if (p.life < 99f) {
                        p.life -= dt * 0.65f
                        p.vx *= 0.96f
                        p.vy *= 0.96f
                        if (p.life <= 0f) {
                            iterator.remove()
                            continue
                        }
                    } else {
                        if (p.y < -30f) p.y = canvasHeight + 30f
                        if (p.x < -30f) p.x = canvasWidth + 30f
                        if (p.x > canvasWidth + 30f) p.x = -30f
                    }
                    p.x += sin(elapsedSec * 0.8f + p.phase) * 0.12f * p.z
                }
            }
        }
    }

    LaunchedEffect(burstSignal) {
        if (burstSignal > 0) {
            repeat(24) {
                if (particles.size < 140) {
                    particles.add(
                        createParticle(
                            burst = true,
                            x = canvasWidth * 0.5f + (Random.nextFloat() - 0.5f) * canvasWidth * 0.35f,
                            y = canvasHeight * 0.28f + (Random.nextFloat() - 0.5f) * canvasHeight * 0.14f,
                        )
                    )
                }
            }
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(CasperObsidian)
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.firstOrNull()
                        if (change != null) {
                            pointerX = change.position.x
                            pointerY = change.position.y
                            pointerTimeMs = System.currentTimeMillis()
                        }
                    }
                }
            }
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            canvasWidth = size.width
            canvasHeight = size.height

            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        CasperSapphire.copy(alpha = 0.28f * glowPulse),
                        CasperSapphire.copy(alpha = 0.08f * glowPulse),
                        Color.Transparent,
                    ),
                    center = Offset(size.width * 0.5f, size.height * 0.26f),
                    radius = size.minDimension * 0.65f,
                ),
                center = Offset(size.width * 0.5f, size.height * 0.26f),
                radius = size.minDimension * 0.65f,
            )

            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(
                        CasperIceBlue.copy(alpha = 0.08f),
                        Color.Transparent,
                    ),
                    center = Offset(size.width * (0.5f + mistShift), size.height * 0.44f),
                    radius = size.width * 0.72f,
                ),
            )

            val timeSec = elapsedSec
            particles.forEach { p ->
                val twinkle = 0.5f + 0.5f * sin(timeSec * p.speed + p.phase)
                val fadeBottom = if (p.y > size.height * 0.58f) 0.45f else 1f
                val alpha = ((if (p.life < 99f) p.life else 1f) *
                    (0.25f + 0.75f * twinkle) *
                    (0.4f + 0.6f * p.z) *
                    fadeBottom).coerceIn(0f, 1f)
                val color = (if (p.isBlueTint) CasperIceBlue else CasperPearl).copy(alpha = alpha)

                if (p.isFourPoint) {
                    val r = p.radius * (0.7f + 0.45f * twinkle)
                    rotate(degrees = p.rotationDeg, pivot = Offset(p.x, p.y)) {
                        val path = Path().apply {
                            moveTo(p.x, p.y - r)
                            quadraticTo(p.x + r * 0.14f, p.y - r * 0.14f, p.x + r, p.y)
                            quadraticTo(p.x + r * 0.14f, p.y + r * 0.14f, p.x, p.y + r)
                            quadraticTo(p.x - r * 0.14f, p.y + r * 0.14f, p.x - r, p.y)
                            quadraticTo(p.x - r * 0.14f, p.y - r * 0.14f, p.x, p.y - r)
                            close()
                        }
                        drawPath(path, color = color)
                    }
                } else {
                    drawCircle(
                        color = color,
                        radius = p.radius * 0.55f,
                        center = Offset(p.x, p.y),
                    )
                }
            }
        }
        content()
    }
}
