package com.example.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.RelayMessageItem
import com.example.ui.theme.CasperTheme

fun Modifier.tactilePress(
    pressedScale: Float = 0.968f,
    interactionSource: MutableInteractionSource? = null,
): Modifier = composed {
    val src = interactionSource ?: remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) pressedScale else 1f,
        animationSpec = spring(
            dampingRatio = 0.72f,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "tactile_scale",
    )
    this.graphicsLayer {
        scaleX = scale
        scaleY = scale
    }
}

@Composable
fun LiquidGlassSurface(
    modifier: Modifier = Modifier,
    shapeRadius: Dp = 22.dp,
    tintWarm: Boolean = false,
    contentPadding: Dp = 18.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = CasperTheme.colors
    val topRim = when {
        tintWarm -> colors.accent.copy(alpha = if (colors.isDark) 0.34f else 0.24f)
        colors.isDark -> Color(0x28FFFFFF)
        else -> Color(0x22000000)
    }
    val midRim = when {
        tintWarm -> colors.accent.copy(alpha = 0.10f)
        colors.isDark -> Color(0x10FFFFFF)
        else -> Color(0x0D000000)
    }
    val bottomRim = if (colors.isDark) Color(0x05FFFFFF) else Color(0x08000000)
    val fill = if (tintWarm) colors.glassWarm else colors.glass

    Surface(
        shape = RoundedCornerShape(shapeRadius),
        color = fill,
        shadowElevation = if (colors.isDark) 0.dp else 4.dp,
        border = BorderStroke(
            width = 0.9.dp,
            brush = Brush.verticalGradient(listOf(topRim, midRim, bottomRim)),
        ),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(contentPadding),
            content = content,
        )
    }
}

@Composable
fun AnimatedAppleCheckmark(
    modifier: Modifier = Modifier,
    size: Dp = 76.dp,
    accent: Color = CasperTheme.colors.ok,
) {
    val haloScale = remember { Animatable(0.75f) }
    val checkProgress = remember { Animatable(0f) }

    LaunchedEffect(Unit) {
        haloScale.animateTo(
            targetValue = 1f,
            animationSpec = spring(
                dampingRatio = 0.62f,
                stiffness = Spring.StiffnessMediumLow,
            ),
        )
    }
    LaunchedEffect(Unit) {
        checkProgress.animateTo(
            targetValue = 1f,
            animationSpec = tween(durationMillis = 520, easing = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)),
        )
    }

    Box(
        modifier = modifier
            .size(size)
            .graphicsLayer {
                scaleX = haloScale.value
                scaleY = haloScale.value
            },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val c = Offset(this.size.width / 2f, this.size.height / 2f)
            val r = this.size.minDimension / 2f
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(accent.copy(alpha = 0.22f), accent.copy(alpha = 0.04f)),
                    center = c,
                    radius = r,
                ),
                center = c,
                radius = r,
            )
            drawCircle(
                color = accent.copy(alpha = 0.38f),
                radius = r * 0.88f,
                center = c,
                style = Stroke(width = 1.6.dp.toPx()),
            )
            val fullPath = Path().apply {
                moveTo(this@Canvas.size.width * 0.30f, this@Canvas.size.height * 0.52f)
                lineTo(this@Canvas.size.width * 0.44f, this@Canvas.size.height * 0.66f)
                lineTo(this@Canvas.size.width * 0.72f, this@Canvas.size.height * 0.36f)
            }
            val measure = PathMeasure().apply { setPath(fullPath, false) }
            val trimmed = Path()
            measure.getSegment(0f, measure.length * checkProgress.value, trimmed, true)
            drawPath(
                path = trimmed,
                color = accent,
                style = Stroke(
                    width = 3.2.dp.toPx(),
                    cap = StrokeCap.Round,
                    join = StrokeJoin.Round,
                ),
            )
        }
    }
}

@Composable
fun EditorialDivider(
    modifier: Modifier = Modifier,
) {
    HorizontalDivider(
        modifier = modifier.fillMaxWidth(),
        thickness = 0.6.dp,
        color = CasperTheme.colors.hairlineSoft,
    )
}

@Composable
fun GalleryQuotationCallout(
    eyebrow: String,
    body: String,
    accent: Color = CasperTheme.colors.accentHighlight,
    modifier: Modifier = Modifier,
) {
    val colors = CasperTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
    ) {
        Box(
            modifier = Modifier
                .width(2.5.dp)
                .height(48.dp)
                .background(accent, CircleShape),
        )
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            MonoMetaLabel(text = eyebrow, color = accent)
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
            )
        }
    }
}

data class EditorialMetric(
    val value: String,
    val label: String,
    val highlight: Boolean = false,
)

@Composable
fun HairlineMetricStrip(
    metrics: List<EditorialMetric>,
    modifier: Modifier = Modifier,
) {
    val colors = CasperTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        metrics.forEachIndexed { idx, item ->
            Column(
                modifier = Modifier.weight(1f),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = item.value,
                    style = MaterialTheme.typography.headlineMedium.copy(
                        fontFeatureSettings = "tnum",
                        fontWeight = FontWeight.Bold,
                    ),
                    color = if (item.highlight) colors.accentHighlight else colors.ink,
                )
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = item.label,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.muted,
                    textAlign = TextAlign.Center,
                )
            }
            if (idx < metrics.lastIndex) {
                Box(
                    modifier = Modifier
                        .width(0.6.dp)
                        .height(34.dp)
                        .background(colors.hairline),
                )
            }
        }
    }
}

@Composable
fun EditorialStatusPill(
    label: String,
    color: Color = CasperTheme.colors.accentHighlight,
    backgroundColor: Color = CasperTheme.colors.accentSoft,
    borderColor: Color = CasperTheme.colors.accent.copy(alpha = 0.28f),
    modifier: Modifier = Modifier,
) {
    Surface(
        shape = CircleShape,
        color = backgroundColor,
        border = BorderStroke(0.8.dp, borderColor),
        modifier = modifier,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(
                fontWeight = FontWeight.SemiBold,
            ),
            color = color,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
        )
    }
}

@Composable
fun MonoMetaLabel(
    text: String,
    color: Color = CasperTheme.colors.muted,
    modifier: Modifier = Modifier,
) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall.copy(
            fontWeight = FontWeight.Medium,
            fontFeatureSettings = "tnum",
        ),
        color = color,
        modifier = modifier,
    )
}

data class DockTabSpec<T>(
    val id: T,
    val label: String,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector,
    val testTag: String,
)

@Composable
fun <T> FloatingLiquidGlassDock(
    tabs: List<DockTabSpec<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = CasperTheme.colors
    val haptic = LocalHapticFeedback.current
    val selectedIndex = tabs.indexOfFirst { it.id == selected }.coerceAtLeast(0)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.navigationBars)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            shape = CircleShape,
            color = colors.dockBackground,
            border = BorderStroke(
                width = 0.9.dp,
                color = colors.hairline,
            ),
            shadowElevation = if (colors.isDark) 16.dp else 10.dp,
            modifier = Modifier
                .widthIn(max = 460.dp)
                .fillMaxWidth()
                .height(62.dp),
        ) {
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(5.dp),
            ) {
                val count = tabs.size.coerceAtLeast(1)
                val cellWidth = maxWidth / count
                val indicatorOffset by animateDpAsState(
                    targetValue = cellWidth * selectedIndex,
                    animationSpec = spring(
                        dampingRatio = 0.78f,
                        stiffness = Spring.StiffnessMediumLow,
                    ),
                    label = "liquid_dock_pill",
                )

                Box(
                    modifier = Modifier
                        .offset(x = indicatorOffset)
                        .width(cellWidth)
                        .fillMaxHeight()
                        .clip(CircleShape)
                        .background(
                            Brush.verticalGradient(
                                listOf(
                                    colors.accent.copy(alpha = if (colors.isDark) 0.24f else 0.14f),
                                    colors.accent.copy(alpha = if (colors.isDark) 0.12f else 0.08f),
                                ),
                            ),
                        ),
                )

                Row(modifier = Modifier.fillMaxWidth()) {
                    tabs.forEach { tab ->
                        val isSelected = tab.id == selected
                        val interactionSource = remember { MutableInteractionSource() }
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight()
                                .clip(CircleShape)
                                .tactilePress(pressedScale = 0.94f, interactionSource = interactionSource)
                                .clickable(
                                    interactionSource = interactionSource,
                                    indication = null,
                                ) {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onSelect(tab.id)
                                }
                                .testTag(tab.testTag),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Icon(
                                imageVector = if (isSelected) tab.selectedIcon else tab.unselectedIcon,
                                contentDescription = tab.label,
                                tint = if (isSelected) colors.accentHighlight else colors.muted,
                                modifier = Modifier.size(20.dp),
                            )
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = tab.label,
                                style = MaterialTheme.typography.labelSmall.copy(
                                    fontSize = 10.sp,
                                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                                ),
                                color = if (isSelected) colors.ink else colors.muted,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun DirectRelayCard(
    messages: List<RelayMessageItem>,
    relayInput: String,
    isLoading: Boolean,
    isSending: Boolean,
    onRelayInputChange: (String) -> Unit,
    onSendRelay: () -> Unit,
    onRefreshRelay: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = CasperTheme.colors
    LiquidGlassSurface(modifier = modifier, contentPadding = 18.dp) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                MonoMetaLabel(text = "پیام بی‌واسطه", color = colors.accentHighlight)
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "گفت‌وگوی مستقیم با تیم بررسی",
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.ink,
                )
            }
            IconButton(
                onClick = onRefreshRelay,
                enabled = !isLoading,
                modifier = Modifier
                    .size(48.dp)
                    .testTag("refresh_relay_button"),
            ) {
                if (isLoading) {
                    CircularProgressIndicator(
                        color = colors.accent,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(18.dp),
                    )
                } else {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = "به‌روزرسانی پیام‌ها",
                        tint = colors.muted,
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(12.dp))

        if (messages.isEmpty()) {
            Text(
                text = "هنوز پیامی ثبت نشده است؛ هر توضیح یا پرسشی بنویسید بی‌واسطه در کارتابل مدیریت نمایش داده می‌شود.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.muted,
                modifier = Modifier.padding(vertical = 8.dp),
            )
        } else {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                messages.takeLast(12).forEach { msg ->
                    val isAdmin = msg.isFromAdmin
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = if (isAdmin) colors.accentSoft else colors.fieldBackground,
                        border = if (isAdmin) BorderStroke(0.8.dp, colors.accent.copy(alpha = 0.35f)) else BorderStroke(0.6.dp, colors.hairlineSoft),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(13.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = if (isAdmin) "مدیریت کاسپیر" else "شما",
                                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                                    color = if (isAdmin) colors.accentHighlight else colors.ok,
                                )
                                msg.createdAt?.take(10)?.let { day ->
                                    MonoMetaLabel(text = day)
                                }
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = msg.body,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.ink,
                            )
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(14.dp))
        OutlinedTextField(
            value = relayInput,
            onValueChange = onRelayInputChange,
            placeholder = {
                Text(
                    text = "پیام کوتاه خود را بنویسید...",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.muted.copy(alpha = 0.72f),
                )
            },
            minLines = 2,
            maxLines = 4,
            shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = colors.accent,
                unfocusedBorderColor = colors.hairline,
                focusedTextColor = colors.ink,
                unfocusedTextColor = colors.ink,
                focusedContainerColor = colors.fieldBackgroundFocused,
                unfocusedContainerColor = colors.fieldBackground,
                cursorColor = colors.accent,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("relay_message_input"),
        )
        Spacer(modifier = Modifier.height(10.dp))
        Button(
            onClick = onSendRelay,
            enabled = !isSending && relayInput.trim().isNotEmpty(),
            shape = CircleShape,
            colors = ButtonDefaults.buttonColors(
                containerColor = colors.accent,
                contentColor = colors.onAccent,
                disabledContainerColor = colors.accent.copy(alpha = 0.25f),
                disabledContentColor = colors.muted,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .tactilePress()
                .testTag("send_relay_button"),
        ) {
            if (isSending) {
                CircularProgressIndicator(
                    color = colors.onAccent,
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text("در حال ارسال...")
            } else {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.Send,
                    contentDescription = "ارسال پیام",
                    modifier = Modifier.size(17.dp),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text("ارسال مستقیم به مدیریت")
            }
        }
    }
}
