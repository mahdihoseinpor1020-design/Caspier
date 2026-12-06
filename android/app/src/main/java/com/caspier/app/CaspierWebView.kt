package com.caspier.app

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Message
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

object CaspierEndpoints {
    const val ALLOWED_HOST = "caspier-app.mahdi-hoseinpor1020.workers.dev"
    const val HOME_URL = "https://$ALLOWED_HOST"
}

private val ALLOWED_EXTERNAL_SCHEMES = setOf("http", "https", "tg", "tel", "mailto", "sms")

fun isAllowedCaspierUri(uri: Uri?): Boolean {
    if (uri == null) return false
    val scheme = uri.scheme?.lowercase() ?: return false
    val host = uri.host?.lowercase() ?: return false
    return scheme == "https" && host == CaspierEndpoints.ALLOWED_HOST
}

fun isNetworkAvailable(context: Context): Boolean {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        ?: return false
    val network = cm.activeNetwork ?: return false
    val caps = cm.getNetworkCapabilities(network) ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
}

fun openExternalUri(context: Context, uri: Uri) {
    val scheme = uri.scheme?.lowercase() ?: return
    if (scheme !in ALLOWED_EXTERNAL_SCHEMES) return
    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    try {
        context.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        // No compatible external app installed; ignore safely.
    }
}

class CaspierWebController(
    private val context: Context,
    private val onProgressChanged: (Int) -> Unit,
    private val onInitialPageReady: () -> Unit,
    private val onErrorStateChanged: (Boolean) -> Unit,
    private val onRequestAudioPermission: (PermissionRequest) -> Unit,
    private val onLaunchFileChooser: (
        ValueCallback<Array<Uri>>,
        WebChromeClient.FileChooserParams?,
    ) -> Boolean,
) {
    lateinit var swipeRefreshLayout: SwipeRefreshLayout
        private set

    lateinit var webView: WebView
        private set

    private var hasNotifiedInitialReady = false
    private var mainFrameErrorInCurrentLoad = false

    @SuppressLint("SetJavaScriptEnabled")
    fun createContainer(): SwipeRefreshLayout {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        val wv = WebView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(0xFF0B0F1A.toInt())
            isVerticalScrollBarEnabled = true
            isHorizontalScrollBarEnabled = false
            overScrollMode = WebView.OVER_SCROLL_IF_CONTENT_SCROLLS

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = false

                // Strictly forbid file/content access from web pages and mixed HTTP content
                allowFileAccess = false
                allowContentAccess = false
                @Suppress("DEPRECATION")
                allowFileAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                allowUniversalAccessFromFileURLs = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    safeBrowsingEnabled = true
                }

                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false

                mediaPlaybackRequiresUserGesture = false
                javaScriptCanOpenWindowsAutomatically = true
                setSupportMultipleWindows(true)
            }
        }

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(wv, true)
        }

        val swipe = SwipeRefreshLayout(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(0xFF0B0F1A.toInt())
            setColorSchemeColors(0xFF7C5CFF.toInt())
            setProgressBackgroundColorSchemeColor(0xFF131A2C.toInt())
            setOnChildScrollUpCallback { _, _ -> wv.scrollY > 0 || wv.canScrollVertically(-1) }
            setOnRefreshListener {
                reloadOrLoadHome()
            }
            addView(wv)
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?,
            ): Boolean {
                val uri = request?.url ?: return true
                if (isAllowedCaspierUri(uri)) {
                    return false
                }
                openExternalUri(context, uri)
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                mainFrameErrorInCurrentLoad = false
                onProgressChanged(8)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                swipe.isRefreshing = false
                onProgressChanged(100)
                CookieManager.getInstance().flush()
                if (!mainFrameErrorInCurrentLoad) {
                    onErrorStateChanged(false)
                }
                if (!hasNotifiedInitialReady) {
                    hasNotifiedInitialReady = true
                    onInitialPageReady()
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    mainFrameErrorInCurrentLoad = true
                    swipe.isRefreshing = false
                    onProgressChanged(0)
                    onErrorStateChanged(true)
                    if (!hasNotifiedInitialReady) {
                        hasNotifiedInitialReady = true
                        onInitialPageReady()
                    }
                }
            }

            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler?,
                error: SslError?,
            ) {
                handler?.cancel()
                mainFrameErrorInCurrentLoad = true
                swipe.isRefreshing = false
                onProgressChanged(0)
                onErrorStateChanged(true)
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                super.onProgressChanged(view, newProgress)
                onProgressChanged(newProgress)
                if (newProgress >= 100) {
                    swipe.isRefreshing = false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val origin = request.origin
                val validOrigin = isAllowedCaspierUri(origin)
                val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!validOrigin || !wantsAudio) {
                    request.deny()
                    return
                }
                onRequestAudioPermission(request)
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                if (filePathCallback == null) return false
                return onLaunchFileChooser(filePathCallback, fileChooserParams)
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                val tempWebView = WebView(context).apply {
                    var handled = false
                    fun routeAndDestroy(w: WebView?, targetUri: Uri?) {
                        if (!handled && targetUri != null) {
                            handled = true
                            if (isAllowedCaspierUri(targetUri)) {
                                wv.loadUrl(targetUri.toString())
                            } else {
                                openExternalUri(context, targetUri)
                            }
                        }
                        w?.stopLoading()
                        w?.destroy()
                    }
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            w: WebView?,
                            req: WebResourceRequest?,
                        ): Boolean {
                            routeAndDestroy(w, req?.url)
                            return true
                        }

                        override fun onPageStarted(w: WebView?, url: String?, favicon: Bitmap?) {
                            routeAndDestroy(w, url?.let(Uri::parse))
                        }
                    }
                }
                transport.webView = tempWebView
                resultMsg.sendToTarget()
                return true
            }
        }

        this.webView = wv
        this.swipeRefreshLayout = swipe

        if (!isNetworkAvailable(context)) {
            onErrorStateChanged(true)
            hasNotifiedInitialReady = true
            onInitialPageReady()
        } else {
            wv.loadUrl(CaspierEndpoints.HOME_URL)
        }

        return swipe
    }

    fun reloadOrLoadHome() {
        if (!isNetworkAvailable(context)) {
            swipeRefreshLayout.isRefreshing = false
            onProgressChanged(0)
            onErrorStateChanged(true)
            return
        }
        onErrorStateChanged(false)
        val current = webView.url
        if (current.isNullOrBlank() || current == "about:blank") {
            webView.loadUrl(CaspierEndpoints.HOME_URL)
        } else {
            webView.reload()
        }
    }

    fun canGoBack(): Boolean = ::webView.isInitialized && webView.canGoBack()

    fun goBack() {
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        }
    }

    fun destroy() {
        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.destroy()
        }
    }
}
