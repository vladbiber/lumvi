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
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

object Jarvis {
    const val CALL = "jarvis_call"
    const val BG = "lumvi_bg"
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
        val n = Notification.Builder(this, Jarvis.BG).setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("Lumvi").setContentText("Pregătit pentru mementouri").build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(1, n)
        if (!running) { running = true; thread { loop() } }
        return START_STICKY
    }

    override fun onDestroy() { running = false; super.onDestroy() }

    private fun loop() {
        val p = Jarvis.prefs(this)
        while (running) {
            val server = p.getString("server", null); val token = p.getString("token", null)
            if (server == null || token == null) { stopSelf(); return }
            try {
                val since = p.getLong("since", 0)
                val u = URL("$server/api/jarvis/alerts?wait=1&since=$since").openConnection() as HttpURLConnection
                u.connectTimeout = 10_000; u.readTimeout = 70_000
                u.setRequestProperty("authorization", "Bearer $token")
                val code = u.responseCode
                if (code == 200) {
                    val a = JSONArray(u.inputStream.bufferedReader().readText())
                    for (k in 0 until a.length()) {
                        val o = a.getJSONObject(k); val id = o.getLong("id")
                        if (id > p.getLong("since", 0)) { Jarvis.ring(this, id, o.getString("text")); p.edit().putLong("since", id).apply() }
                    }
                } else Thread.sleep(if (code == 401) 300_000 else 30_000)
                u.disconnect()
            } catch (_: Exception) { Thread.sleep(15_000) }
        }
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
    override fun onReceive(c: Context, i: Intent) { if (i.action == Intent.ACTION_BOOT_COMPLETED) Jarvis.start(c) }
}
