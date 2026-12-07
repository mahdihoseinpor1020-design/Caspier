package com.caspier.app.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.caspier.app.ui.theme.CaspierAccent
import com.caspier.app.ui.theme.CaspierAccentDeep
import com.caspier.app.ui.theme.CaspierBg
import com.caspier.app.ui.theme.CaspierBgElevated
import com.caspier.app.ui.theme.CaspierBorder
import com.caspier.app.ui.theme.CaspierBorderAccent
import com.caspier.app.ui.theme.CaspierGlass
import com.caspier.app.ui.theme.CaspierTextPrimary
import com.caspier.app.ui.theme.CaspierTextSecondary
import com.caspier.app.ui.theme.CaspierVioletSoft
import kotlinx.coroutines.launch
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

private val TOP_ARCH = listOf(
    -0.939f to -0.005f, -0.908f to 0.037f, -0.876f to 0.079f, -0.834f to 0.121f,
    -0.792f to 0.164f, -0.749f to 0.206f, -0.718f to 0.248f, -0.676f to 0.29f,
    -0.633f to 0.333f, -0.581f to 0.375f, -0.538f to 0.417f, -0.486f to 0.459f,
    -0.433f to 0.501f, -0.359f to 0.544f, -0.285f to 0.586f, -0.169f to 0.628f,
    0.053f to 0.66f, 0.243f to 0.639f, 0.359f to 0.596f, 0.443f to 0.554f,
    0.517f to 0.512f, 0.57f to 0.47f, 0.623f to 0.428f, 0.665f to 0.385f,
    0.707f to 0.343f, 0.749f to 0.301f, 0.686f to 0.269f, -0.127f to 0.248f,
    -0.222f to 0.206f, -0.285f to 0.164f, -0.327f to 0.121f, -0.359f to 0.079f,
    -0.38f to 0.037f, -0.401f to -0.005f,
)

private val BOTTOM_BOWL = listOf(
    -0.918f to -0.132f, 0.929f to -0.132f, 0.897f to -0.164f, 0.855f to -0.206f,
    0.813f to -0.248f, 0.771f to -0.29f, 0.728f to -0.333f, 0.676f to -0.375f,
    0.623f to -0.417f, 0.57f to -0.459f, 0.507f to -0.501f, 0.443f to -0.544f,
    0.348f to -0.586f, 0.211f to -0.628f, -0.021f to -0.649f, -0.243f to -0.607f,
    -0.348f to -0.565f, -0.433f to -0.523f, -0.496f to -0.48f, -0.549f to -0.438f,
    -0.612f to -0.396f, -0.654f to -0.354f, -0.707f to -0.311f, -0.76f to -0.269f,
    -0.802f to -0.227f, -0.855f to -0.185f, -0.897f to -0.143f,
)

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

private fun project3D(p: Vec3, cx: Float, cy: Float, scale: Float): Offset {
    val perspective = 1f / max(0.45f, 1f - p.z * 0.22f)
    return Offset(cx + p.x * scale * perspective, cy - p.y * scale * perspective)
}

/**
 * Authentic Caspier 3D interactive geometric emblem rendered directly on native Compose Canvas
 * matching casperLogoGeometry.ts. Supports touch tilt & tap pulse.
 */
@Composable
fun InteractiveCaspierLogo(
    size: Dp = 112.dp,
    interactive: Boolean = true,
    glowTint: Color = CaspierAccent,
    onTap: (() -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    val pulse = remember { Animatable(0f) }
    var dragYaw by remember { mutableFloatStateOf(0f) }
    var dragPitch by remember { mutableFloatStateOf(0f) }

    val transition = rememberInfiniteTransition(label = "casperFloat")
    val driftYaw by transition.animateFloat(
        initialValue = -0.11f,
        targetValue = 0.11f,
        animationSpec = infiniteRepeatable(
            animation = tween(3600, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "yaw",
    )
    val driftPitch by transition.animateFloat(
        initialValue = -0.05f,
        targetValue = 0.06f,
        animationSpec = infiniteRepeatable(
            animation = tween(2900, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "pitch",
    )

    val pointerModifier = if (interactive) {
        Modifier
            .pointerInput(Unit) {
                detectDragGestures(
                    onDragEnd = {
                        dragYaw = 0f
                        dragPitch = 0f
                    },
                    onDragCancel = {
                        dragYaw = 0f
                        dragPitch = 0f
                    },
                ) { change, dragAmount ->
                    change.consume()
                    dragYaw = (dragYaw + dragAmount.x * 0.008f).coerceIn(-0.45f, 0.45f)
                    dragPitch = (dragPitch - dragAmount.y * 0.008f).coerceIn(-0.35f, 0.35f)
                }
            }
            .pointerInput(Unit) {
                detectTapGestures {
                    onTap?.invoke()
                    scope.launch {
                        pulse.snapTo(1f)
                        pulse.animateTo(
                            targetValue = 0f,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioMediumBouncy,
                                stiffness = Spring.StiffnessMediumLow,
                            ),
                        )
                    }
                }
            }
    } else {
        Modifier
    }

    Box(
        modifier = Modifier
            .size(size)
            .then(pointerModifier),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = this.size.width
            val h = this.size.height
            val cx = w * 0.5f
            val cy = h * 0.5f + pulse.value * 4f
            val scale = minOf(w, h) * 0.40f * (1f + pulse.value * 0.08f)

            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(glowTint.copy(alpha = 0.24f), Color.Transparent),
                    center = Offset(cx, cy),
                    radius = minOf(w, h) * 0.52f,
                ),
                radius = minOf(w, h) * 0.52f,
                center = Offset(cx, cy),
            )

            val ry = driftYaw + dragYaw
            val rx = driftPitch + dragPitch
            val zHalf = 0.075f
            val light = Vec3(-0.32f, 0.72f, 0.62f)
            val edgeBase = Color(0xFF313954)
            val edgeLit = Color(0xFF8C74FF)
            val faceTop = Color(0xFFFFFFFF)
            val faceBot = Color(0xFFE6ECFF)

            fun drawPiece(poly: List<Pair<Float, Float>>) {
                val front = poly.map { (x, y) ->
                    project3D(rotate3D(Vec3(x, y, zHalf), ry, rx), cx, cy, scale)
                }
                val back = poly.map { (x, y) ->
                    project3D(rotate3D(Vec3(x, y, -zHalf), ry, rx), cx, cy, scale)
                }
                for (i in poly.indices) {
                    val j = (i + 1) % poly.size
                    val a = poly[i]
                    val b = poly[j]
                    val dx = b.first - a.first
                    val dy = b.second - a.second
                    val len = max(1e-4f, sqrt(dx * dx + dy * dy))
                    val n = rotate3D(Vec3(dy / len, -dx / len, 0f), ry, rx)
                    val dot = (n.x * light.x + n.y * light.y + n.z * light.z + 1f) * 0.5f
                    val col = lerp(edgeBase, edgeLit, dot.coerceIn(0f, 1f))
                    val wall = Path().apply {
                        moveTo(front[i].x, front[i].y)
                        lineTo(front[j].x, front[j].y)
                        lineTo(back[j].x, back[j].y)
                        lineTo(back[i].x, back[i].y)
                        close()
                    }
                    drawPath(wall, color = col, style = Fill)
                }
                val frontPath = Path().apply {
                    moveTo(front[0].x, front[0].y)
                    for (k in 1 until front.size) lineTo(front[k].x, front[k].y)
                    close()
                }
                drawPath(
                    frontPath,
                    brush = Brush.linearGradient(
                        colors = listOf(faceTop, faceBot),
                        start = Offset(cx, cy - scale * 0.7f),
                        end = Offset(cx, cy + scale * 0.7f),
                    ),
                    style = Fill,
                )
            }

            drawPiece(BOTTOM_BOWL)
            drawPiece(TOP_ARCH)
        }
    }
}

@Composable
fun CosmicBackground(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(CaspierBg, Color(0xFF0E1324), CaspierBg),
                ),
            ),
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(CaspierAccent.copy(alpha = 0.14f), Color.Transparent),
                    center = Offset(size.width * 0.85f, size.height * 0.08f),
                    radius = size.width * 0.75f,
                ),
            )
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(Color(0xFF14B8A6).copy(alpha = 0.08f), Color.Transparent),
                    center = Offset(size.width * 0.12f, size.height * 0.88f),
                    radius = size.width * 0.65f,
                ),
            )
        }
        Column(modifier = Modifier.fillMaxSize(), content = content)
    }
}

@Composable
fun CosmicCard(
    modifier: Modifier = Modifier,
    accentBorder: Boolean = false,
    onClick: (() -> Unit)? = null,
    contentPadding: PaddingValues = PaddingValues(16.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(22.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        shape = RoundedCornerShape(22.dp),
        color = CaspierGlass,
        border = BorderStroke(
            width = 1.dp,
            color = if (accentBorder) CaspierBorderAccent else CaspierBorder,
        ),
    ) {
        Column(
            modifier = Modifier.padding(contentPadding),
            content = content,
        )
    }
}

@Composable
fun GlowPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
) {
    Button(
        onClick = onClick,
        enabled = enabled && !loading,
        modifier = modifier
            .fillMaxWidth()
            .height(52.dp),
        shape = RoundedCornerShape(16.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = CaspierAccent,
            contentColor = Color.White,
            disabledContainerColor = CaspierBgElevated,
            disabledContentColor = CaspierTextSecondary,
        ),
        elevation = ButtonDefaults.buttonElevation(defaultElevation = 0.dp),
    ) {
        if (loading) {
            CircularProgressIndicator(
                modifier = Modifier.size(20.dp),
                strokeWidth = 2.dp,
                color = Color.White,
            )
            Spacer(modifier = Modifier.width(10.dp))
        }
        Text(
            text = text,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
fun SoftSecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    borderColor: Color = CaspierBorder,
    textColor: Color = CaspierTextPrimary,
) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(48.dp),
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, borderColor),
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = Color(0x18FFFFFF),
            contentColor = textColor,
        ),
    ) {
        Text(text = text, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun StatusPillBadge(
    label: String,
    color: Color = CaspierVioletSoft,
) {
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = color.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.32f)),
    ) {
        Text(
            text = label,
            color = color,
            fontSize = 11.5.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

@Composable
fun SectionHeaderRow(
    title: String,
    subtitle: String? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = CaspierTextPrimary,
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    color = CaspierTextSecondary,
                    fontSize = 12.5.sp,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
        }
        if (trailing != null) {
            Spacer(modifier = Modifier.width(8.dp))
            trailing()
        }
    }
}
