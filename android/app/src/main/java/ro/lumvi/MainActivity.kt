package ro.lumvi

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONObject
import java.io.IOException
import java.util.Locale

class MainActivity : Activity() {
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var rec: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var gen = 0
    private var busyRetry = false
    private var listening = false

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
            // Jarvis reads answers aloud after the job finishes, not on a tap
            mediaPlaybackRequiresUserGesture = false
            // LAN fallback server is plain http while the page origin is https
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        }
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.addJavascriptInterface(Bridge(), "LumviAndroid")
        Jarvis.start(this)
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        if (bg() != Color.parseColor("#121116")) window.insetsController?.setSystemBarsAppearance(WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS)
        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl("https://$HOST/index.html")
    }

    override fun onNewIntent(i: Intent) { super.onNewIntent(i); intent = i; openThread() }

    // a tapped client notification; on a cold start the page is not there yet and onPageFinished calls again
    private fun openThread() {
        val t = intent.getLongExtra("thread", 0)
        if (t > 0) web.evaluateJavascript("window.lumviMail?(lumviMail($t),1):0") { if (it == "1") intent.removeExtra("thread") }
    }

    private fun bg(): Int {
        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        return Color.parseColor(if (night) "#121116" else "#F5F3EE")
    }

    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }

    private inner class Bridge {
        // called at start for the owner's profile: remember where to listen and start the background service
        @JavascriptInterface
        fun watch(servers: String?, token: String?) {
            if (servers.isNullOrEmpty() || token.isNullOrEmpty()) return
            Jarvis.prefs(this@MainActivity).edit().putString("servers", servers).putString("token", token).apply()
            runOnUiThread {
                if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                    requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 2)
                val nm = getSystemService(android.app.NotificationManager::class.java)
                if (android.os.Build.VERSION.SDK_INT >= 34 && !nm.canUseFullScreenIntent() && !Jarvis.prefs(this@MainActivity).getBoolean("askedFsi", false)) {
                    Jarvis.prefs(this@MainActivity).edit().putBoolean("askedFsi", true).apply()
                    try { startActivity(Intent(android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName"))) } catch (_: ActivityNotFoundException) {}
                }
                nm.cancel("link", 0)
                // in deep sleep Android delays the network of apps it saves battery on
                if (!getSystemService(android.os.PowerManager::class.java).isIgnoringBatteryOptimizations(packageName) && !Jarvis.prefs(this@MainActivity).getBoolean("askedBattery", false)) {
                    Jarvis.prefs(this@MainActivity).edit().putBoolean("askedBattery", true).apply()
                    try { startActivity(Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) } catch (_: ActivityNotFoundException) {}
                }
                Jarvis.start(this@MainActivity)
            }
        }

        @JavascriptInterface
        fun stop() {
            Jarvis.prefs(this@MainActivity).edit().remove("token").apply()
            stopService(Intent(this@MainActivity, JarvisService::class.java))
            getSystemService(android.app.NotificationManager::class.java).cancelAll()
        }

        @JavascriptInterface
        fun muted(): Boolean {
            val nm = getSystemService(android.app.NotificationManager::class.java)
            return !nm.areNotificationsEnabled() || nm.getNotificationChannel(Jarvis.CLIENTS)?.importance == 0
        }

        @JavascriptInterface
        fun unmute() = startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName))

        @JavascriptInterface fun listen() = runOnUiThread { busyRetry = true; startListen() }
        @JavascriptInterface fun stopListen() = runOnUiThread { rec?.stopListening() }
        @JavascriptInterface fun speak(t: String) = runOnUiThread { say(t) }
        @JavascriptInterface fun hush() = runOnUiThread { tts?.stop() }
    }

    private fun js(f: String, vararg a: Any) = web.evaluateJavascript("window.$f&&$f(${a.joinToString(",") { if (it is String) JSONObject.quote(it) else it.toString() }})", null)

    private fun startListen() {
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), 3)
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { js("__jarvisListenEnd", "recunoașterea vocală lipsește pe telefon"); return }
        tts?.stop()
        // callbacks from a destroyed recognizer must not end the new session
        val me = ++gen
        rec?.destroy()
        listening = true
        rec = SpeechRecognizer.createSpeechRecognizer(this).apply {
            setRecognitionListener(object : RecognitionListener {
                fun ok() = me == gen
                fun text(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                override fun onPartialResults(b: Bundle?) { if (ok()) text(b)?.let { js("__jarvisHeard", it, false) } }
                override fun onResults(b: Bundle?) { if (!ok()) return; listening = false; text(b)?.let { js("__jarvisHeard", it, true) }; js("__jarvisListenEnd", "") }
                override fun onError(e: Int) {
                    if (!ok()) return
                    if (e == SpeechRecognizer.ERROR_RECOGNIZER_BUSY && busyRetry) {
                        busyRetry = false; rec?.cancel(); web.postDelayed({ if (me == gen) startListen() }, 300); return
                    }
                    listening = false
                    val quiet = e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || e == SpeechRecognizer.ERROR_CLIENT
                    js("__jarvisListenEnd", when {
                        quiet -> ""
                        e == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "not-allowed"
                        e == SpeechRecognizer.ERROR_NETWORK || e == SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "fără internet pentru recunoașterea vocală"
                        e == SpeechRecognizer.ERROR_AUDIO -> "microfonul e ocupat"
                        else -> "cod $e"
                    })
                }
                override fun onReadyForSpeech(p: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(v: Float) {}
                override fun onBufferReceived(b: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(t: Int, p: Bundle?) {}
            })
            startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ro-RO")
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true))
        }
    }

    override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, res: IntArray) {
        if (code != 3) return super.onRequestPermissionsResult(code, perms, res)
        if (res.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) startListen() else js("__jarvisListenEnd", "not-allowed")
    }

    // leaving the app ends listening cleanly instead of leaving the orb stuck on "Ascult"
    override fun onPause() {
        if (listening) { listening = false; gen++; rec?.cancel(); js("__jarvisListenEnd", "") }
        super.onPause()
    }

    private fun say(t: String) {
        val go = { tts?.speak(t, TextToSpeech.QUEUE_FLUSH, null, "j") }
        if (tts != null) { go(); return }
        tts = TextToSpeech(this) { ok ->
            if (ok != TextToSpeech.SUCCESS) { js("__jarvisSpoke"); return@TextToSpeech }
            tts?.language = Locale("ro", "RO")
            tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) {}
                override fun onDone(id: String?) { runOnUiThread { js("__jarvisSpoke") } }
                @Deprecated("") override fun onError(id: String?) { runOnUiThread { js("__jarvisSpoke") } }
            })
            go()
        }
    }

    override fun onDestroy() { gen++; rec?.destroy(); tts?.shutdown(); web.destroy(); super.onDestroy() }

    // serve bundled web/dist from a secure https origin
    private inner class Client : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String) = openThread()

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
