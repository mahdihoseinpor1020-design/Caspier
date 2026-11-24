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
import com.example.ui.theme.CasperBorder
import com.example.ui.theme.CasperDeepNight
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperMuted
import com.example.ui.theme.CasperPanel
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperSapphire
import com.example.ui.theme.CasperTextSecondary
import com.example.ui.theme.CasperTitaniumDark
import com.example.ui.theme.JetBrainsMonoFontFamily
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sin

private data class MedalInlaySpec(
    val poly: List<Pair<Float, Float>>,
    val color: Color,
    val metallic: Float,
)

private data class MedalBlueprint(
    val outerPoly: List<Pair<Float, Float>>,
    val innerPlatePoly: List<Pair<Float, Float>>,
    val inlays: List<MedalInlaySpec>,
    val rimRgb: Color,
    val plateRgb: Color,
    val emblemRgb: Color,
    val accentRgb: Color,
    val emblemScale: Float,
    val emblemOffsetX: Float,
    val emblemOffsetY: Float,
    val hasReeding: Boolean = true,
)

private data class MedalMaterialSpec(
    val rimBright: Color,
    val rimMid: Color,
    val rimDark: Color,
    val corePlate: Color,
    val emblemBright: Color,
    val emblemEdge: Color,
    val accentGlow: Color,
    val inlays: List<MedalInlaySpec>,
)

// Exact Mini App MD colors (RGB triples converted cleanly to Color)
private val MINI_PLAT = Color(0.92f, 0.94f, 0.98f)
private val MINI_TITAN = Color(0.64f, 0.70f, 0.80f)
private val MINI_GOLD = Color(0.95f, 0.76f, 0.35f)
private val MINI_OBS = Color(0.055f, 0.075f, 0.114f)

private fun scalePoly(
    poly: List<Pair<Float, Float>>,
    scale: Float,
    dx: Float = 0f,
    dy: Float = 0f,
): List<Pair<Float, Float>> =
    poly.map { (x, y) -> (x * scale + dx) to (y * scale + dy) }

private fun circlePoly(
    radius: Float,
    cx: Float = 0f,
    cy: Float = 0f,
    segments: Int = 64,
): List<Pair<Float, Float>> =
    (0 until segments).map { i ->
        val a = i / segments.toDouble() * 2.0 * PI
        (cx + cos(a) * radius).toFloat() to (cy + sin(a) * radius).toFloat()
    }

/**
 * Exact quadratic Bezier corner-smoothing algorithm ported 1-to-1 from Mini App `rnd(Pq, rad)`.
 */
private fun roundPolygon(
    poly: List<Pair<Float, Float>>,
    radii: List<Float>,
    steps: Int = 6,
): List<Pair<Float, Float>> {
    val n = poly.size
    val out = ArrayList<Pair<Float, Float>>(n * (steps + 1))
    for (i in 0 until n) {
        val a = poly[(i + n - 1) % n]
        val b = poly[i]
        val c = poly[(i + 1) % n]
        val l1 = hypot(a.first - b.first, a.second - b.second).coerceAtLeast(1e-5f)
        val l2 = hypot(c.first - b.first, c.second - b.second).coerceAtLeast(1e-5f)
        val r = radii[i % radii.size]
        val t1 = min(r, l1 * 0.45f)
        val t2 = min(r, l2 * 0.45f)
        val p1x = b.first + (a.first - b.first) / l1 * t1
        val p1y = b.second + (a.second - b.second) / l1 * t1
        val p2x = b.first + (c.first - b.first) / l2 * t2
        val p2y = b.second + (c.second - b.second) / l2 * t2
        for (k in 0..steps) {
            val u = k / steps.toFloat()
            val w = 1f - u
            val x = w * w * p1x + 2f * w * u * b.first + u * u * p2x
            val y = w * w * p1y + 2f * w * u * b.second + u * u * p2y
            out.add(x to y)
        }
    }
    return out
}

private fun roundPolygonUniform(poly: List<Pair<Float, Float>>, radius: Float): List<Pair<Float, Float>> =
    roundPolygon(poly, List(poly.size) { radius })

private fun polyStarRounded(outerR: Float, innerR: Float): List<Pair<Float, Float>> {
    val raw = (0 until 10).map { i ->
        val a = PI / 2.0 + i / 10.0 * 2.0 * PI
        val rr = if (i % 2 == 0) outerR else innerR
        (cos(a) * rr).toFloat() to (sin(a) * rr).toFloat()
    }
    return roundPolygonUniform(raw, 0.07f)
}

private fun hexRounded(): List<Pair<Float, Float>> {
    val raw = (0 until 6).map { i ->
        val a = PI / 2.0 + i / 6.0 * 2.0 * PI
        (cos(a) * 1.03f).toFloat() to (sin(a) * 1.03f).toFloat()
    }
    return roundPolygonUniform(raw, 0.18f)
}

private fun bannerRounded(): List<Pair<Float, Float>> {
    val raw = listOf(
        -0.88f to 1.02f,
        -0.88f to -0.96f,
        0f to -0.48f,
        0.88f to -0.96f,
        0.88f to 1.02f,
    )
    return roundPolygon(raw, listOf(0.18f, 0.09f, 0.07f, 0.09f, 0.18f))
}

private val SHAPE_DISC by lazy { circlePoly(1f, 0f, 0f) }
private val SHAPE_HEX by lazy { hexRounded() }
private val SHAPE_BANNER by lazy { bannerRounded() }
private val SHAPE_STAR by lazy { polyStarRounded(1.12f, 0.62f) }

private val BLUEPRINTS: Map<MedalId, MedalBlueprint> by lazy {
    mapOf(
        MedalId.MEMBER to MedalBlueprint(
            outerPoly = SHAPE_DISC,
            innerPlatePoly = scalePoly(SHAPE_DISC, 0.84f),
            inlays = listOf(
                MedalInlaySpec(circlePoly(0.68f, 0f, 0f), Color(0.09f, 0.34f, 0.96f), 0.60f),
                MedalInlaySpec(circlePoly(0.54f, 0f, 0f), Color(0.06f, 0.08f, 0.12f), 0.10f),
            ),
            rimRgb = MINI_PLAT,
            plateRgb = MINI_OBS,
            emblemRgb = Color(0.96f, 0.97f, 1.0f),
            accentRgb = Color(0.09f, 0.34f, 0.96f),
            emblemScale = 0.36f,
            emblemOffsetX = 0f,
            emblemOffsetY = 0f,
        ),
        MedalId.PIONEER to MedalBlueprint(
            outerPoly = SHAPE_HEX,
            innerPlatePoly = scalePoly(SHAPE_HEX, 0.84f),
            inlays = listOf(
                MedalInlaySpec(circlePoly(0.64f, 0f, 0f), Color(0.55f, 0.70f, 1.0f), 0.75f),
                MedalInlaySpec(circlePoly(0.50f, 0f, 0f), Color(0.05f, 0.08f, 0.14f), 0.10f),
            ),
            rimRgb = Color(0.76f, 0.83f, 0.95f),
            plateRgb = Color(0.043f, 0.067f, 0.118f),
            emblemRgb = MINI_PLAT,
            accentRgb = Color(0.55f, 0.70f, 1.0f),
            emblemScale = 0.34f,
            emblemOffsetX = 0f,
            emblemOffsetY = 0f,
        ),
        MedalId.EXPLORER to MedalBlueprint(
            outerPoly = SHAPE_BANNER,
            innerPlatePoly = scalePoly(SHAPE_BANNER, 0.84f),
            inlays = listOf(
                MedalInlaySpec(circlePoly(0.50f, 0f, 0.10f), Color(0.95f, 0.76f, 0.35f), 0.80f),
                MedalInlaySpec(circlePoly(0.38f, 0f, 0.10f), Color(0.07f, 0.07f, 0.09f), 0.10f),
            ),
            rimRgb = Color(0.72f, 0.76f, 0.84f),
            plateRgb = Color(0.070f, 0.070f, 0.086f),
            emblemRgb = Color(1.0f, 0.95f, 0.84f),
            accentRgb = Color(0.95f, 0.76f, 0.35f),
            emblemScale = 0.34f,
            emblemOffsetX = 0f,
            emblemOffsetY = -0.06f,
        ),
        MedalId.COMPANION to MedalBlueprint(
            outerPoly = SHAPE_BANNER,
            innerPlatePoly = scalePoly(SHAPE_BANNER, 0.84f),
            inlays = listOf(
                MedalInlaySpec(circlePoly(0.50f, 0f, 0.10f), Color(0.91f, 0.29f, 0.44f), 0.65f),
                MedalInlaySpec(circlePoly(0.38f, 0f, 0.10f), Color(0.07f, 0.08f, 0.11f), 0.10f),
            ),
            rimRgb = Color(0.74f, 0.79f, 0.88f),
            plateRgb = Color(0.067f, 0.075f, 0.106f),
            emblemRgb = MINI_PLAT,
            accentRgb = Color(0.91f, 0.29f, 0.44f),
            emblemScale = 0.34f,
            emblemOffsetX = 0f,
            emblemOffsetY = -0.06f,
        ),
        MedalId.BRIGHT to MedalBlueprint(
            outerPoly = SHAPE_HEX,
            innerPlatePoly = scalePoly(SHAPE_HEX, 0.84f),
            inlays = listOf(
                MedalInlaySpec(polyStarRounded(0.68f, 0.38f), Color(0.31f, 0.80f, 0.51f), 0.70f),
            ),
            rimRgb = MINI_TITAN,
            plateRgb = Color(0.047f, 0.086f, 0.094f),
            emblemRgb = MINI_PLAT,
            accentRgb = Color(0.31f, 0.80f, 0.51f),
            emblemScale = 0.30f,
            emblemOffsetX = 0f,
            emblemOffsetY = 0f,
        ),
        MedalId.STAR to MedalBlueprint(
            outerPoly = SHAPE_STAR,
            innerPlatePoly = scalePoly(SHAPE_STAR, 0.84f),
            inlays = listOf(
                MedalInlaySpec(polyStarRounded(0.66f, 0.36f), Color(0.47f, 0.32f, 0.93f), 0.75f),
            ),
            rimRgb = MINI_GOLD,
            plateRgb = Color(0.059f, 0.063f, 0.118f),
            emblemRgb = Color(1.0f, 0.96f, 0.82f),
            accentRgb = Color(0.47f, 0.32f, 0.93f),
            emblemScale = 0.30f,
            emblemOffsetX = 0f,
            emblemOffsetY = 0f,
        ),
    )
}

/**
 * Matches Mini App shader locked tint:
 * alb = c * 0.46 + 0.05 + cool slate grayscale (gray = 0.92).
 */
private fun lockColor(c: Color): Color {
    val r = (c.red * 0.46f + 0.05f).coerceIn(0f, 1f)
    val g = (c.green * 0.48f + 0.055f).coerceIn(0f, 1f)
    val b = (c.blue * 0.52f + 0.065f).coerceIn(0f, 1f)
    val lum = 0.299f * r + 0.587f * g + 0.114f * b
    return Color(
        red = (r * 0.08f + lum * 0.92f).coerceIn(0f, 1f),
        green = (g * 0.08f + lum * 0.92f).coerceIn(0f, 1f),
        blue = (b * 0.08f + lum * 0.96f).coerceIn(0f, 1f),
        alpha = 1f,
    )
}

private fun materialSpecFor(bp: MedalBlueprint, unlocked: Boolean): MedalMaterialSpec {
    val rimBase = if (unlocked) bp.rimRgb else lockColor(bp.rimRgb)
    val rimBright = lerp(rimBase, Color.White, if (unlocked) 0.42f else 0.18f)
    val rimMid = rimBase
    val rimDark = lerp(rimBase, Color(0xFF0A0D14), if (unlocked) 0.64f else 0.72f)
    val plate = if (unlocked) bp.plateRgb else lockColor(bp.plateRgb)
    val embBase = if (unlocked) bp.emblemRgb else lockColor(bp.emblemRgb)
    val embBright = lerp(embBase, Color.White, if (unlocked) 0.25f else 0.12f)
    val embEdge = if (unlocked) bp.accentRgb else rimDark
    val inlays = bp.inlays.map { inlay ->
        inlay.copy(
            color = if (unlocked) inlay.color else lockColor(inlay.color),
            metallic = if (unlocked) inlay.metallic else inlay.metallic * 0.35f,
        )
    }
    return MedalMaterialSpec(
        rimBright = rimBright,
        rimMid = rimMid,
        rimDark = rimDark,
        corePlate = plate,
        emblemBright = embBright,
        emblemEdge = embEdge,
        accentGlow = bp.accentRgb,
        inlays = inlays,
    )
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
            rotY = -0.26f,
            rotX = 0.12f,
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
    val blueprint = remember(medalId) { BLUEPRINTS.getValue(medalId) }
    val spec = remember(blueprint, unlocked) { materialSpecFor(blueprint, unlocked) }
    val outerPoly = blueprint.outerPoly
    val innerPlatePoly = blueprint.innerPlatePoly
    val isCcw = remember(outerPoly) { signedArea2D(outerPoly) > 0f }

    Canvas(modifier = modifier) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val scale = size.minDimension * 0.415f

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
                    colors = listOf(spec.accentGlow.copy(alpha = 0.22f), Color.Transparent),
                    center = center,
                    radius = size.minDimension * 0.50f,
                ),
                center = center,
                radius = size.minDimension * 0.50f,
            )
        }

        val halfThick = 0.095f
        val front3D = outerPoly.map { (x, y) -> rotate3D(Vec3(x, y, halfThick), rotY, rotX) }
        val back3D = outerPoly.map { (x, y) -> rotate3D(Vec3(x, y, -halfThick), rotY, rotX) }
        val front2D = front3D.map { project3D(it, center, scale, depthFactor = 0.20f) }
        val back2D = back3D.map { project3D(it, center, scale, depthFactor = 0.20f) }

        val keyLight = Vec3(-0.5f, 0.65f, 0.8f)
        val sideQuads = ArrayList<MedalSideQuad>(outerPoly.size)
        for (i in outerPoly.indices) {
            val next = (i + 1) % outerPoly.size
            val localN = normalizedEdgeNormal3D(
                Vec3(outerPoly[i].first, outerPoly[i].second, 0f),
                Vec3(outerPoly[next].first, outerPoly[next].second, 0f),
                isCcw = isCcw,
            )
            val worldN = rotate3D(localN, rotY, rotX)
            val dot = worldN.x * keyLight.x + worldN.y * keyLight.y + worldN.z * keyLight.z
            val shade = (dot * 0.45f + 0.52f).coerceIn(0f, 1f)
            val avgZ = (front3D[i].z + front3D[next].z + back3D[i].z + back3D[next].z) * 0.25f
            sideQuads.add(
                MedalSideQuad(
                    p0 = front2D[i],
                    p1 = front2D[next],
                    p2 = back2D[next],
                    p3 = back2D[i],
                    avgZ = avgZ,
                    shade = shade,
                    reedDarken = blueprint.hasReeding && (i % 2 == 1),
                )
            )
        }

        // Milled metallic reeding / edge sorted back-to-front
        sideQuads.sortBy { it.avgZ }
        for (q in sideQuads) {
            val baseMetal = lerp(spec.rimDark, spec.rimBright, q.shade * 0.88f)
            val finalSide = if (q.reedDarken) lerp(baseMetal, spec.rimDark, 0.24f) else baseMetal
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
            // 1. Cast Metallic Outer Rim (P: S, z: 0, h: 0.095)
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
                color = spec.rimBright.copy(alpha = 0.78f),
                style = Stroke(width = 1.9f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )

            // 2. Stepped Inner Obsidian Plate (P: xf(S, 0.84), z: 0.075, h: 0.03)
            val plateZ = halfThick + 0.010f
            val platePath = polyToPath(innerPlatePoly, plateZ)
            val plateBrush = Brush.linearGradient(
                colors = listOf(
                    spec.corePlate,
                    lerp(spec.corePlate, CasperTitaniumDark, 0.30f),
                    spec.corePlate,
                ),
                start = Offset(center.x - scale * 0.6f, center.y - scale * 0.6f),
                end = Offset(center.x + scale * 0.6f, center.y + scale * 0.6f),
            )
            drawPath(platePath, brush = plateBrush)
            drawPath(
                path = platePath,
                color = spec.rimMid.copy(alpha = 0.42f),
                style = Stroke(width = 1.2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )

            // 3. Exact Mini App Stacked Solid Cast Inlays (z: 0.096+)
            spec.inlays.forEachIndexed { idx, inlay ->
                val zLayer = plateZ + 0.008f + idx * 0.006f
                val inlayPath = polyToPath(inlay.poly, zLayer)
                if (inlay.metallic > 0.3f) {
                    val hi = lerp(inlay.color, Color.White, 0.28f * inlay.metallic)
                    val lo = lerp(inlay.color, Color.Black, 0.34f)
                    val inlayBrush = Brush.linearGradient(
                        colorStops = arrayOf(
                            0f to lo,
                            glint to hi,
                            1f to lo,
                        ),
                        start = Offset(center.x - scale * 0.65f, center.y - scale * 0.65f),
                        end = Offset(center.x + scale * 0.65f, center.y + scale * 0.65f),
                    )
                    drawPath(inlayPath, brush = inlayBrush)
                    drawPath(
                        path = inlayPath,
                        color = hi.copy(alpha = 0.65f),
                        style = Stroke(width = 1.3f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                    )
                } else {
                    drawPath(inlayPath, color = inlay.color)
                    drawPath(
                        path = inlayPath,
                        color = spec.rimDark.copy(alpha = 0.55f),
                        style = Stroke(width = 1.1f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                    )
                }
            }

            // 4. Sculpted Raised Casper Relief Crest (exact emblem [scale, dx, dy] from Mini App)
            val shadowZ = plateZ + 0.022f
            val topZ = plateZ + 0.042f
            drawEmblemPiece(
                poly = CasperLogoGeometry.topArch,
                scaleFactor = blueprint.emblemScale,
                offsetX = blueprint.emblemOffsetX,
                offsetY = blueprint.emblemOffsetY,
                shadowZ = shadowZ,
                topZ = topZ,
                spec = spec,
                proj = ::proj,
            )
            drawEmblemPiece(
                poly = CasperLogoGeometry.bottomBowl,
                scaleFactor = blueprint.emblemScale,
                offsetX = blueprint.emblemOffsetX,
                offsetY = blueprint.emblemOffsetY,
                shadowZ = shadowZ,
                topZ = topZ,
                spec = spec,
                proj = ::proj,
            )
        } else {
            // REVERSE / BACK FACE matching Mini App backplate (xf(S, 0.84) MINI_OBS + revX crest at 0.82x)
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

            val backPlateZ = -halfThick - 0.008f
            val backPlateColor = if (unlocked) MINI_OBS else lockColor(MINI_OBS)
            val backCorePath = polyToPath(innerPlatePoly, backPlateZ)
            drawPath(backCorePath, color = backPlateColor)
            drawPath(
                path = backCorePath,
                color = spec.rimMid.copy(alpha = 0.35f),
                style = Stroke(width = 1.1f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )

            // Mirrored Casper hallmark stamped onto reverse face (e[0] * 0.82 at e[1], e[2])
            val markScale = blueprint.emblemScale * 0.82f
            val backEmblemZ = backPlateZ - 0.012f
            listOf(CasperLogoGeometry.topArch, CasperLogoGeometry.bottomBowl).forEach { part ->
                val hallmark = Path().apply {
                    part.forEachIndexed { idx, (x, y) ->
                        val p = proj(
                            -x * markScale + blueprint.emblemOffsetX,
                            y * markScale + blueprint.emblemOffsetY,
                            backEmblemZ,
                        )
                        if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
                    }
                    close()
                }
                drawPath(hallmark, color = spec.rimMid.copy(alpha = 0.88f))
                drawPath(hallmark, color = spec.rimDark, style = Stroke(width = 1.0f))
            }
        }
    }
}

private fun DrawScope.drawEmblemPiece(
    poly: List<Pair<Float, Float>>,
    scaleFactor: Float,
    offsetX: Float,
    offsetY: Float,
    shadowZ: Float,
    topZ: Float,
    spec: MedalMaterialSpec,
    proj: (Float, Float, Float) -> Offset,
) {
    val shadowPath = Path().apply {
        poly.forEachIndexed { idx, (x, y) ->
            val p = proj(x * scaleFactor + offsetX, y * scaleFactor + offsetY, shadowZ)
            if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
        }
        close()
    }
    val topPath = Path().apply {
        poly.forEachIndexed { idx, (x, y) ->
            val p = proj(x * scaleFactor + offsetX, y * scaleFactor + offsetY, topZ)
            if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
        }
        close()
    }
    drawPath(shadowPath, color = spec.rimDark)
    drawPath(topPath, color = spec.emblemBright)
    drawPath(
        path = topPath,
        color = spec.emblemEdge.copy(alpha = 0.72f),
        style = Stroke(width = 1.3f, cap = StrokeCap.Round, join = StrokeJoin.Round),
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
        rotY = -1.2f
        rotX = 0f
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
                        val restY = round(rotY / tau) * tau + sin(timeSec * 0.6f) * 0.25f
                        val restX = sin(timeSec * 0.5f) * 0.08f
                        velY += ((restY - rotY) * 7f - velY * 2.4f) * dt
                        velX += ((restX - rotX) * 7f - velX * 2.4f) * dt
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
                    .size(236.dp)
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
