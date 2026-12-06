package com.lianyue.studyguard.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class CollectorService : Service() {
    private val executor = Executors.newSingleThreadScheduledExecutor()
    @Volatile private var scheduled = false

    override fun onCreate() {
        super.onCreate()
        val channel = NotificationChannel(
            CHANNEL_ID, "手机用量统计", NotificationManager.IMPORTANCE_LOW
        )
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        JitaiGuard.ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(NOTIFICATION_ID, notification("正在统计手机使用"))
        if (!scheduled) {
            scheduled = true
            executor.scheduleWithFixedDelay({
            try {
                val r = SyncCoordinator.run(applicationContext)
                val prefs = Prefs(applicationContext)
                val policy = LanDirectClient.fetchPolicy(applicationContext)
                if (policy != null) {
                    JitaiGuard.checkAndNotify(applicationContext, prefs.currentPkg, policy)
                }
                val text = if (r.ok && r.rows > 0) "已同步 ${r.rows} 个应用" else r.msg
                getSystemService(NotificationManager::class.java).notify(
                    NOTIFICATION_ID, notification(text)
                )
            } catch (_: Exception) {
            }
            }, 5, 60, TimeUnit.SECONDS)
        }
        return START_STICKY
    }

    private fun notification(text: String): Notification {
        val intent = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("StudyGuard Mobile")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentIntent(intent)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "studyguard_collector"
        private const val NOTIFICATION_ID = 7301
        const val ACTION_STOP = "com.lianyue.studyguard.mobile.STOP"

        fun start(context: Context) {
            val intent = Intent(context, CollectorService::class.java)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
            else context.startService(intent)
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, CollectorService::class.java))
        }
    }
}
