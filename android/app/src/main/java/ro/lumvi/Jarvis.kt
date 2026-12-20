package ro.lumvi

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

object Jarvis {
    const val CALL = "jarvis_call"
    const val BG = "lumvi_bg"
    const val CLIENTS = "lumvi_clients"
    const val LINK = "lumvi_link"
    fun prefs(c: Context) = c.getSharedPreferences("jarvis", Context.MODE_PRIVATE)

    fun channels(c: Context) {
        val nm = c.getSystemService(NotificationManager::class.java)
        // ringtone usage: the phone's ring/silent/vibrate mode decides sound and vibration
        val call = NotificationChannel(CALL, "Jarvis te sună", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 900, 700, 900, 700, 900)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        nm.createNotificationChannel(call)
        // the old channel was named "Jarvis ascultă", which sounded like a live mic; it only waits for alerts
        nm.deleteNotificationChannel("jarvis_bg")
        nm.createNotificationChannel(NotificationChannel(BG, "Lumvi în fundal", NotificationManager.IMPORTANCE_MIN).apply {
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_SECRET
        })
        nm.createNotificationChannel(NotificationChannel(CLIENTS, "Mesaje de la clienți", NotificationManager.IMPORTANCE_HIGH).apply { enableVibration(true) })
        // silent, it can come at night
        nm.createNotificationChannel(NotificationChannel(LINK, "Lumvi nu ajunge la server", NotificationManager.IMPORTANCE_LOW))
    }

    // last one that answered first; before 1.8 only that one was saved
    fun servers(c: Context): List<String> {
        val p = prefs(c); val last = p.getString("server", null)
        val all = JSONArray(p.getString("servers", null) ?: "[]")
        return (listOfNotNull(last) + (0 until all.length()).map { all.getString(it) }).distinct()
    }

    fun show(c: Context, channel: String, tag: String, id: Int, title: String, text: String, threadId: Long = 0) {
        val open = Intent(c, MainActivity::class.java).putExtra("thread", threadId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = PendingIntent.getActivity(c, threadId.toInt(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        c.getSystemService(NotificationManager::class.java).notify(tag, id, Notification.Builder(c, channel)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle(title).setContentText(text).setStyle(Notification.BigTextStyle().bigText(text))
            // own group: Android bundles loose ones with the service's, and a tap on the bundle loses the conversation
            .setGroup("$tag$id").setContentIntent(pi).setAutoCancel(true).build())
    }

    fun start(c: Context) {
        if (prefs(c).getString("token", null) == null) return
        c.startForegroundService(Intent(c, JarvisService::class.java))
    }

    fun ack(c: Context, id: Long) = thread {
        val p = prefs(c)
        try {
            val u = URL(p.getString("server", "") + "/api/jarvis/alerts/$id/ack").openConnection() as HttpURLConnection
            u.requestMethod = "POST"; u.doOutput = true
            u.setRequestProperty("authorization", "Bearer " + p.getString("token", ""))
            u.setRequestProperty("content-type", "application/json")
            u.outputStream.use { it.write("{}".toByteArray()) }
            u.responseCode; u.disconnect()
        } catch (_: Exception) {}
    }

    fun ring(c: Context, id: Long, text: String) {
        val open = Intent(c, CallActivity::class.java).putExtra("id", id).putExtra("text", text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = PendingIntent.getActivity(c, id.toInt(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(c, CALL)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle("Jarvis te sună")
            .setContentText(text)
            .setCategory(Notification.CATEGORY_CALL)
            .setFullScreenIntent(pi, true)
            .setContentIntent(pi)
            .setOngoing(true)
            .setTimeoutAfter(60_000)
            .build()
        n.flags = n.flags or Notification.FLAG_INSISTENT
        c.getSystemService(NotificationManager::class.java).notify(id.toInt(), n)
    }
}

class JarvisService : Service() {
    @Volatile private var running = false

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(i: Intent?, flags: Int, startId: Int): Int {
        Jarvis.channels(this)
        val n = Notification.Builder(this, Jarvis.BG).setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("Lumvi").setContentText("Pregătit pentru mementouri și mesaje de la clienți").build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(1, n)
        if (!running) { running = true; thread { loop() } }
        return START_STICKY
    }

    override fun onDestroy() { running = false; super.onDestroy() }

    private fun loop() {
        val p = Jarvis.prefs(this)
        val nm = getSystemService(NotificationManager::class.java)
        var good = System.currentTimeMillis()
        while (running) {
            val servers = Jarvis.servers(this); val token = p.getString("token", null)
            if (servers.isEmpty() || token == null) { stopSelf(); return }
            // the ping goes first so the token is not handed to whatever has that address on another network
            val server = servers.firstOrNull { try { JSONObject(get("$it/api/ping", null, 8_000).second).optString("app") == "lumvi" } catch (_: Exception) { false } }
            try {
                val code = if (server == null) 0 else poll(server, token)
                if (code == 200) {
                    good = System.currentTimeMillis()
                    nm.cancel("link", 0)
                    continue
                }
                if (code == 401 && p.getString("token", null) == token)
                    Jarvis.show(this, Jarvis.LINK, "link", 0, "Intră din nou în Lumvi", "Până intri, nu te pot anunța când scrie un client.")
            } catch (_: Exception) {}
            val online = getSystemService(ConnectivityManager::class.java).activeNetwork != null
            if (server == null && online && System.currentTimeMillis() - good > 3_600_000) {
                good = System.currentTimeMillis() + 6 * 3_600_000
                Jarvis.show(this, Jarvis.LINK, "link", 0, "Lumvi nu ajunge la server de o oră", "Nu te pot anunța când scrie un client. Dacă nu ești acasă, pornește Tailscale.")
            }
            Thread.sleep(if (server == null) 20_000 else 30_000)
        }
    }

    private fun get(url: String, token: String?, read: Int): Pair<Int, String> {
        val u = URL(url).openConnection() as HttpURLConnection
        try {
            u.connectTimeout = 8_000; u.readTimeout = read
            if (token != null) u.setRequestProperty("authorization", "Bearer $token")
            val code = u.responseCode
            return code to if (code == 200) u.inputStream.bufferedReader().readText() else ""
        } finally { u.disconnect() }
    }

    private fun poll(server: String, token: String): Int {
        val p = Jarvis.prefs(this)
        val (code, body) = get("$server/api/jarvis/alerts?wait=1&since=${p.getLong("since", 0)}&mail=${p.getLong("mail", -1)}", token, 70_000)
        // logged out while waiting
        if (code != 200 || p.getString("token", null) != token) return code
        p.edit().putString("server", server).apply()
        val o = JSONObject(body); val a = o.getJSONArray("alerts"); val m = o.getJSONObject("mail"); val list = m.getJSONArray("list")
        for (k in 0 until a.length()) {
            val x = a.getJSONObject(k); val id = x.getLong("id")
            if (id > p.getLong("since", 0)) { Jarvis.ring(this, id, x.getString("text")); p.edit().putLong("since", id).apply() }
        }
        for (k in 0 until list.length()) {
            val x = list.getJSONObject(k); val t = x.optLong("thread", 0)
            Jarvis.show(this, Jarvis.CLIENTS, if (t > 0) "thread" else "account", (if (t > 0) t else x.getLong("id")).toInt(), x.getString("title"), x.getString("text"), t)
        }
        // saved after showing: a crash in between repeats a notification, it never loses one
        p.edit().putLong("mail", m.getLong("cursor")).apply()
        return code
    }
}

class CallActivity : Activity() {
    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        setShowWhenLocked(true); setTurnScreenOn(true)
        val id = intent.getLongExtra("id", 0)
        val done = { Jarvis.ack(this, id); getSystemService(NotificationManager::class.java).cancel(id.toInt()) }
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setPadding(64, 64, 64, 64); setBackgroundColor(0xFF121116.toInt()) }
        root.addView(TextView(this).apply { text = "Jarvis"; textSize = 40f; setTextColor(0xFFC8F169.toInt()); gravity = Gravity.CENTER })
        root.addView(TextView(this).apply { text = intent.getStringExtra("text"); textSize = 20f; setTextColor(0xFFF1EFF6.toInt()); gravity = Gravity.CENTER; setPadding(0, 48, 0, 96) })
        val row = LinearLayout(this).apply { gravity = Gravity.CENTER }
        row.addView(Button(this).apply { text = "Respinge"; setOnClickListener { done(); finish() } })
        row.addView(Button(this).apply { text = "Deschide"; setOnClickListener { done(); startActivity(Intent(this@CallActivity, MainActivity::class.java)); finish() } })
        root.addView(row)
        setContentView(root)
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) { if (i.action == Intent.ACTION_BOOT_COMPLETED || i.action == Intent.ACTION_MY_PACKAGE_REPLACED) Jarvis.start(c) }
}
