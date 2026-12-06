package com.caspier.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.caspier.app.ui.CaspierColors
import com.caspier.app.ui.CaspierTheme
import com.caspier.app.ui.OfflineErrorScreen
import com.caspier.app.ui.SplashOverlay
import kotlinx.coroutines.delay

class MainActivity : ComponentActivity() {

    private var pendingAudioPermissionRequest: PermissionRequest? = null
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val req = pendingAudioPermissionRequest
        pendingAudioPermissionRequest = null
        if (req != null) {
            if (granted) {
                req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            } else {
                req.deny()
            }
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        if (callback == null) return@registerForActivityResult

        var uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        if (uris == null && result.resultCode == RESULT_OK) {
            val clip = result.data?.clipData
            if (clip != null && clip.itemCount > 0) {
                uris = Array(clip.itemCount) { idx -> clip.getItemAt(idx).uri }
            }
        }
        callback.onReceiveValue(uris)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val darkBarStyle = SystemBarStyle.dark(0xFF0B0F1A.toInt())
        enableEdgeToEdge(
            statusBarStyle = darkBarStyle,
            navigationBarStyle = darkBarStyle,
        )

        setContent {
            CaspierTheme {
                var loadProgress by remember { mutableIntStateOf(0) }
                var hasError by remember { mutableStateOf(false) }
                var showSplash by remember { mutableStateOf(true) }
                var initialPageReady by remember { mutableStateOf(false) }
                var lastBackPressMs by remember { mutableLongStateOf(0L) }

                val controller = remember {
                    CaspierWebController(
                        context = this,
                        onProgressChanged = { loadProgress = it },
                        onInitialPageReady = { initialPageReady = true },
                        onErrorStateChanged = { hasError = it },
                        onRequestAudioPermission = { req -> handleAudioPermission(req) },
                        onLaunchFileChooser = { callback, params ->
                            launchSystemFilePicker(callback, params)
                        },
                    )
                }

                // Cap splash at 1.5s max; hide softly once ready or after deadline
                LaunchedEffect(Unit) {
                    delay(900)
                    val waitStep = 50L
                    var elapsed = 900L
                    while (!initialPageReady && elapsed < 1400L) {
                        delay(waitStep)
                        elapsed += waitStep
                    }
                    showSplash = false
                }

                DisposableEffect(controller) {
                    onDispose {
                        controller.destroy()
                    }
                }

                BackHandler {
                    if (!hasError && controller.canGoBack()) {
                        controller.goBack()
                    } else {
                        val now = System.currentTimeMillis()
                        if (now - lastBackPressMs <= 2000L) {
                            finish()
                        } else {
                            lastBackPressMs = now
                            Toast.makeText(
                                this@MainActivity,
                                "برای خروج دوباره بزنید",
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    }
                }

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(CaspierColors.Background)
                        .systemBarsPadding()
                        .imePadding(),
                ) {
                    AndroidView(
                        factory = { controller.createContainer() },
                        modifier = Modifier.fillMaxSize(),
                    )

                    if (hasError) {
                        OfflineErrorScreen(
                            onRetry = { controller.reloadOrLoadHome() },
                        )
                    }

                    if (!hasError && loadProgress in 1..99) {
                        LinearProgressIndicator(
                            progress = { loadProgress / 100f },
                            color = CaspierColors.Accent,
                            trackColor = Color.Transparent,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(2.5.dp)
                                .align(Alignment.TopCenter),
                        )
                    }

                    SplashOverlay(visible = showSplash)
                }
            }
        }
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        pendingAudioPermissionRequest?.deny()
        pendingAudioPermissionRequest = null
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        super.onDestroy()
    }

    private fun handleAudioPermission(request: PermissionRequest) {
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED

        if (granted) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            return
        }

        pendingAudioPermissionRequest?.deny()
        pendingAudioPermissionRequest = request
        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun launchSystemFilePicker(
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams?,
    ): Boolean {
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = callback

        val intent = try {
            params?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "image/*"
            }
        } catch (_: Exception) {
            Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "image/*"
            }
        }

        return try {
            fileChooserLauncher.launch(intent)
            true
        } catch (_: Exception) {
            pendingFileCallback?.onReceiveValue(null)
            pendingFileCallback = null
            false
        }
    }
}
