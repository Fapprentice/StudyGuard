package com.lianyue.studyguard.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

object JitaiGuard {
    private const val CHANNEL_ID = "studyguard_jitai_alert"
    private const val ALERT_NOTIFICATION_ID = 7309
    private const val COOLDOWN_MS = 5 * 60 * 1000L

    @Volatile
    private var lastAlertAt: Long = 0L

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = context.getSystemService(NotificationManager::class.java)
            val ch = NotificationChannel(
                CHANNEL_ID,
                "行为契约即时提醒（JITAI）",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "娱乐额度告急或归零时弹出 If-Then 契约提醒"
            }
            nm.createNotificationChannel(ch)
        }
    }

    fun checkAndNotify(context: Context, currentPkg: String?, policy: JitaiPolicy?) {
        if (currentPkg.isNullOrBlank() || policy == null || policy.paused) return
        if (!policy.entertainPackages.contains(currentPkg)) return
        if (policy.remainMin > policy.warnThresholdMin) return

        val now = System.currentTimeMillis()
        if (now - lastAlertAt < COOLDOWN_MS) return
        lastAlertAt = now

        ensureChannel(context)
        val firstContract = policy.contracts.firstOrNull()
        val title = if (policy.remainMin <= 0.5) {
            "娱乐额度已归零 · 触发行为契约"
        } else {
            "娱乐额度仅剩 ${policy.remainMin.toInt()} 分钟"
        }
        val body = if (firstContract != null) {
            "契约：${firstContract.second}（或在 PC 完成 1 道 30 秒费曼回忆解锁 +10 分钟）"
        } else {
            "先做 2 次生理叹息冷静 10 秒，或回到 PC 完成 1 道费曼回忆换取 10 分钟放行。"
        }

        val intent = PendingIntent.getActivity(
            context,
            1,
            Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(context, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val n = builder
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentIntent(intent)
            .setAutoCancel(true)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(ALERT_NOTIFICATION_ID, n)
    }
}
