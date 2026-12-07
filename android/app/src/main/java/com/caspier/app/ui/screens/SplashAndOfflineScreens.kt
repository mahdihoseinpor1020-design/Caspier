package com.caspier.app.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.caspier.app.ui.components.CosmicBackground
import com.caspier.app.ui.components.GlowPrimaryButton
import com.caspier.app.ui.components.InteractiveCaspierLogo
import com.caspier.app.ui.theme.CaspierAccent
import com.caspier.app.ui.theme.CaspierBg
import com.caspier.app.ui.theme.CaspierSurface
import com.caspier.app.ui.theme.CaspierTextPrimary
import com.caspier.app.ui.theme.CaspierTextSecondary

@Composable
fun CaspierSplashOverlay(visible: Boolean) {
    var entered by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { entered = true }

    val alpha by animateFloatAsState(
        targetValue = if (entered) 1f else 0f,
        animationSpec = tween(durationMillis = 420, easing = FastOutSlowInEasing),
        label = "splashAlpha",
    )
    val scale by animateFloatAsState(
        targetValue = if (entered) 1f else 0.92f,
        animationSpec = tween(durationMillis = 420, easing = FastOutSlowInEasing),
        label = "splashScale",
    )

    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(120)),
        exit = fadeOut(tween(260, easing = FastOutSlowInEasing)),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(CaspierBg),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .alpha(alpha)
                    .scale(scale),
            ) {
                InteractiveCaspierLogo(size = 112.dp, interactive = false)
                Spacer(modifier = Modifier.height(14.dp))
                Text(
                    text = "کاسپیر",
                    color = CaspierTextPrimary,
                    fontSize = 32.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
            }
        }
    }
}

@Composable
fun OfflineErrorScreen(
    onRetry: () -> Unit,
) {
    CosmicBackground {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 28.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Box(
                    modifier = Modifier
                        .size(76.dp)
                        .background(CaspierSurface, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Canvas(modifier = Modifier.size(36.dp)) {
                        val stroke = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round)
                        val w = size.width
                        val h = size.height
                        drawArc(
                            color = CaspierTextSecondary,
                            startAngle = 225f,
                            sweepAngle = 90f,
                            useCenter = false,
                            topLeft = Offset(w * 0.08f, h * 0.18f),
                            size = Size(w * 0.84f, h * 0.84f),
                            style = stroke,
                        )
                        drawArc(
                            color = CaspierTextSecondary,
                            startAngle = 225f,
                            sweepAngle = 90f,
                            useCenter = false,
                            topLeft = Offset(w * 0.25f, h * 0.38f),
                            size = Size(w * 0.50f, h * 0.50f),
                            style = stroke,
                        )
                        drawCircle(
                            color = CaspierAccent,
                            radius = 2.6.dp.toPx(),
                            center = Offset(w * 0.5f, h * 0.78f),
                        )
                        drawLine(
                            color = CaspierAccent,
                            start = Offset(w * 0.18f, h * 0.82f),
                            end = Offset(w * 0.82f, h * 0.18f),
                            strokeWidth = 2.6.dp.toPx(),
                            cap = StrokeCap.Round,
                        )
                    }
                }

                Spacer(modifier = Modifier.height(22.dp))

                Text(
                    text = "اتصال برقرار نیست",
                    color = CaspierTextPrimary,
                    fontSize = 21.sp,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                )

                Spacer(modifier = Modifier.height(8.dp))

                Text(
                    text = "ارتباط با اینترنت یا سرور کاسپیر انجام نشد. لطفاً شبکه را بررسی کرده و دوباره تلاش کنید.",
                    color = CaspierTextSecondary,
                    fontSize = 14.sp,
                    lineHeight = 22.sp,
                    textAlign = TextAlign.Center,
                )

                Spacer(modifier = Modifier.height(26.dp))

                GlowPrimaryButton(
                    text = "تلاش دوباره",
                    onClick = onRetry,
                )
            }
        }
    }
}
