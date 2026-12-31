package com.benkhodabandeh.vincent

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/**
 * Vincent Display for Android — the capture companion app.
 *
 * The UI is the Vite page `mobile.html` (built into `mobile.html` + `assets/`
 * in the APK). It is served through WebViewAssetLoader on an https origin so
 * fonts and storage work as on the web. The Kotlin layer exposes the Camera2
 * RAW engine and the PC link through `window.VincentNative`.
 *
 * Diagnostics: page console lines, camera events, link traffic and UI logs all
 * go to the app log file. See VincentLog.path.
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var bridge: VincentBridge
    private lateinit var assetLoader: WebViewAssetLoader

    @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        VincentLog.init(this)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // A PC calibration session can run for several minutes. Keep the phone
        // awake so the WebView, the Wi-Fi link and the camera stay active until
        // the PC ends the session.
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        // WebView remote inspection is a debug-only tool. A release build must not
        // expose the page's JS bridge, camera data or storage to remote DevTools.
        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this)
        webView.setBackgroundColor(0xFF07080B.toInt())
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.allowFileAccess = false
        webView.settings.allowContentAccess = false
        webView.settings.textZoom = 100
        webView.overScrollMode = WebView.OVER_SCROLL_NEVER
        webView.isVerticalScrollBarEnabled = false
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "https" && url.host == "appassets.androidplatform.net") return false
                // Repo and release links open in the phone browser, not inside the app.
                if (url.scheme == "http" || url.scheme == "https") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                    } catch (e: Exception) {
                        VincentLog.e("Web", "Could not open the link in a browser: ${e.message}")
                    }
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                VincentLog.i("Web", "page loaded: $url")
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                val level = message.messageLevel()
                val line = "${message.message()} (${message.sourceId()}:${message.lineNumber()})"
                if (level == ConsoleMessage.MessageLevel.ERROR) VincentLog.e("Web", line) else VincentLog.i("Web", line)
                return true
            }
        }

        bridge = VincentBridge(this) { json -> emitEvent(json) }
        webView.addJavascriptInterface(bridge, "VincentNative")

        // Android 15+ draws apps edge to edge. A padded container keeps the page
        // below the status bar and above the gesture bar on every Android version.
        val root = FrameLayout(this)
        root.setBackgroundColor(0xFF07080B.toInt())
        root.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(root)

        webView.loadUrl("https://appassets.androidplatform.net/assets/www/mobile.html")
    }

    override fun onResume() {
        super.onResume()
        VincentLog.i("App", "resume")
    }

    override fun onPause() {
        VincentLog.i("App", "pause")
        super.onPause()
    }

    @Volatile
    private var alive = true

    override fun onDestroy() {
        VincentLog.i("App", "destroy")
        alive = false
        bridge.destroy()
        webView.removeJavascriptInterface("VincentNative")
        webView.destroy()
        super.onDestroy()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        VincentLog.i("App", "permission result: camera=$granted (request $requestCode)")
        emitEvent(JSONObject().put("type", "permission").put("camera", granted).put("requestCode", requestCode))
    }

    /** Call from the page to prompt for the camera permission. */
    fun requestCameraPermission(requestCode: Int) {
        VincentLog.i("App", "request camera permission")
        runOnUiThread { requestPermissions(arrayOf(Manifest.permission.CAMERA), requestCode) }
    }

    private fun emitEvent(json: JSONObject) {
        if (!alive) return
        val quoted = JSONObject.quote(json.toString())
        runOnUiThread {
            if (!alive) return@runOnUiThread
            webView.evaluateJavascript(
                "window.__vincentNativeEvent && window.__vincentNativeEvent($quoted)",
                null,
            )
        }
    }
}
