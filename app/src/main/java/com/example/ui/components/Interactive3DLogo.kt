package com.example.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperSapphire
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.round
import kotlin.math.sin

private data class Vec3(val x: Float, val y: Float, val z: Float)

private fun rotate3D(p: Vec3, ry: Float, rx: Float): Vec3 {
    val cy = cos(ry)
    val sy = sin(ry)
    val cp = cos(rx)
    val sp = sin(rx)
    val x1 = cy * p.x + sy * p.z
    val z1 = -sy * p.x + cy * p.z
    val y2 = cp * p.y - sp * z1
    val z2 = sp * p.y + cp * z1
    return Vec3(x1, y2, z2)
}

private fun project(p: Vec3, center: Offset, scale: Float): Offset {
    val perspective = 1f / (1f - p.z * 0.22f)
    return Offset(
        x = center.x + p.x * scale * perspective,
        y = center.y - p.y * scale * perspective,
    )
}

@Composable
fun InteractiveCasperLogo(
    onTapBurst: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = 220.dp,
) {
    val haptic = LocalHapticFeedback.current
    var rotY by remember { mutableFloatStateOf(0.28f) }
    var rotX by remember { mutableFloatStateOf(0.06f) }
    var velY by remember { mutableFloatStateOf(0f) }
    var velX by remember { mutableFloatStateOf(0f) }
    var scale by remember { mutableFloatStateOf(0.90f) }
    var scaleVel by remember { mutableFloatStateOf(0f) }
    var explode by remember { mutableFloatStateOf(0f) }
    var explodeVel by remember { mutableFloatStateOf(0f) }
    var isPressed by remember { mutableStateOf(false) }
    var idleTime by remember { mutableFloatStateOf(0f) }

    val topPiece = remember { CasperLogoGeometry.topArch }
    val bottomPiece = remember { CasperLogoGeometry.bottomBowl }

    LaunchedEffect(Unit) {
        var lastNanos = 0L
        val tau = (2.0 * PI).toFloat()
        while (true) {
            withFrameNanos { now ->
                if (lastNanos == 0L) lastNanos = now
                val dt = ((now - lastNanos) / 1_000_000_000f).coerceIn(0.001f, 0.05f)
                lastNanos = now
                idleTime += dt

                if (!isPressed) {
                    val restY = round(rotY / tau) * tau + sin(idleTime * 0.65f) * 0.22f
                    val restX = sin(idleTime * 0.50f) * 0.07f
                    velY += ((restY - rotY) * 6.5f - velY * 2.4f) * dt
                    velX += ((restX - rotX) * 6.5f - velX * 2.4f) * dt
                    rotY += velY * dt
                    rotX = (rotX + velX * dt).coerceIn(-1.15f, 1.15f)
                }

                val targetScale = if (isPressed) 0.94f else 1f
                scaleVel += ((targetScale - scale) * 90f - scaleVel * 9f) * dt
                scale += scaleVel * dt

                val targetExplode = if (isPressed) 0.45f else 0f
                explodeVel += ((targetExplode - explode) * 75f - explodeVel * 8.5f) * dt
                explode += explodeVel * dt
            }
        }
    }

    Box(
        modifier = modifier
            .size(size)
            .testTag("casper_3d_logo")
            .semantics { contentDescription = "لوگوی سه‌بعدی تعاملی کاسپیر" }
            .pointerInput(Unit) {
                detectTapGestures(
                    onTap = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        scaleVel = -2.2f
                        velY += 6.2f
                        explodeVel = 3.5f
                        onTapBurst()
                    },
                )
            }
            .pointerInput(Unit) {
                detectDragGestures(
                    onDragStart = {
                        isPressed = true
                        velY = 0f
                        velX = 0f
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    },
                    onDragEnd = {
                        isPressed = false
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    },
                    onDragCancel = {
                        isPressed = false
                    },
                    onDrag = { change, dragAmount ->
                        change.consume()
                        rotY += dragAmount.x * 0.011f
                        rotX = (rotX - dragAmount.y * 0.009f).coerceIn(-1.15f, 1.15f)
                        velY = velY * 0.5f + dragAmount.x * 0.35f
                        velX = velX * 0.5f - dragAmount.y * 0.25f
                    },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val center = Offset(this.size.width / 2f, this.size.height / 2f)
            val radiusScale = this.size.minDimension * 0.46f * scale
            val floatOffset = sin(idleTime * 1.2f) * 0.025f

            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        CasperSapphire.copy(alpha = if (isPressed) 0.48f else 0.30f),
                        Color.Transparent,
                    ),
                    center = center,
                    radius = this.size.minDimension * 0.56f,
                ),
                center = center,
                radius = this.size.minDimension * 0.56f,
            )

            fun drawExtrudedPiece(
                poly: List<Pair<Float, Float>>,
                ySpread: Float,
                zCenter: Float,
                thickness: Float,
                accentBlue: Boolean,
            ) {
                val frontZ = zCenter + thickness
                val backZ = zCenter - thickness
                val front3D = poly.map { (x, y) -> rotate3D(Vec3(x, y + ySpread, frontZ), rotY, rotX) }
                val back3D = poly.map { (x, y) -> rotate3D(Vec3(x, y + ySpread, backZ), rotY, rotX) }

                val frontNormalZ = rotate3D(Vec3(0f, 0f, 1f), rotY, rotX).z
                val normalX = rotate3D(Vec3(0f, 0f, 1f), rotY, rotX).x
                val facingFront = frontNormalZ >= 0f

                val front2D = front3D.map { project(it, center, radiusScale) }
                val back2D = back3D.map { project(it, center, radiusScale) }

                val rimStart = if (accentBlue) CasperSapphire else Color(0xFF3E63B8)
                val rimEnd = if (accentBlue) CasperIceBlue else Color(0xFFAEC7F7)

                for (i in poly.indices) {
                    val next = (i + 1) % poly.size
                    val avgZ = (front3D[i].z + front3D[next].z + back3D[i].z + back3D[next].z) * 0.25f
                    if (avgZ > -0.9f) {
                        val sidePath = Path().apply {
                            moveTo(front2D[i].x, front2D[i].y)
                            lineTo(front2D[next].x, front2D[next].y)
                            lineTo(back2D[next].x, back2D[next].y)
                            lineTo(back2D[i].x, back2D[i].y)
                            close()
                        }
                        val shade = ((avgZ + 0.55f) * 0.55f).coerceIn(0.28f, 1f)
                        drawPath(
                            path = sidePath,
                            color = Color(
                                red = (0.24f * shade + 0.08f).coerceIn(0f, 1f),
                                green = (0.36f * shade + 0.14f).coerceIn(0f, 1f),
                                blue = (0.64f * shade + 0.25f).coerceIn(0f, 1f),
                            ),
                        )
                    }
                }

                val facePts = if (facingFront) front2D else back2D
                val facePath = Path().apply {
                    facePts.forEachIndexed { idx, pt ->
                        if (idx == 0) moveTo(pt.x, pt.y) else lineTo(pt.x, pt.y)
                    }
                    close()
                }

                val lightShift = (normalX * 0.45f + 0.5f).coerceIn(0f, 1f)
                val faceBrush = Brush.linearGradient(
                    colors = listOf(
                        Color(0xFFFFFFFF),
                        CasperPearl,
                        Color(0xFFDDE6F7),
                        Color(0xFFB5CCFA).copy(alpha = 0.90f + 0.10f * lightShift),
                    ),
                    start = Offset(center.x - radiusScale * (1f - lightShift), center.y - radiusScale),
                    end = Offset(center.x + radiusScale * lightShift, center.y + radiusScale),
                )

                drawPath(path = facePath, brush = faceBrush)
                drawPath(
                    path = facePath,
                    brush = Brush.linearGradient(colors = listOf(rimEnd, rimStart)),
                    style = Stroke(
                        width = 2.2f,
                        cap = StrokeCap.Round,
                        join = StrokeJoin.Round,
                    ),
                )
            }

            // Piece 0: Top Casper Arch
            drawExtrudedPiece(
                poly = topPiece,
                ySpread = explode * 0.08f,
                zCenter = floatOffset + explode * 0.07f,
                thickness = 0.11f,
                accentBlue = false,
            )
            // Piece 1: Bottom Casper Bowl
            drawExtrudedPiece(
                poly = bottomPiece,
                ySpread = -explode * 0.08f,
                zCenter = -floatOffset - explode * 0.07f,
                thickness = 0.11f,
                accentBlue = true,
            )
        }
    }
}
