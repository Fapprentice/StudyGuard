package com.lianyue.studyguard.mobile

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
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
        val notif = notification("正在统计手机使用")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFICATION_ID, notif)
        }
        Scheduler.schedule(applicationContext)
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
                } catch (e: Exception) {
                    Log.w(TAG, "Collector tick failed", e)
                }
            }, 5, 60, TimeUnit.SECONDS)
        }
        return START_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "Foreground dataSync quota reached (type=$fgsType); handing off to JobScheduler")
        Scheduler.schedule(applicationContext)
        stopSelf(startId)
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
        private const val TAG = "StudyGuardCollector"
        private const val CHANNEL_ID = "studyguard_collector"
        private const val NOTIFICATION_ID = 7301
        const val ACTION_STOP = "com.lianyue.studyguard.mobile.STOP"

        fun start(context: Context) {
            val intent = Intent(context, CollectorService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
                else context.startService(intent)
            } catch (e: Exception) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && e is ForegroundServiceStartNotAllowedException) {
                    Log.w(TAG, "Foreground service start blocked by OS; falling back to JobScheduler", e)
                    Scheduler.schedule(context.applicationContext)
                } else {
                    throw e
                }
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, CollectorService::class.java))
        }
    }
}
