package ro.lumvi

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.WindowInsets
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import java.io.IOException

class MainActivity : Activity() {
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = FrameLayout(this)
        root.setBackgroundColor(bg())
        root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars())
            val ime = insets.getInsets(WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsets.CONSUMED
        }
        web = WebView(this)
        web.setBackgroundColor(bg())
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            // LAN fallback server is plain http while the page origin is https
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        }
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl("https://$HOST/index.html")
    }

    private fun bg(): Int {
        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        return Color.parseColor(if (night) "#121116" else "#F5F3EE")
    }

    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }

    // serve bundled web/dist from a secure https origin
    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
            val u = req.url
            if (u.host != HOST) return null
            var path = (u.path ?: "/").trimStart('/')
            if (path.isEmpty() || !path.contains('.')) path = "index.html"
            return try {
                val res = WebResourceResponse(mime(path), "utf-8", assets.open("web/$path"))
                res.responseHeaders = mapOf("Cache-Control" to if (path == "index.html") "no-cache" else "max-age=31536000")
                res
            } catch (_: IOException) {
                WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null)
            }
        }

        override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
            if (req.url.host == HOST) return false
            try { startActivity(Intent(Intent.ACTION_VIEW, req.url)) } catch (_: ActivityNotFoundException) {}
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = cb
            return try { startActivityForResult(params.createIntent(), REQ_FILE); true }
            catch (_: ActivityNotFoundException) { fileCallback = null; false }
        }
    }

    @Deprecated("Activity API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQ_FILE) return super.onActivityResult(requestCode, resultCode, data)
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        fileCallback = null
    }

    // back closes an open sheet first (the page listens for Escape)
    @Deprecated("Activity API")
    override fun onBackPressed() {
        web.evaluateJavascript("(()=>{if(document.querySelector('.scrim,.wall')){dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));return 1}return 0})()") {
            if (it != "1") finish()
        }
    }

    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private const val REQ_FILE = 1
        private fun mime(p: String) = when (p.substringAfterLast('.')) {
            "html" -> "text/html"; "js" -> "text/javascript"; "css" -> "text/css"; "svg" -> "image/svg+xml"
            "woff2" -> "font/woff2"; "json", "webmanifest" -> "application/json"; "png" -> "image/png"
            else -> "application/octet-stream"
        }
    }
}
