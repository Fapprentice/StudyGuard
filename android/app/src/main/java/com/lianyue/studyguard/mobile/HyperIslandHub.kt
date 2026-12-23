package com.lianyue.studyguard.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import org.json.JSONObject

// StudyGuard 5.0 · HyperOS 4.0 超级岛 × Android 16/17 Promoted Live Updates 流体动效中枢
object HyperIslandHub {
    const val CHANNEL_ISLAND = "sg_super_island"
    const val CHANNEL_JITAI = "sg_jitai_contract"
    const val CHANNEL_CAPTURE = "sg_voice_capture"

    const val NOTIF_ISLAND_ID = 7401
    const val NOTIF_JITAI_ID = 7402
    const val NOTIF_CAPTURE_ID = 7403
    const val NOTIF_INTENT_ID = 7404

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(NotificationManager::class.java)
        val islandCh = NotificationChannel(
            CHANNEL_ISLAND,
            "HyperOS 超级岛 · 实时专注与自由时间",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "在小米超级岛、状态栏和锁屏以流畅动效实时展示专注、休息与自由时间"
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
        }
        val jitaiCh = NotificationChannel(
            CHANNEL_JITAI,
            "行为契约与即时干预（JITAI）",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "娱乐额度告急或归零时触发 If-Then 行为契约与费曼解锁"
        }
        val captureCh = NotificationChannel(
            CHANNEL_CAPTURE,
            "随身语音与入库回执",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "离线语音转写、截图入库与离线队列同步完成提示"
            setShowBadge(false)
        }
        nm.createNotificationChannel(islandCh)
        nm.createNotificationChannel(jitaiCh)
        nm.createNotificationChannel(captureCh)
    }

    fun isHyperOs(): Boolean {
        val brand = (Build.BRAND ?: "").lowercase()
        val mfr = (Build.MANUFACTURER ?: "").lowercase()
        return brand.contains("xiaomi") || brand.contains("redmi") || brand.contains("poco") || mfr.contains("xiaomi")
    }

    fun canPostPromoted(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 36) return true
        val nm = context.getSystemService(NotificationManager::class.java)
        return try {
            nm.canPostPromotedNotifications()
        } catch (_: Exception) {
            false
        }
    }

    fun openPromotedNotificationSettings(context: Context) {
        val intents = listOf(
            Intent("android.settings.MANAGE_APP_PROMOTED_NOTIFICATIONS").apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            },
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL_ISLAND)
            },
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            },
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")),
        )
        for (i in intents) {
            try {
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(i)
                return
            } catch (_: Exception) {
            }
        }
    }

    // 构造 HyperOS 4.0 超级岛高阶 param_v2 JSON（支持原生硬件倒计时滚动 + 图标徽标 + 渐进进度）
    private fun buildHyperFocusParam(
        title: String,
        content: String,
        subContent: String,
        shortPill: String,
        accentHex: String,
        progressPct: Int,
        timeoutSec: Int,
        countdownEndMs: Long?,
    ): String {
        val safePct = progressPct.coerceIn(0, 100)
        val baseInfo = JSONObject().apply {
            put("type", 2)
            put("title", title.take(28))
            put("content", content.take(48))
            put("subContent", subContent.take(36))
            put("colorTitle", accentHex)
        }
        val smallIslandArea = JSONObject().apply {
            put("combinePicInfo", JSONObject().apply {
                put("picInfo", JSONObject().apply {
                    put("type", 1)
                    put("pic", "miui.focus.pic_logo")
                })
                put("title", shortPill.take(10))
                put("narrowFont", true)
            })
        }
        val bigIslandArea = JSONObject().apply {
            put("imageTextInfoLeft", JSONObject().apply {
                put("type", 1)
                put("picInfo", JSONObject().apply {
                    put("type", 1)
                    put("pic", "miui.focus.pic_logo")
                })
                put("textInfo", JSONObject().apply {
                    put("title", title.take(16))
                    put("content", subContent.take(20))
                    put("showHighlightColor", true)
                })
            })
            put("textInfoRight", JSONObject().apply {
                put("title", shortPill.take(10))
                put("content", "${safePct}%")
                put("showHighlightColor", true)
            })
        }
        val paramIsland = JSONObject().apply {
            put("islandProperty", 1)
            put("highlightColor", accentHex)
            put("smallIslandArea", smallIslandArea)
            put("bigIslandArea", bigIslandArea)
        }
        val progressInfo = JSONObject().apply {
            put("progress", safePct)
            put("colorProgress", accentHex)
            put("colorProgressEnd", "#A7F3D0")
        }
        val paramV2 = JSONObject().apply {
            put("business", "studyguard_live")
            put("ticker", "$title · $shortPill".take(36))
            put("enableFloat", true)
            put("isShowNotification", true)
            put("updatable", true)
            put("timeout", timeoutSec.coerceIn(10, 14400))
            put("baseInfo", baseInfo)
            put("progressInfo", progressInfo)
            put("param_island", paramIsland)
            if (countdownEndMs != null && countdownEndMs > System.currentTimeMillis()) {
                put("timerInfo", JSONObject().apply {
                    put("timerType", -1)
                    put("timerWhen", countdownEndMs)
                    put("timerTotal", timeoutSec * 1000L)
                })
            }
        }
        return JSONObject().put("param_v2", paramV2).toString()
    }

    private fun postLiveIsland(
        context: Context,
        smallIconRes: Int,
        title: String,
        content: String,
        subContent: String,
        shortPill: String,
        accentHex: String,
        segmentColors: Triple<String, String, String>,
        progressPct: Int,
        timeoutSec: Int,
        autoDismissAfterSec: Int? = null,
        countdownEndMs: Long?,
        actions: List<Notification.Action>,
        contentIntent: PendingIntent,
    ) {
        ensureChannels(context)
        val nm = context.getSystemService(NotificationManager::class.java)
        val accentColor = Color.parseColor(accentHex)
        val logoIcon = Icon.createWithResource(context, smallIconRes)
        val trackerIcon = Icon.createWithResource(context, R.drawable.ic_island_tracker)

        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(context, CHANNEL_ISLAND)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        builder
            .setSmallIcon(smallIconRes)
            .setLargeIcon(logoIcon)
            .setColor(accentColor)
            .setContentTitle(title)
            .setContentText(content)
            .setSubText(subContent)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(contentIntent)
            .setOngoing(autoDismissAfterSec == null)
            .setOnlyAlertOnce(autoDismissAfterSec == null)

        if (autoDismissAfterSec != null && autoDismissAfterSec > 0 && Build.VERSION.SDK_INT >= 26) {
            builder.setTimeoutAfter(autoDismissAfterSec * 1000L)
        }

        // 启用系统硬件级 120Hz 原生翻滚倒计时数字动画，告别硬刷闪烁
        if (countdownEndMs != null && countdownEndMs > System.currentTimeMillis()) {
            builder
                .setWhen(countdownEndMs)
                .setShowWhen(true)
                .setUsesChronometer(true)
                .setChronometerCountDown(true)
        }

        for (act in actions) {
            builder.addAction(act)
        }

        val safePct = progressPct.coerceIn(0, 100)
        if (Build.VERSION.SDK_INT >= 36) {
            val segments = listOf(
                Notification.ProgressStyle.Segment(20).setColor(Color.parseColor(segmentColors.first)),
                Notification.ProgressStyle.Segment(60).setColor(Color.parseColor(segmentColors.second)),
                Notification.ProgressStyle.Segment(20).setColor(Color.parseColor(segmentColors.third)),
            )
            val points = listOf(
                Notification.ProgressStyle.Point(20).setColor(Color.parseColor(segmentColors.first)),
                Notification.ProgressStyle.Point(80).setColor(Color.parseColor(segmentColors.third)),
            )
            val style = Notification.ProgressStyle()
                .setStyledByProgress(false)
                .setProgress(safePct)
                .setProgressSegments(segments)
                .setProgressPoints(points)
                .setProgressTrackerIcon(trackerIcon)
            builder.setStyle(style)
            builder.setShortCriticalText(shortPill.take(8))
        } else {
            builder.setProgress(100, safePct, false)
        }

        val picsBundle = Bundle().apply {
            putParcelable("miui.focus.pic_logo", logoIcon)
            putParcelable("miui.focus.pic_tracker", trackerIcon)
        }
        val extras = Bundle().apply {
            putBoolean("android.requestPromotedOngoing", true)
            putInt("miui.focus.protocol", 1)
            putBoolean("miui.focus.enableFloat", true)
            putBundle("miui.focus.pics", picsBundle)
            putString(
                "miui.focus.param",
                buildHyperFocusParam(
                    title = title,
                    content = content,
                    subContent = subContent,
                    shortPill = shortPill,
                    accentHex = accentHex,
                    progressPct = safePct,
                    timeoutSec = timeoutSec,
                    countdownEndMs = countdownEndMs,
                ),
            )
        }
        builder.addExtras(extras)
        nm.notify(NOTIF_ISLAND_ID, builder.build())
    }

    fun showFocusIsland(context: Context, label: String, remainSec: Long, totalSec: Long, endMs: Long) {
        val remMin = ((remainSec + 59) / 60).coerceAtLeast(1)
        val elapsed = (totalSec - remainSec).coerceAtLeast(0)
        val pct = if (totalSec > 0) ((elapsed * 100) / totalSec).toInt().coerceIn(2, 100) else 2
        val stageHint = when {
            pct < 20 -> "破冰启动 · 进入心流"
            pct < 80 -> "深度心流 · 屏蔽干扰"
            else -> "收尾冲刺 · 准备沉淀"
        }
        val openPi = PendingIntent.getActivity(
            context, 7410, Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stopPi = PendingIntent.getBroadcast(
            context, 7411,
            Intent(context, IslandActionReceiver::class.java).setAction(IslandActionReceiver.ACTION_STOP_SESSION),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stopAction = Notification.Action.Builder(null, "⏹ 结束专注", stopPi).build()
        val blockerPi = PendingIntent.getActivity(
            context, 7417,
            Intent(context, MainActivity::class.java).putExtra(JitaiGuard.EXTRA_OPEN_BLOCKER, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val blockerAction = Notification.Action.Builder(null, "❓ 记困难", blockerPi).build()
        postLiveIsland(
            context = context,
            smallIconRes = R.drawable.ic_island_focus,
            title = "心流 · $label",
            content = "$stageHint · 剩余 $remMin 分钟",
            subContent = "StudyGuard 心流护航",
            shortPill = "专注${remMin}m",
            accentHex = "#2E6F5E",
            segmentColors = Triple("#6EE7B7", "#2E6F5E", "#10B981"),
            progressPct = pct,
            timeoutSec = (remainSec + 60).toInt(),
            countdownEndMs = endMs,
            actions = listOf(blockerAction, stopAction),
            contentIntent = openPi,
        )
    }

    fun showBreakIsland(context: Context, remainSec: Long, totalSec: Long, endMs: Long) {
        val remMin = ((remainSec + 59) / 60).coerceAtLeast(1)
        val elapsed = (totalSec - remainSec).coerceAtLeast(0)
        val pct = if (totalSec > 0) ((elapsed * 100) / totalSec).toInt().coerceIn(2, 100) else 2
        val openPi = PendingIntent.getActivity(
            context, 7412, Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stopPi = PendingIntent.getBroadcast(
            context, 7413,
            Intent(context, IslandActionReceiver::class.java).setAction(IslandActionReceiver.ACTION_STOP_SESSION),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val doneAction = Notification.Action.Builder(null, "✓ 结束休息", stopPi).build()
        postLiveIsland(
            context = context,
            smallIconRes = R.drawable.ic_island_break,
            title = "安心休息 · 精力恢复",
            content = "远眺放松 · 剩余 $remMin 分钟后回流",
            subContent = "StudyGuard 休息中",
            shortPill = "休${remMin}m",
            accentHex = "#B47B32",
            segmentColors = Triple("#FDE68A", "#F59E0B", "#B47B32"),
            progressPct = pct,
            timeoutSec = (remainSec + 60).toInt(),
            countdownEndMs = endMs,
            actions = listOf(doneAction),
            contentIntent = openPi,
        )
    }

    // 脉冲式余额消耗超级岛：每隔一定区间优雅上岛提醒，展示 autoDismissSec 秒后系统自动收起消失
    fun showBudgetPulseIsland(
        context: Context,
        remainMin: Int,
        appName: String,
        displayDurationSec: Int = 15,
    ) {
        val safeRemain = remainMin.coerceAtLeast(0)
        val maxRef = maxOf(60, safeRemain)
        val pct = ((safeRemain * 100) / maxRef).coerceIn(2, 100)
        val low = safeRemain <= 15
        val feynmanPi = PendingIntent.getActivity(
            context, 7414,
            Intent(context, MainActivity::class.java).putExtra(JitaiGuard.EXTRA_OPEN_FEYNMAN, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val feynmanAction = Notification.Action.Builder(null, "🔓 费曼+10分", feynmanPi).build()
        postLiveIsland(
            context = context,
            smallIconRes = R.drawable.ic_island_budget,
            title = if (low) "自由时间紧张 · 仅剩 ${safeRemain} 分" else "自由时间消耗中 · 剩余 ${safeRemain} 分",
            content = "正在使用 $appName · 把握节奏，${displayDurationSec}秒后自动收起",
            subContent = "共享自由预算提醒",
            shortPill = "余${safeRemain}m",
            accentHex = if (low) "#C2410C" else "#B47B32",
            segmentColors = if (low) Triple("#FCA5A5", "#EA580C", "#C2410C") else Triple("#FDE68A", "#D97706", "#B47B32"),
            progressPct = pct,
            timeoutSec = displayDurationSec,
            autoDismissAfterSec = displayDurationSec,
            countdownEndMs = null,
            actions = listOf(feynmanAction),
            contentIntent = feynmanPi,
        )
    }

    fun showTestIsland(context: Context, remainMin: Int) {
        val safeRemain = if (remainMin >= 0) remainMin else 147
        val demoEndMs = System.currentTimeMillis() + 3 * 60_000L
        val openPi = PendingIntent.getActivity(
            context, 7415, Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val dismissPi = PendingIntent.getBroadcast(
            context, 7416,
            Intent(context, IslandActionReceiver::class.java).setAction(IslandActionReceiver.ACTION_DISMISS_ISLAND),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val closeAction = Notification.Action.Builder(null, "收起超级岛", dismissPi).build()
        postLiveIsland(
            context = context,
            smallIconRes = R.drawable.ic_island_focus,
            title = "StudyGuard 超级岛 · 流体预览",
            content = "自由时间 ${safeRemain} 分 · 分段星芒进度 + 原生硬件倒计时",
            subContent = "HyperOS 4.0 Live Update",
            shortPill = "余${safeRemain}m",
            accentHex = "#2E6F5E",
            segmentColors = Triple("#6EE7B7", "#2E6F5E", "#10B981"),
            progressPct = 42,
            timeoutSec = 180,
            countdownEndMs = demoEndMs,
            actions = listOf(closeAction),
            contentIntent = openPi,
        )
    }

    fun dismissIsland(context: Context) {
        context.getSystemService(NotificationManager::class.java).cancel(NOTIF_ISLAND_ID)
    }

    fun showDualUseIntentPrompt(context: Context, pkg: String, appName: String) {
        ensureChannels(context)
        val studyPi = PendingIntent.getBroadcast(
            context, 7441,
            Intent(context, JitaiActionReceiver::class.java)
                .setAction(JitaiActionReceiver.ACTION_INTENT_STUDY)
                .putExtra(JitaiActionReceiver.EXTRA_PKG, pkg),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val researchPi = PendingIntent.getBroadcast(
            context, 7442,
            Intent(context, JitaiActionReceiver::class.java)
                .setAction(JitaiActionReceiver.ACTION_INTENT_RESEARCH)
                .putExtra(JitaiActionReceiver.EXTRA_PKG, pkg),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val entertainPi = PendingIntent.getBroadcast(
            context, 7443,
            Intent(context, JitaiActionReceiver::class.java)
                .setAction(JitaiActionReceiver.ACTION_INTENT_ENTERTAIN)
                .putExtra(JitaiActionReceiver.EXTRA_PKG, pkg),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(context, CHANNEL_CAPTURE)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        if (Build.VERSION.SDK_INT >= 26) {
            builder.setTimeoutAfter(25_000L)
        }
        val notif = builder
            .setSmallIcon(R.drawable.ic_island_tracker)
            .setColor(Color.parseColor("#2E6F5E"))
            .setContentTitle("即将使用 $appName")
            .setContentText("选择本次意图：学习/查资料将免打扰 15 分钟")
            .addAction(Notification.Action.Builder(null, "📖 学习 15m", studyPi).build())
            .addAction(Notification.Action.Builder(null, "🔎 查资料", researchPi).build())
            .addAction(Notification.Action.Builder(null, "🎮 娱乐放松", entertainPi).build())
            .setAutoCancel(true)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(NOTIF_INTENT_ID, notif)
    }

    fun showJitaiContract(
        context: Context,
        currentPkg: String,
        remainMin: Int,
        contractText: String?,
        customTitle: String? = null,
        actionKind: String = "feynman",
        receiptNonce: String? = null,
    ) {
        ensureChannels(context)
        val title = customTitle?.takeIf { it.isNotBlank() }
            ?: if (remainMin <= 0) "自由时间已归零 · 行为契约触发" else "自由时间仅剩 ${remainMin} 分钟"
        val body = if (!contractText.isNullOrBlank()) {
            contractText
        } else {
            "先做 2 次生理叹息冷静 10 秒，或用 2 分钟碎片学习切换状态。"
        }
        val openPi = PendingIntent.getActivity(
            context, 7420, Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val extraKey = when (actionKind) {
            "study" -> JitaiGuard.EXTRA_OPEN_STUDY
            "blocker" -> JitaiGuard.EXTRA_OPEN_BLOCKER
            else -> JitaiGuard.EXTRA_OPEN_FEYNMAN
        }
        val midLabel = when (actionKind) {
            "study" -> "🧠 2分钟复习"
            "blocker" -> "❓ 记录困难"
            else -> "🔓 费曼+10分"
        }
        val midPi = PendingIntent.getActivity(
            context, 7421,
            Intent(context, MainActivity::class.java).putExtra(extraKey, true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val followPi = PendingIntent.getBroadcast(
            context, 7422,
            Intent(context, JitaiActionReceiver::class.java)
                .setAction(JitaiActionReceiver.ACTION_FOLLOWED)
                .putExtra(JitaiActionReceiver.EXTRA_PKG, currentPkg),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val dismissPi = PendingIntent.getBroadcast(
            context, 7423,
            Intent(context, JitaiActionReceiver::class.java)
                .setAction(JitaiActionReceiver.ACTION_DISMISSED)
                .putExtra(JitaiActionReceiver.EXTRA_PKG, currentPkg),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(context, CHANNEL_JITAI)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val notif = builder
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setSmallIcon(R.drawable.ic_island_budget)
            .setColor(Color.parseColor("#C2410C"))
            .setContentIntent(openPi)
            .addAction(Notification.Action.Builder(null, "✓ 回到正轨", followPi).build())
            .addAction(Notification.Action.Builder(null, midLabel, midPi).build())
            .addAction(Notification.Action.Builder(null, "✕ 先不看", dismissPi).build())
            .setAutoCancel(true)
            .build()
        if (receiptNonce != null) notif.extras.putString(SharedLearningTips.RECEIPT, receiptNonce)
        context.getSystemService(NotificationManager::class.java).notify(NOTIF_JITAI_ID, notif)
    }

    fun showCaptureReceipt(context: Context, title: String, detail: String) {
        ensureChannels(context)
        val openPi = PendingIntent.getActivity(
            context, 7430, Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(context, CHANNEL_CAPTURE)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val notif = builder
            .setSmallIcon(R.drawable.ic_island_tracker)
            .setColor(Color.parseColor("#2E6F5E"))
            .setContentTitle(title)
            .setContentText(detail)
            .setContentIntent(openPi)
            .setAutoCancel(true)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(NOTIF_CAPTURE_ID, notif)
    }
}
