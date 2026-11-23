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
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperObsidian
import com.example.ui.theme.CasperPlatinum
import com.example.ui.theme.CasperSapphire
import com.example.ui.theme.CasperTitaniumBright
import com.example.ui.theme.CasperTitaniumDark
import com.example.ui.theme.CasperTitaniumMid
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt

internal data class Vec3(val x: Float, val y: Float, val z: Float)

internal fun rotate3D(p: Vec3, ry: Float, rx: Float): Vec3 {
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

internal fun project3D(p: Vec3, center: Offset, scale: Float, depthFactor: Float = 0.22f): Offset {
    val perspective = 1f / (1f - p.z * depthFactor).coerceAtLeast(0.45f)
    return Offset(
        x = center.x + p.x * scale * perspective,
        y = center.y - p.y * scale * perspective,
    )
}

internal fun signedArea2D(poly: List<Pair<Float, Float>>): Float {
    var area = 0f
    for (i in poly.indices) {
        val (x1, y1) = poly[i]
        val (x2, y2) = poly[(i + 1) % poly.size]
        area += (x1 * y2 - x2 * y1)
    }
    return area * 0.5f
}

internal fun normalizedEdgeNormal3D(
    a: Vec3,
    b: Vec3,
    isCcw: Boolean,
): Vec3 {
    val dx = b.x - a.x
    val dy = b.y - a.y
    val len = sqrt(dx * dx + dy * dy).coerceAtLeast(1e-5f)
    return if (isCcw) {
        Vec3(dy / len, -dx / len, 0f)
    } else {
        Vec3(-dy / len, dx / len, 0f)
    }
}

private data class LogoSideQuad(
    val p0: Offset,
    val p1: Offset,
    val p2: Offset,
    val p3: Offset,
    val avgZ: Float,
    val lightDot: Float,
    val highlightDot: Float,
)

private data class LogoPieceRender(
    val poly: List<Pair<Float, Float>>,
    val ySpread: Float,
    val zCenter: Float,
    val thickness: Float,
    val isBottomBowl: Boolean,
    val centerDepth: Float,
)

@Composable
fun InteractiveCasperLogo(
    onTapBurst: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = 220.dp,
) {
    val haptic = LocalHapticFeedback.current
    var rotY by remember { mutableFloatStateOf(0.24f) }
    var rotX by remember { mutableFloatStateOf(0.08f) }
    var velY by remember { mutableFloatStateOf(0f) }
    var velX by remember { mutableFloatStateOf(0f) }
    var scale by remember { mutableFloatStateOf(0.92f) }
    var scaleVel by remember { mutableFloatStateOf(0f) }
    var explode by remember { mutableFloatStateOf(0f) }
    var explodeVel by remember { mutableFloatStateOf(0f) }
    var isPressed by remember { mutableStateOf(false) }
    var idleTime by remember { mutableFloatStateOf(0f) }

    val topPiece = remember { CasperLogoGeometry.topArch }
    val bottomPiece = remember { CasperLogoGeometry.bottomBowl }
    val topIsCcw = remember(topPiece) { signedArea2D(topPiece) > 0f }
    val bottomIsCcw = remember(bottomPiece) { signedArea2D(bottomPiece) > 0f }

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
                    val speedMag = abs(velY)
                    if (speedMag > 0.7f) {
                        rotY += velY * dt
                        rotX = (rotX + velX * dt).coerceIn(-1.15f, 1.15f)
                        velY *= (1f - 2.2f * dt).coerceIn(0.8f, 0.99f)
                        velX *= (1f - 3.0f * dt).coerceIn(0.8f, 0.99f)
                    } else {
                        val restY = round(rotY / tau) * tau + sin(idleTime * 0.62f) * 0.24f
                        val restX = sin(idleTime * 0.46f) * 0.08f + 0.05f
                        velY += ((restY - rotY) * 4.5f - velY * 2.8f) * dt
                        velX += ((restX - rotX) * 4.5f - velX * 2.8f) * dt
                        rotY += velY * dt
                        rotX = (rotX + velX * dt).coerceIn(-1.15f, 1.15f)
                    }
                }

                val targetScale = if (isPressed) 0.95f else 1f
                scaleVel += ((targetScale - scale) * 95f - scaleVel * 10f) * dt
                scale += scaleVel * dt

                val targetExplode = if (isPressed) 0.40f else 0f
                explodeVel += ((targetExplode - explode) * 80f - explodeVel * 9f) * dt
                explode += explodeVel * dt
            }
        }
    }

    Box(
        modifier = modifier
            .size(size)
            .testTag("casper_3d_logo")
            .semantics { contentDescription = "نشان سه‌بعدی فلزی کاسپیر" }
            .pointerInput(Unit) {
                detectTapGestures(
                    onTap = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        scaleVel = -1.9f
                        velY += 5.4f
                        explodeVel = 3.2f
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
                        rotY += dragAmount.x * 0.0115f
                        rotX = (rotX - dragAmount.y * 0.009f).coerceIn(-1.15f, 1.15f)
                        velY = velY * 0.55f + dragAmount.x * 0.30f
                        velX = velX * 0.55f - dragAmount.y * 0.22f
                    },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val center = Offset(this.size.width / 2f, this.size.height / 2f)
            val radiusScale = this.size.minDimension * 0.44f * scale
            val floatOffset = sin(idleTime * 1.15f) * 0.022f

            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        CasperSapphire.copy(alpha = if (isPressed) 0.36f else 0.22f),
                        Color.Transparent,
                    ),
                    center = center,
                    radius = this.size.minDimension * 0.55f,
                ),
                center = center,
                radius = this.size.minDimension * 0.55f,
            )

            val pieces = listOf(
                LogoPieceRender(
                    poly = topPiece,
                    ySpread = explode * 0.075f,
                    zCenter = floatOffset + explode * 0.055f,
                    thickness = 0.115f,
                    isBottomBowl = false,
                    centerDepth = rotate3D(
                        Vec3(0f, 0.28f + explode * 0.075f, floatOffset + explode * 0.055f),
                        rotY,
                        rotX,
                    ).z,
                ),
                LogoPieceRender(
                    poly = bottomPiece,
                    ySpread = -explode * 0.075f,
                    zCenter = -floatOffset - explode * 0.055f,
                    thickness = 0.115f,
                    isBottomBowl = true,
                    centerDepth = rotate3D(
                        Vec3(0f, -0.34f - explode * 0.075f, -floatOffset - explode * 0.055f),
                        rotY,
                        rotX,
                    ).z,
                ),
            ).sortedBy { it.centerDepth }

            val keyLight = Vec3(0.45f, 0.58f, 0.68f)
            val rimLight = Vec3(-0.62f, -0.30f, 0.72f)
            val faceNormal = rotate3D(Vec3(0f, 0f, 1f), rotY, rotX)
            val facingFront = faceNormal.z >= 0f

            for (piece in pieces) {
                drawMetallicLogoPiece(
                    piece = piece,
                    isCcw = if (piece.isBottomBowl) bottomIsCcw else topIsCcw,
                    rotY = rotY,
                    rotX = rotX,
                    center = center,
                    radiusScale = radiusScale,
                    keyLight = keyLight,
                    rimLight = rimLight,
                    faceNormal = faceNormal,
                    facingFront = facingFront,
                )
            }
        }
    }
}

private fun DrawScope.drawMetallicLogoPiece(
    piece: LogoPieceRender,
    isCcw: Boolean,
    rotY: Float,
    rotX: Float,
    center: Offset,
    radiusScale: Float,
    keyLight: Vec3,
    rimLight: Vec3,
    faceNormal: Vec3,
    facingFront: Boolean,
) {
    val poly = piece.poly
    val frontZ = piece.zCenter + piece.thickness
    val backZ = piece.zCenter - piece.thickness

    val front3D = poly.map { (x, y) -> rotate3D(Vec3(x, y + piece.ySpread, frontZ), rotY, rotX) }
    val back3D = poly.map { (x, y) -> rotate3D(Vec3(x, y + piece.ySpread, backZ), rotY, rotX) }
    val front2D = front3D.map { project3D(it, center, radiusScale) }
    val back2D = back3D.map { project3D(it, center, radiusScale) }

    val quads = ArrayList<LogoSideQuad>(poly.size)
    for (i in poly.indices) {
        val next = (i + 1) % poly.size
        val localN = normalizedEdgeNormal3D(
            Vec3(poly[i].first, poly[i].second, 0f),
            Vec3(poly[next].first, poly[next].second, 0f),
            isCcw = isCcw,
        )
        val worldN = rotate3D(localN, rotY, rotX)
        val dotKey = (worldN.x * keyLight.x + worldN.y * keyLight.y + worldN.z * keyLight.z)
        val dotRim = (worldN.x * rimLight.x + worldN.y * rimLight.y + worldN.z * rimLight.z)
        val avgZ = (front3D[i].z + front3D[next].z + back3D[i].z + back3D[next].z) * 0.25f
        quads.add(
            LogoSideQuad(
                p0 = front2D[i],
                p1 = front2D[next],
                p2 = back2D[next],
                p3 = back2D[i],
                avgZ = avgZ,
                lightDot = dotKey,
                highlightDot = dotRim,
            )
        )
    }

    // Painter's algorithm: draw farthest side walls first
    quads.sortBy { it.avgZ }
    for (q in quads) {
        val t = ((q.lightDot * 0.5f + 0.5f)).coerceIn(0f, 1f)
        val rimBounce = q.highlightDot.coerceIn(0f, 1f) * 0.35f
        val baseSide = lerp(CasperTitaniumDark, CasperTitaniumBright, t * 0.85f)
        val tinted = if (piece.isBottomBowl) {
            lerp(baseSide, CasperSapphire, 0.24f + rimBounce * 0.45f)
        } else {
            lerp(baseSide, CasperIceBlue, rimBounce * 0.55f)
        }
        val quadPath = Path().apply {
            moveTo(q.p0.x, q.p0.y)
            lineTo(q.p1.x, q.p1.y)
            lineTo(q.p2.x, q.p2.y)
            lineTo(q.p3.x, q.p3.y)
            close()
        }
        drawPath(path = quadPath, color = tinted)
    }

    // Visible cap face (front or back, never both)
    val facePts = if (facingFront) front2D else back2D
    val facePath = Path().apply {
        facePts.forEachIndexed { idx, pt ->
            if (idx == 0) moveTo(pt.x, pt.y) else lineTo(pt.x, pt.y)
        }
        close()
    }

    val capZ = if (facingFront) frontZ else backZ
    val insetPts = poly.map { (x, y) ->
        val cx = if (piece.isBottomBowl) 0f else -0.08f
        val cy = if (piece.isBottomBowl) -0.34f else 0.31f
        val ix = cx + (x - cx) * 0.87f
        val iy = cy + (y - cy) * 0.85f
        project3D(rotate3D(Vec3(ix, iy + piece.ySpread, capZ), rotY, rotX), center, radiusScale)
    }
    val insetPath = Path().apply {
        insetPts.forEachIndexed { idx, pt ->
            if (idx == 0) moveTo(pt.x, pt.y) else lineTo(pt.x, pt.y)
        }
        close()
    }

    val tiltX = (faceNormal.x * 0.55f).coerceIn(-0.6f, 0.6f)
    val tiltY = (faceNormal.y * 0.55f).coerceIn(-0.6f, 0.6f)
    val glintPos = (0.5f + tiltX * 0.6f).coerceIn(0.15f, 0.85f)

    if (facingFront) {
        val faceBrush = Brush.linearGradient(
            colorStops = arrayOf(
                0f to Color(0xFFB5C2D8),
                (glintPos - 0.16f).coerceAtLeast(0.05f) to CasperPlatinum,
                glintPos to Color.White,
                (glintPos + 0.18f).coerceAtMost(0.95f) to Color(0xFFDCE7FB),
                1f to if (piece.isBottomBowl) Color(0xFF7D9AD6) else Color(0xFF8C9AB2),
            ),
            start = Offset(center.x - radiusScale * (1f - tiltX * 0.4f), center.y - radiusScale * (1f + tiltY * 0.4f)),
            end = Offset(center.x + radiusScale * (1f + tiltX * 0.4f), center.y + radiusScale * (1f - tiltY * 0.4f)),
        )
        drawPath(path = facePath, brush = faceBrush)

        // Recessed inner obsidian-titanium brushed groove for CNC watchmaker precision
        drawPath(
            path = insetPath,
            color = if (piece.isBottomBowl) CasperSapphire.copy(alpha = 0.22f) else CasperTitaniumMid.copy(alpha = 0.20f),
            style = Stroke(width = 1.6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )

        // Chrome chamfer rim
        drawPath(
            path = facePath,
            brush = Brush.linearGradient(
                colors = listOf(
                    Color.White.copy(alpha = 0.92f),
                    if (piece.isBottomBowl) CasperIceBlue else CasperTitaniumBright,
                    CasperTitaniumDark.copy(alpha = 0.85f),
                ),
            ),
            style = Stroke(width = 2.4f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    } else {
        // Intentional matte obsidian + brushed titanium backplate
        val backBrush = Brush.linearGradient(
            colors = listOf(
                Color(0xFF171D28),
                CasperObsidian,
                Color(0xFF202838),
            ),
            start = Offset(center.x - radiusScale, center.y - radiusScale),
            end = Offset(center.x + radiusScale, center.y + radiusScale),
        )
        drawPath(path = facePath, brush = backBrush)
        drawPath(
            path = insetPath,
            color = CasperSapphire.copy(alpha = 0.42f),
            style = Stroke(width = 1.6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
        drawPath(
            path = facePath,
            brush = Brush.linearGradient(
                colors = listOf(CasperTitaniumBright, CasperTitaniumDark, CasperIceBlue.copy(alpha = 0.7f)),
            ),
            style = Stroke(width = 2.2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}
