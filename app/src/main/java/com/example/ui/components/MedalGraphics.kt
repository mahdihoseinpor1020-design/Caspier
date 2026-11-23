package com.example.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.MedalId
import com.example.data.MedalInfo
import com.example.ui.theme.CasperAmber
import com.example.ui.theme.CasperBorder
import com.example.ui.theme.CasperDeepNight
import com.example.ui.theme.CasperEmerald
import com.example.ui.theme.CasperGold
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperMuted
import com.example.ui.theme.CasperObsidian
import com.example.ui.theme.CasperPanel
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperPlatinum
import com.example.ui.theme.CasperRose
import com.example.ui.theme.CasperSapphire
import com.example.ui.theme.CasperTextSecondary
import com.example.ui.theme.CasperTitaniumBright
import com.example.ui.theme.CasperTitaniumDark
import com.example.ui.theme.CasperTitaniumMid
import com.example.ui.theme.CasperViolet
import com.example.ui.theme.JetBrainsMonoFontFamily
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.round
import kotlin.math.sin

private data class MedalMaterialSpec(
    val rimBright: Color,
    val rimMid: Color,
    val rimDark: Color,
    val corePlate: Color,
    val accentPrimary: Color,
    val accentSecondary: Color,
    val emblemBright: Color,
    val emblemEdge: Color,
)

private fun materialSpecFor(id: MedalId, unlocked: Boolean): MedalMaterialSpec {
    if (!unlocked) {
        return MedalMaterialSpec(
            rimBright = Color(0xFF535B6B),
            rimMid = Color(0xFF343A46),
            rimDark = Color(0xFF1A1E26),
            corePlate = Color(0xFF101319),
            accentPrimary = Color(0xFF394150),
            accentSecondary = Color(0xFF282E3A),
            emblemBright = Color(0xFF5C6577),
            emblemEdge = Color(0xFF272C36),
        )
    }
    return when (id) {
        MedalId.MEMBER -> MedalMaterialSpec(
            rimBright = CasperPlatinum,
            rimMid = CasperTitaniumBright,
            rimDark = CasperTitaniumDark,
            corePlate = Color(0xFF0E131D),
            accentPrimary = CasperSapphire,
            accentSecondary = CasperIceBlue,
            emblemBright = Color.White,
            emblemEdge = CasperIceBlue,
        )
        MedalId.PIONEER -> MedalMaterialSpec(
            rimBright = Color(0xFFF5F8FF),
            rimMid = Color(0xFFA7B8D6),
            rimDark = Color(0xFF33415C),
            corePlate = Color(0xFF0B111E),
            accentPrimary = CasperIceBlue,
            accentSecondary = CasperSapphire,
            emblemBright = CasperPlatinum,
            emblemEdge = CasperSapphire,
        )
        MedalId.EXPLORER -> MedalMaterialSpec(
            rimBright = Color(0xFFEDEFF5),
            rimMid = Color(0xFF8C96A8),
            rimDark = Color(0xFF2B313C),
            corePlate = Color(0xFF121216),
            accentPrimary = CasperGold,
            accentSecondary = CasperAmber,
            emblemBright = Color(0xFFFFF4DC),
            emblemEdge = CasperGold,
        )
        MedalId.COMPANION -> MedalMaterialSpec(
            rimBright = Color(0xFFF3F5FA),
            rimMid = Color(0xFF9EA8BC),
            rimDark = Color(0xFF2E3545),
            corePlate = Color(0xFF11131B),
            accentPrimary = CasperRose,
            accentSecondary = CasperIceBlue,
            emblemBright = Color.White,
            emblemEdge = CasperRose,
        )
        MedalId.BRIGHT -> MedalMaterialSpec(
            rimBright = Color(0xFFF2F6FC),
            rimMid = Color(0xFF98A9BD),
            rimDark = Color(0xFF24333C),
            corePlate = Color(0xFF0C1618),
            accentPrimary = CasperEmerald,
            accentSecondary = CasperIceBlue,
            emblemBright = CasperPlatinum,
            emblemEdge = CasperEmerald,
        )
        MedalId.STAR -> MedalMaterialSpec(
            rimBright = Color(0xFFFFF0C2),
            rimMid = CasperGold,
            rimDark = Color(0xFF6B4811),
            corePlate = Color(0xFF0F101E),
            accentPrimary = CasperViolet,
            accentSecondary = CasperGold,
            emblemBright = Color(0xFFFFF6D6),
            emblemEdge = CasperGold,
        )
    }
}

private fun medalShapePolygon(id: MedalId, scale: Float = 1f): List<Pair<Float, Float>> {
    return when (id) {
        MedalId.MEMBER -> circlePoly(40, 0.94f * scale)
        MedalId.PIONEER, MedalId.BRIGHT -> regularPoly(6, 0.96f * scale, phase = PI / 2.0)
        MedalId.EXPLORER, MedalId.COMPANION -> listOf(
            -0.80f * scale to 0.92f * scale,
            -0.80f * scale to -0.84f * scale,
            0f to -0.44f * scale,
            0.80f * scale to -0.84f * scale,
            0.80f * scale to 0.92f * scale,
        )
        MedalId.STAR -> starPoly(5, outerR = 1.02f * scale, innerR = 0.56f * scale)
    }
}

private fun circlePoly(segments: Int, radius: Float, cx: Float = 0f, cy: Float = 0f): List<Pair<Float, Float>> =
    (0 until segments).map { i ->
        val a = i / segments.toDouble() * 2.0 * PI
        (cx + cos(a) * radius).toFloat() to (cy + sin(a) * radius).toFloat()
    }

private fun regularPoly(sides: Int, radius: Float, phase: Double = 0.0): List<Pair<Float, Float>> =
    (0 until sides).map { i ->
        val a = phase + i / sides.toDouble() * 2.0 * PI
        (cos(a) * radius).toFloat() to (sin(a) * radius).toFloat()
    }

private fun starPoly(points: Int, outerR: Float, innerR: Float): List<Pair<Float, Float>> =
    (0 until points * 2).map { i ->
        val a = PI / 2.0 + i / (points * 2.0) * 2.0 * PI
        val r = if (i % 2 == 0) outerR else innerR
        (cos(a) * r).toFloat() to (sin(a) * r).toFloat()
    }

private data class MedalSideQuad(
    val p0: Offset,
    val p1: Offset,
    val p2: Offset,
    val p3: Offset,
    val avgZ: Float,
    val shade: Float,
    val reedDarken: Boolean,
)

@Composable
fun MedalTile(
    medal: MedalInfo,
    index: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "medal_float_$index")
    val floatY by transition.animateFloat(
        initialValue = -2.5f,
        targetValue = 2.5f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 3000 + index * 280, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "medal_y",
    )

    Column(
        modifier = modifier
            .clip(MaterialTheme.shapes.medium)
            .clickable(onClick = onClick)
            .padding(vertical = 8.dp, horizontal = 4.dp)
            .testTag("medal_tile_${medal.id.key}")
            .semantics { contentDescription = "مدال ${medal.id.titleFa}" },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Medal3DCanvas(
            medalId = medal.id,
            unlocked = medal.unlocked,
            rotY = -0.28f,
            rotX = 0.16f,
            modifier = Modifier
                .fillMaxWidth(0.86f)
                .aspectRatio(1f)
                .graphicsLayer {
                    if (medal.unlocked) translationY = floatY
                },
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = medal.id.titleFa,
            style = MaterialTheme.typography.labelMedium,
            color = if (medal.unlocked) CasperPearl else CasperMuted,
            textAlign = TextAlign.Center,
            maxLines = 1,
        )
    }
}

@Composable
fun Medal3DCanvas(
    medalId: MedalId,
    unlocked: Boolean,
    rotY: Float,
    rotX: Float,
    modifier: Modifier = Modifier,
) {
    val spec = remember(medalId, unlocked) { materialSpecFor(medalId, unlocked) }
    val outerPoly = remember(medalId) { medalShapePolygon(medalId, 1f) }
    val bezelInnerPoly = remember(medalId) { medalShapePolygon(medalId, 0.85f) }
    val recessedCorePoly = remember(medalId) { medalShapePolygon(medalId, 0.78f) }
    val reverseLatheOuter = remember { circlePoly(32, 0.56f) }
    val reverseLatheInner = remember { circlePoly(28, 0.42f) }
    val isCcw = remember(outerPoly) { signedArea2D(outerPoly) > 0f }

    Canvas(modifier = modifier) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val scale = size.minDimension * 0.43f

        fun proj(x: Float, y: Float, z: Float): Offset =
            project3D(rotate3D(Vec3(x, y, z), rotY, rotX), center, scale, depthFactor = 0.20f)

        fun polyToPath(poly: List<Pair<Float, Float>>, z: Float, mirrorX: Boolean = false): Path =
            Path().apply {
                poly.forEachIndexed { idx, (x, y) ->
                    val px = if (mirrorX) -x else x
                    val pt = proj(px, y, z)
                    if (idx == 0) moveTo(pt.x, pt.y) else lineTo(pt.x, pt.y)
                }
                close()
            }

        if (unlocked) {
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(spec.accentPrimary.copy(alpha = 0.20f), Color.Transparent),
                    center = center,
                    radius = size.minDimension * 0.50f,
                ),
                center = center,
                radius = size.minDimension * 0.50f,
            )
        }

        val halfThick = 0.088f
        val front3D = outerPoly.map { (x, y) -> rotate3D(Vec3(x, y, halfThick), rotY, rotX) }
        val back3D = outerPoly.map { (x, y) -> rotate3D(Vec3(x, y, -halfThick), rotY, rotX) }
        val front2D = front3D.map { project3D(it, center, scale, depthFactor = 0.20f) }
        val back2D = back3D.map { project3D(it, center, scale, depthFactor = 0.20f) }

        val keyLight = Vec3(0.42f, 0.56f, 0.71f)
        val sideQuads = ArrayList<MedalSideQuad>(outerPoly.size)
        for (i in outerPoly.indices) {
            val next = (i + 1) % outerPoly.size
            val localN = normalizedEdgeNormal3D(
                Vec3(outerPoly[i].first, outerPoly[i].second, 0f),
                Vec3(outerPoly[next].first, outerPoly[next].second, 0f),
                isCcw = isCcw,
            )
            val worldN = rotate3D(localN, rotY, rotX)
            val dot = (worldN.x * keyLight.x + worldN.y * keyLight.y + worldN.z * keyLight.z)
            val shade = (dot * 0.5f + 0.5f).coerceIn(0f, 1f)
            val avgZ = (front3D[i].z + front3D[next].z + back3D[i].z + back3D[next].z) * 0.25f
            sideQuads.add(
                MedalSideQuad(
                    p0 = front2D[i],
                    p1 = front2D[next],
                    p2 = back2D[next],
                    p3 = back2D[i],
                    avgZ = avgZ,
                    shade = shade,
                    reedDarken = (i % 2 == 1),
                )
            )
        }

        // Draw milled metallic edges sorted back-to-front (Painter's algorithm)
        sideQuads.sortBy { it.avgZ }
        for (q in sideQuads) {
            val baseMetal = lerp(spec.rimDark, spec.rimBright, q.shade * 0.88f)
            val finalSide = if (q.reedDarken) lerp(baseMetal, spec.rimDark, 0.22f) else baseMetal
            val qp = Path().apply {
                moveTo(q.p0.x, q.p0.y)
                lineTo(q.p1.x, q.p1.y)
                lineTo(q.p2.x, q.p2.y)
                lineTo(q.p3.x, q.p3.y)
                close()
            }
            drawPath(qp, color = finalSide)
        }

        val normal = rotate3D(Vec3(0f, 0f, 1f), rotY, rotX)
        val facingFront = normal.z >= 0f
        val tiltX = (normal.x * 0.5f).coerceIn(-0.55f, 0.55f)
        val tiltY = (normal.y * 0.5f).coerceIn(-0.55f, 0.55f)
        val glint = (0.48f + tiltX * 0.55f).coerceIn(0.18f, 0.82f)

        if (facingFront) {
            // 1. Machined Metallic Outer Bevel Plate
            val frontRimPath = polyToPath(outerPoly, halfThick)
            val rimBrush = Brush.linearGradient(
                colorStops = arrayOf(
                    0f to spec.rimDark,
                    (glint - 0.18f).coerceAtLeast(0.05f) to spec.rimMid,
                    glint to spec.rimBright,
                    (glint + 0.18f).coerceAtMost(0.95f) to spec.rimMid,
                    1f to spec.rimDark,
                ),
                start = Offset(center.x - scale * (1f - tiltX * 0.35f), center.y - scale * (1f + tiltY * 0.35f)),
                end = Offset(center.x + scale * (1f + tiltX * 0.35f), center.y + scale * (1f - tiltY * 0.35f)),
            )
            drawPath(frontRimPath, brush = rimBrush)
            drawPath(
                path = frontRimPath,
                color = spec.rimBright.copy(alpha = 0.80f),
                style = Stroke(width = 2.0f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )

            // 2. Stepped Inner Chamfer & Recessed Matte Obsidian Core
            val bezelRingPath = polyToPath(bezelInnerPoly, halfThick + 0.002f)
            drawPath(
                path = bezelRingPath,
                color = spec.rimDark.copy(alpha = 0.72f),
                style = Stroke(width = 1.6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )

            val corePath = polyToPath(recessedCorePoly, halfThick + 0.004f)
            val coreBrush = Brush.linearGradient(
                colors = listOf(
                    spec.corePlate,
                    lerp(spec.corePlate, CasperTitaniumDark, 0.35f),
                    spec.corePlate,
                ),
                start = Offset(center.x - scale * 0.6f, center.y - scale * 0.6f),
                end = Offset(center.x + scale * 0.6f, center.y + scale * 0.6f),
            )
            drawPath(corePath, brush = coreBrush)
            drawPath(
                path = corePath,
                color = spec.rimMid.copy(alpha = 0.45f),
                style = Stroke(width = 1.2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )

            // 3. True 3D-Projected Relief Inlays (NO flat drawCircle!)
            val emblemOffsetY = if (medalId == MedalId.EXPLORER || medalId == MedalId.COMPANION) 0.12f else 0f
            draw3DObverseInlay(
                medalId = medalId,
                spec = spec,
                inlayZ = halfThick + 0.010f,
                offsetY = emblemOffsetY,
                proj = ::proj,
                polyToPath = { p, z -> polyToPath(p, z, false) },
            )

            // 4. Sculpted Raised Casper Relief Crest (shadow base + 3D raised metal plate)
            val emblemScale = 0.36f
            drawEmblemPiece(
                poly = CasperLogoGeometry.topArch,
                scaleFactor = emblemScale,
                offsetY = emblemOffsetY,
                shadowZ = halfThick + 0.014f,
                topZ = halfThick + 0.032f,
                spec = spec,
                proj = ::proj,
            )
            drawEmblemPiece(
                poly = CasperLogoGeometry.bottomBowl,
                scaleFactor = emblemScale,
                offsetY = emblemOffsetY,
                shadowZ = halfThick + 0.014f,
                topZ = halfThick + 0.032f,
                spec = spec,
                proj = ::proj,
            )
        } else {
            // REVERSE / BACK FACE: Brushed Metallic Hallmark Plate + Lathe Rings (Zero Obverse Overlap)
            val backRimPath = polyToPath(outerPoly, -halfThick)
            val backMetalBrush = Brush.linearGradient(
                colorStops = arrayOf(
                    0f to spec.rimDark,
                    (1f - glint) to spec.rimMid,
                    1f to spec.rimDark,
                ),
                start = Offset(center.x - scale, center.y - scale),
                end = Offset(center.x + scale, center.y + scale),
            )
            drawPath(backRimPath, brush = backMetalBrush)
            drawPath(
                path = backRimPath,
                color = spec.rimBright.copy(alpha = 0.55f),
                style = Stroke(width = 1.8f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )

            val backCorePath = polyToPath(recessedCorePoly, -halfThick - 0.003f)
            drawPath(backCorePath, color = lerp(spec.corePlate, spec.rimDark, 0.38f))

            // Concentric precision lathe rings
            drawPath(
                path = polyToPath(reverseLatheOuter, -halfThick - 0.006f),
                color = spec.rimBright.copy(alpha = 0.35f),
                style = Stroke(width = 1.4f),
            )
            drawPath(
                path = polyToPath(reverseLatheInner, -halfThick - 0.008f),
                color = spec.accentPrimary.copy(alpha = if (unlocked) 0.55f else 0.22f),
                style = Stroke(width = 1.6f),
            )

            // Recessed mirrored Casper hallmark stamped into reverse face
            val markScale = 0.25f
            listOf(CasperLogoGeometry.topArch, CasperLogoGeometry.bottomBowl).forEach { part ->
                val hallmark = Path().apply {
                    part.forEachIndexed { idx, (x, y) ->
                        val p = proj(-x * markScale, y * markScale, -halfThick - 0.012f)
                        if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
                    }
                    close()
                }
                drawPath(hallmark, color = spec.rimMid.copy(alpha = 0.42f))
                drawPath(hallmark, color = spec.rimDark, style = Stroke(width = 1.0f))
            }
        }
    }
}

private fun DrawScope.draw3DObverseInlay(
    medalId: MedalId,
    spec: MedalMaterialSpec,
    inlayZ: Float,
    offsetY: Float,
    proj: (Float, Float, Float) -> Offset,
    polyToPath: (List<Pair<Float, Float>>, Float) -> Path,
) {
    when (medalId) {
        MedalId.MEMBER -> {
            val outerRing = circlePoly(36, 0.56f)
            val innerDisc = circlePoly(32, 0.44f)
            val outerPath = polyToPath(outerRing, inlayZ)
            val innerPath = polyToPath(innerDisc, inlayZ + 0.005f)
            drawPath(outerPath, color = spec.accentPrimary.copy(alpha = 0.30f))
            drawPath(outerPath, color = spec.accentSecondary.copy(alpha = 0.78f), style = Stroke(width = 2.0f))
            drawPath(innerPath, color = spec.corePlate)
            drawPath(innerPath, color = spec.accentPrimary, style = Stroke(width = 1.6f))
        }
        MedalId.PIONEER -> {
            val hex = regularPoly(6, 0.55f, phase = PI / 2.0)
            val ring = circlePoly(32, 0.42f)
            val hexPath = polyToPath(hex, inlayZ)
            drawPath(hexPath, color = spec.accentSecondary.copy(alpha = 0.25f))
            drawPath(hexPath, color = spec.accentPrimary.copy(alpha = 0.75f), style = Stroke(width = 1.8f))
            drawPath(polyToPath(ring, inlayZ + 0.004f), color = spec.accentPrimary.copy(alpha = 0.45f), style = Stroke(width = 1.2f))
        }
        MedalId.EXPLORER -> {
            val outerRing = circlePoly(32, 0.45f, cy = offsetY)
            val keyholeBottom = listOf(
                -0.14f to (offsetY - 0.14f),
                0.14f to (offsetY - 0.14f),
                0.20f to (offsetY - 0.52f),
                -0.20f to (offsetY - 0.52f),
            )
            drawPath(polyToPath(keyholeBottom, inlayZ), color = spec.accentSecondary.copy(alpha = 0.78f))
            val ringPath = polyToPath(outerRing, inlayZ + 0.004f)
            drawPath(ringPath, color = spec.accentPrimary.copy(alpha = 0.28f))
            drawPath(ringPath, color = spec.accentPrimary, style = Stroke(width = 2.0f))
        }
        MedalId.COMPANION -> {
            val leftOrbit = circlePoly(28, 0.34f, cx = -0.17f, cy = offsetY)
            val rightOrbit = circlePoly(28, 0.34f, cx = 0.17f, cy = offsetY)
            val lp = polyToPath(leftOrbit, inlayZ)
            val rp = polyToPath(rightOrbit, inlayZ + 0.003f)
            drawPath(lp, color = spec.accentPrimary.copy(alpha = 0.24f))
            drawPath(lp, color = spec.accentPrimary.copy(alpha = 0.85f), style = Stroke(width = 1.8f))
            drawPath(rp, color = spec.accentSecondary.copy(alpha = 0.22f))
            drawPath(rp, color = spec.accentSecondary.copy(alpha = 0.85f), style = Stroke(width = 1.8f))
        }
        MedalId.BRIGHT -> {
            val octagram = starPoly(8, outerR = 0.58f, innerR = 0.34f)
            val sp = polyToPath(octagram, inlayZ)
            drawPath(sp, color = spec.accentPrimary.copy(alpha = 0.26f))
            drawPath(sp, color = spec.accentPrimary.copy(alpha = 0.88f), style = Stroke(width = 1.8f))
            val innerRing = polyToPath(circlePoly(28, 0.33f), inlayZ + 0.004f)
            drawPath(innerRing, color = spec.corePlate)
            drawPath(innerRing, color = spec.accentSecondary.copy(alpha = 0.70f), style = Stroke(width = 1.4f))
        }
        MedalId.STAR -> {
            val starInlay = starPoly(5, outerR = 0.62f, innerR = 0.31f)
            val sp = polyToPath(starInlay, inlayZ)
            drawPath(sp, color = spec.accentPrimary.copy(alpha = 0.38f))
            drawPath(sp, color = spec.accentSecondary.copy(alpha = 0.90f), style = Stroke(width = 2.0f))
            val centerOrb = proj(0f, 0f, inlayZ + 0.004f)
            val ringPath = polyToPath(circlePoly(28, 0.33f), inlayZ + 0.005f)
            drawPath(ringPath, color = spec.corePlate)
            drawPath(ringPath, color = spec.accentSecondary.copy(alpha = 0.65f), style = Stroke(width = 1.3f))
            // keep centerOrb unused warning away if needed
            if (centerOrb.x.isNaN()) Unit
        }
    }
}

private fun DrawScope.drawEmblemPiece(
    poly: List<Pair<Float, Float>>,
    scaleFactor: Float,
    offsetY: Float,
    shadowZ: Float,
    topZ: Float,
    spec: MedalMaterialSpec,
    proj: (Float, Float, Float) -> Offset,
) {
    val shadowPath = Path().apply {
        poly.forEachIndexed { idx, (x, y) ->
            val p = proj(x * scaleFactor, y * scaleFactor + offsetY, shadowZ)
            if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
        }
        close()
    }
    val topPath = Path().apply {
        poly.forEachIndexed { idx, (x, y) ->
            val p = proj(x * scaleFactor, y * scaleFactor + offsetY, topZ)
            if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
        }
        close()
    }
    drawPath(shadowPath, color = spec.rimDark)
    drawPath(topPath, color = spec.emblemBright)
    drawPath(
        path = topPath,
        color = spec.emblemEdge.copy(alpha = 0.85f),
        style = Stroke(width = 1.4f, cap = StrokeCap.Round, join = StrokeJoin.Round),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MedalInspectorSheet(
    medal: MedalInfo,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptic = LocalHapticFeedback.current
    var rotY by remember { mutableFloatStateOf(-0.45f) }
    var rotX by remember { mutableFloatStateOf(0.12f) }
    var velY by remember { mutableFloatStateOf(0f) }
    var velX by remember { mutableFloatStateOf(0f) }
    var down by remember { mutableStateOf(false) }
    var timeSec by remember { mutableFloatStateOf(0f) }

    LaunchedEffect(medal.id) {
        rotY = -0.85f
        rotX = 0.12f
        velY = 0f
        velX = 0f
        var lastNanos = 0L
        val tau = (2.0 * PI).toFloat()
        while (true) {
            withFrameNanos { now ->
                if (lastNanos == 0L) lastNanos = now
                val dt = ((now - lastNanos) / 1_000_000_000f).coerceIn(0.001f, 0.05f)
                lastNanos = now
                timeSec += dt
                if (!down) {
                    if (abs(velY) > 0.65f) {
                        rotY += velY * dt
                        rotX = (rotX + velX * dt).coerceIn(-1.15f, 1.15f)
                        velY *= (1f - 2.1f * dt).coerceIn(0.82f, 0.99f)
                        velX *= (1f - 2.8f * dt).coerceIn(0.82f, 0.99f)
                    } else {
                        val restY = round(rotY / tau) * tau + sin(timeSec * 0.65f) * 0.24f
                        val restX = sin(timeSec * 0.45f) * 0.08f + 0.08f
                        velY += ((restY - rotY) * 5f - velY * 2.6f) * dt
                        velX += ((restX - rotX) * 5f - velX * 2.6f) * dt
                        rotY += velY * dt
                        rotX = (rotX + velX * dt).coerceIn(-1.15f, 1.15f)
                    }
                }
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = CasperPanel,
        contentColor = CasperPearl,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(bottom = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    shape = CircleShape,
                    color = if (medal.unlocked) CasperSapphire.copy(alpha = 0.20f) else CasperDeepNight,
                    border = BorderStroke(
                        width = 1.dp,
                        color = if (medal.unlocked) CasperIceBlue.copy(alpha = 0.55f) else CasperBorder,
                    ),
                ) {
                    Text(
                        text = if (medal.unlocked) "نشان فعال" else "قفل",
                        style = MaterialTheme.typography.labelMedium,
                        color = if (medal.unlocked) CasperIceBlue else CasperMuted,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                    )
                }

                Text(
                    text = medal.id.editionCode,
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontFamily = JetBrainsMonoFontFamily,
                        letterSpacing = 1.5.sp,
                        fontWeight = FontWeight.Medium,
                    ),
                    color = CasperMuted,
                )
            }

            Box(
                modifier = Modifier
                    .size(228.dp)
                    .pointerInput(Unit) {
                        detectDragGestures(
                            onDragStart = {
                                down = true
                                velY = 0f
                                velX = 0f
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            },
                            onDragEnd = { down = false },
                            onDragCancel = { down = false },
                            onDrag = { change, dragAmount ->
                                change.consume()
                                rotY += dragAmount.x * 0.0135f
                                rotX = (rotX - dragAmount.y * 0.010f).coerceIn(-1.15f, 1.15f)
                                velY = velY * 0.55f + dragAmount.x * 0.34f
                                velX = velX * 0.55f - dragAmount.y * 0.24f
                            },
                        )
                    },
                contentAlignment = Alignment.Center,
            ) {
                Medal3DCanvas(
                    medalId = medal.id,
                    unlocked = medal.unlocked,
                    rotY = rotY,
                    rotX = rotX,
                    modifier = Modifier.fillMaxSize(),
                )
            }

            Text(
                text = "برای بررسی ۳۶۰ درجه مدال را بکشید",
                style = MaterialTheme.typography.labelMedium,
                color = CasperMuted.copy(alpha = 0.78f),
            )

            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = medal.id.titleFa,
                style = MaterialTheme.typography.headlineMedium,
                color = CasperPearl,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = if (medal.unlocked) medal.id.storyFa else "شرط دریافت: ${medal.hintFa}",
                style = MaterialTheme.typography.bodyMedium,
                color = CasperTextSecondary,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(20.dp))
            Button(
                onClick = onDismiss,
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0x18FFFFFF),
                    contentColor = CasperPearl,
                ),
                border = BorderStroke(1.dp, CasperBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("close_medal_sheet_button"),
            ) {
                Text("بستن")
            }
        }
    }
}
