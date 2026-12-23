package com.lianyue.studyguard.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

// 处理 HyperOS 4.0 超级岛上的快捷按钮动作（结束专注/结束休息/收起超级岛）
class IslandActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        when (intent?.action) {
            ACTION_STOP_SESSION -> {
                LocalSessionStore.clear(context)
                HyperIslandHub.dismissIsland(context)
            }
            ACTION_DISMISS_ISLAND -> {
                HyperIslandHub.dismissIsland(context)
            }
        }
    }

    companion object {
        const val ACTION_STOP_SESSION = "com.lianyue.studyguard.mobile.ACTION_STOP_SESSION"
        const val ACTION_DISMISS_ISLAND = "com.lianyue.studyguard.mobile.ACTION_DISMISS_ISLAND"
    }
}

// 轻量本地专注/休息会话存储（供超级岛、CollectorService、MainActivity 共享实时状态）
data class LocalTimerSession(
    val kind: String, // "focus" | "break"
    val label: String,
    val startMs: Long,
    val endMs: Long,
)

object LocalSessionStore {
    const val PREF_NAME = "sg_local_session"

    @Volatile
    private var lastIslandPushMs: Long = 0L

    fun start(context: Context, kind: String, label: String, minutes: Int): LocalTimerSession {
        val now = System.currentTimeMillis()
        val end = now + minutes.coerceAtLeast(1) * 60_000L
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).edit()
            .putString("kind", kind)
            .putString("label", label)
            .putLong("start_ms", now)
            .putLong("end_ms", end)
            .apply()
        val sess = LocalTimerSession(kind, label, now, end)
        syncIsland(context, sess, force = true)
        return sess
    }

    fun current(context: Context): LocalTimerSession? {
        val sp = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        val kind = sp.getString("kind", "") ?: ""
        val label = sp.getString("label", "") ?: ""
        val startMs = sp.getLong("start_ms", 0L)
        val endMs = sp.getLong("end_ms", 0L)
        if (kind.isBlank() || endMs <= System.currentTimeMillis()) {
            if (kind.isNotBlank()) clear(context)
            return null
        }
        return LocalTimerSession(kind, label, startMs, endMs)
    }

    fun clear(context: Context) {
        lastIslandPushMs = 0L
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).edit()
            .remove("kind").remove("label").remove("start_ms").remove("end_ms").apply()
    }

    // 节流同步：硬件 Chronometer 已 120Hz 自主倒计时，仅每 15 秒平滑推进游标，避免每秒重推打断超级岛弹性动效
    fun syncIsland(context: Context, sess: LocalTimerSession? = current(context), force: Boolean = false) {
        if (sess == null) return
        val now = System.currentTimeMillis()
        val remainSec = ((sess.endMs - now) / 1000L).coerceAtLeast(0L)
        val totalSec = ((sess.endMs - sess.startMs) / 1000L).coerceAtLeast(60L)
        if (remainSec <= 0L) {
            clear(context)
            HyperIslandHub.dismissIsland(context)
            return
        }
        if (!force && now - lastIslandPushMs < 15_000L) return
        lastIslandPushMs = now
        if (sess.kind == "focus") {
            HyperIslandHub.showFocusIsland(context, sess.label, remainSec, totalSec, sess.endMs)
        } else {
            HyperIslandHub.showBreakIsland(context, remainSec, totalSec, sess.endMs)
        }
    }
}
