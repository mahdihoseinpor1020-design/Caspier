package com.example.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.example.data.MedalId
import com.example.data.MedalInfo
import com.example.ui.theme.CasperAmber
import com.example.ui.theme.CasperBorder
import com.example.ui.theme.CasperDeepNight
import com.example.ui.theme.CasperGold
import com.example.ui.theme.CasperIceBlue
import com.example.ui.theme.CasperLime
import com.example.ui.theme.CasperMuted
import com.example.ui.theme.CasperPanel
import com.example.ui.theme.CasperPearl
import com.example.ui.theme.CasperRose
import com.example.ui.theme.CasperSapphire
import com.example.ui.theme.CasperTextSecondary
import com.example.ui.theme.CasperViolet
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.round
import kotlin.math.sin

private data class MedalVisualPalette(
    val isGoldRim: Boolean,
    val plateColor: Color,
    val inlayPrimary: Color,
    val inlaySecondary: Color?,
)

private fun paletteFor(id: MedalId): MedalVisualPalette = when (id) {
    MedalId.MEMBER -> MedalVisualPalette(
        isGoldRim = false,
        plateColor = Color(0xFF171920),
        inlayPrimary = CasperSapphire,
        inlaySecondary = Color(0xFF1A1C24),
    )
    MedalId.PIONEER -> MedalVisualPalette(
        isGoldRim = false,
        plateColor = Color(0xFFF2EDE0),
        inlayPrimary = CasperSapphire,
        inlaySecondary = CasperIceBlue,
    )
    MedalId.EXPLORER -> MedalVisualPalette(
        isGoldRim = false,
        plateColor = Color(0xFFF2EDE0),
        inlayPrimary = CasperAmber,
        inlaySecondary = CasperGold,
    )
    MedalId.COMPANION -> MedalVisualPalette(
        isGoldRim = false,
        plateColor = Color(0xFFF2EDE0),
        inlayPrimary = CasperRose,
        inlaySecondary = Color(0xFFFF8FA3),
    )
    MedalId.BRIGHT -> MedalVisualPalette(
        isGoldRim = false,
        plateColor = Color(0xFFF2EDE0),
        inlayPrimary = CasperLime,
        inlaySecondary = null,
    )
    MedalId.STAR -> MedalVisualPalette(
        isGoldRim = true,
        plateColor = Color(0xFF121733),
        inlayPrimary = CasperViolet,
        inlaySecondary = CasperIceBlue,
    )
}

private fun medalShapePolygon(id: MedalId, scale: Float = 1f): List<Pair<Float, Float>> {
    return when (id) {
        MedalId.MEMBER -> {
            (0 until 48).map { i ->
                val a = i / 48.0 * 2.0 * PI
                (cos(a) * 0.92 * scale).toFloat() to (sin(a) * 0.92 * scale).toFloat()
            }
        }
        MedalId.PIONEER, MedalId.BRIGHT -> {
            (0 until 6).map { i ->
                val a = PI / 2.0 + i / 6.0 * 2.0 * PI
                (cos(a) * 0.95 * scale).toFloat() to (sin(a) * 0.95 * scale).toFloat()
            }
        }
        MedalId.EXPLORER, MedalId.COMPANION -> {
            listOf(
                -0.80f * scale to 0.92f * scale,
                -0.80f * scale to -0.88f * scale,
                0f to -0.44f * scale,
                0.80f * scale to -0.88f * scale,
                0.80f * scale to 0.92f * scale,
            )
        }
        MedalId.STAR -> {
            (0 until 10).map { i ->
                val a = PI / 2.0 + i / 10.0 * 2.0 * PI
                val r = if (i % 2 == 0) 1.02 * scale else 0.56 * scale
                (cos(a) * r).toFloat() to (sin(a) * r).toFloat()
            }
        }
    }
}

@Composable
fun MedalTile(
    medal: MedalInfo,
    index: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "medal_float_$index")
    val floatY by transition.animateFloat(
        initialValue = -3f,
        targetValue = 3f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2800 + index * 300, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "medal_y",
    )

    Column(
        modifier = modifier
            .clip(MaterialTheme.shapes.medium)
            .clickable(onClick = onClick)
            .padding(vertical = 6.dp, horizontal = 4.dp)
            .testTag("medal_tile_${medal.id.key}")
            .semantics { contentDescription = "مدال ${medal.id.titleFa}" },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Medal3DCanvas(
            medalId = medal.id,
            unlocked = medal.unlocked,
            rotY = -0.26f,
            rotX = 0.14f,
            modifier = Modifier
                .fillMaxWidth(0.84f)
                .aspectRatio(1f)
                .graphicsLayer {
                    if (medal.unlocked) translationY = floatY
                },
        )
        Spacer(modifier = Modifier.height(4.dp))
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
    val palette = remember(medalId) { paletteFor(medalId) }
    val outerPoly = remember(medalId) { medalShapePolygon(medalId, 1f) }
    val innerPoly = remember(medalId) { medalShapePolygon(medalId, 0.80f) }

    fun Color.dimmed(): Color {
        if (unlocked) return this
        val lum = red * 0.3f + green * 0.59f + blue * 0.11f
        return Color(lum * 0.55f, lum * 0.57f, lum * 0.62f, alpha = 0.72f)
    }

    Canvas(modifier = modifier.alpha(if (unlocked) 1f else 0.58f)) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val scale = size.minDimension * 0.42f

        fun proj(x: Float, y: Float, z: Float): Offset {
            val cy = cos(rotY)
            val sy = sin(rotY)
            val cp = cos(rotX)
            val sp = sin(rotX)
            val x1 = cy * x + sy * z
            val z1 = -sy * x + cy * z
            val y2 = cp * y - sp * z1
            val z2 = sp * y + cp * z1
            val w = 1f / (1f - z2 * 0.18f)
            return Offset(center.x + x1 * scale * w, center.y - y2 * scale * w)
        }

        val rimHighlight = (if (palette.isGoldRim) CasperGold else Color(0xFFF3F6FC)).dimmed()
        val rimShadow = (if (palette.isGoldRim) Color(0xFF946414) else Color(0xFF636E85)).dimmed()
        val plateColor = palette.plateColor.dimmed()
        val inlay1 = palette.inlayPrimary.dimmed()
        val inlay2 = palette.inlaySecondary?.dimmed()

        val backPts = outerPoly.map { (x, y) -> proj(x, y, -0.08f) }
        val frontPts = outerPoly.map { (x, y) -> proj(x, y, 0.04f) }

        val backPath = Path().apply {
            backPts.forEachIndexed { idx, p -> if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) }
            close()
        }
        drawPath(backPath, color = rimShadow)

        val frontRimPath = Path().apply {
            frontPts.forEachIndexed { idx, p -> if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) }
            close()
        }
        drawPath(
            path = frontRimPath,
            brush = Brush.linearGradient(
                colors = listOf(rimHighlight, rimShadow, rimHighlight),
                start = Offset(0f, 0f),
                end = Offset(size.width, size.height),
            ),
        )
        drawPath(
            path = frontRimPath,
            color = rimHighlight.copy(alpha = 0.65f),
            style = Stroke(width = 2.2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )

        val platePts = innerPoly.map { (x, y) -> proj(x, y, 0.09f) }
        val platePath = Path().apply {
            platePts.forEachIndexed { idx, p -> if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) }
            close()
        }
        drawPath(platePath, color = plateColor)

        when (medalId) {
            MedalId.MEMBER -> {
                val r1 = size.minDimension * 0.25f
                val c1 = proj(0f, 0f, 0.11f)
                drawCircle(color = inlay1, radius = r1, center = c1)
                if (inlay2 != null) {
                    drawCircle(color = inlay2, radius = r1 * 0.72f, center = c1)
                }
            }
            MedalId.PIONEER, MedalId.EXPLORER, MedalId.COMPANION -> {
                val c1 = proj(-0.14f, 0.20f, 0.11f)
                val c2 = proj(0.24f, -0.05f, 0.12f)
                drawCircle(color = inlay1, radius = size.minDimension * 0.19f, center = c1)
                if (inlay2 != null) {
                    drawCircle(color = inlay2, radius = size.minDimension * 0.13f, center = c2)
                }
            }
            MedalId.BRIGHT, MedalId.STAR -> {
                val starPts = (0 until 10).map { i ->
                    val a = PI / 2.0 + i / 10.0 * 2.0 * PI
                    val r = if (i % 2 == 0) 0.56f else 0.29f
                    proj((cos(a) * r).toFloat(), (sin(a) * r).toFloat(), 0.11f)
                }
                val starPath = Path().apply {
                    starPts.forEachIndexed { idx, p -> if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) }
                    close()
                }
                drawPath(starPath, color = inlay1)
            }
        }

        val emblemOffsetY = if (medalId == MedalId.EXPLORER || medalId == MedalId.COMPANION) 0.10f else 0f
        val emblemScale = 0.38f
        val topEmblemPath = Path().apply {
            CasperLogoGeometry.topArch.forEachIndexed { idx, (x, y) ->
                val p = proj(x * emblemScale, y * emblemScale + emblemOffsetY, 0.15f)
                if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
            }
            close()
        }
        val botEmblemPath = Path().apply {
            CasperLogoGeometry.bottomBowl.forEachIndexed { idx, (x, y) ->
                val p = proj(x * emblemScale, y * emblemScale + emblemOffsetY, 0.15f)
                if (idx == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
            }
            close()
        }
        drawPath(topEmblemPath, color = rimHighlight)
        drawPath(botEmblemPath, color = rimHighlight)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MedalInspectorSheet(
    medal: MedalInfo,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptic = LocalHapticFeedback.current
    var rotY by remember { mutableFloatStateOf(-0.6f) }
    var rotX by remember { mutableFloatStateOf(0.08f) }
    var velY by remember { mutableFloatStateOf(0f) }
    var velX by remember { mutableFloatStateOf(0f) }
    var down by remember { mutableStateOf(false) }
    var timeSec by remember { mutableFloatStateOf(0f) }

    LaunchedEffect(medal.id) {
        rotY = -1.2f
        rotX = 0.08f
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
                    val restY = round(rotY / tau) * tau + sin(timeSec * 0.7f) * 0.25f
                    val restX = sin(timeSec * 0.5f) * 0.08f
                    velY += ((restY - rotY) * 7f - velY * 2.4f) * dt
                    velX += ((restX - rotX) * 7f - velX * 2.4f) * dt
                    rotY += velY * dt
                    rotX = (rotX + velX * dt).coerceIn(-1.1f, 1.1f)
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
            Box(
                modifier = Modifier
                    .size(210.dp)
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
                                rotY += dragAmount.x * 0.013f
                                rotX = (rotX - dragAmount.y * 0.010f).coerceIn(-1.1f, 1.1f)
                                velY = velY * 0.5f + dragAmount.x * 0.35f
                                velX = velX * 0.5f - dragAmount.y * 0.25f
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

            Surface(
                shape = CircleShape,
                color = if (medal.unlocked) CasperSapphire.copy(alpha = 0.22f) else CasperDeepNight,
                border = androidx.compose.foundation.BorderStroke(
                    width = 1.dp,
                    color = if (medal.unlocked) CasperIceBlue.copy(alpha = 0.6f) else CasperBorder,
                ),
            ) {
                Text(
                    text = if (medal.unlocked) "باز شده" else "قفل",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (medal.unlocked) CasperIceBlue else CasperMuted,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                )
            }

            Spacer(modifier = Modifier.height(10.dp))
            Text(
                text = medal.id.titleFa,
                style = MaterialTheme.typography.headlineMedium,
                color = CasperPearl,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = if (medal.unlocked) medal.id.storyFa else "هنوز قفله؛ ${medal.hintFa} و این مدال مال توئه 🔑",
                style = MaterialTheme.typography.bodyMedium,
                color = CasperTextSecondary,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(18.dp))
            Button(
                onClick = onDismiss,
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0x1AFFFFFF),
                    contentColor = CasperPearl,
                ),
                border = androidx.compose.foundation.BorderStroke(1.dp, CasperBorder),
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
