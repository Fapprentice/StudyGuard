package com.lianyue.studyguard.mobile

import android.content.Context
import java.util.Calendar

// 双用途应用（如 B站/YouTube/小红书）的轻量使用意图租约，避免每次打开都弹窗打扰
object AppIntentStore {
    private const val PREF_NAME = "sg_app_intent_lease"

    fun setIntent(context: Context, pkg: String, intentKind: String, durationMin: Int) {
        if (pkg.isBlank()) return
        val until = System.currentTimeMillis() + durationMin.coerceAtLeast(1) * 60_000L
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).edit()
            .putString("kind_$pkg", intentKind)
            .putLong("until_$pkg", until)
            .apply()
    }

    fun activeIntent(context: Context, pkg: String): String? {
        if (pkg.isBlank()) return null
        val sp = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        val until = sp.getLong("until_$pkg", 0L)
        if (until <= System.currentTimeMillis()) return null
        return sp.getString("kind_$pkg", null)
    }

    fun isStudyLeaseActive(context: Context, pkg: String): Boolean {
        val kind = activeIntent(context, pkg)
        return kind == "study" || kind == "research"
    }
}

object JitaiGuard {
    const val EXTRA_OPEN_FEYNMAN = "extra_open_feynman"
    const val EXTRA_OPEN_STUDY = "extra_open_study"
    const val EXTRA_OPEN_BLOCKER = "extra_open_blocker"

    private const val PREF_STATE = "sg_jitai_state"
    private const val BASE_COOLDOWN_MS = 5 * 60 * 1000L
    private const val CONTINUOUS_BINGE_MS = 25 * 60 * 1000L
    private const val PULSE_NORMAL_INTERVAL_MS = 10 * 60 * 1000L
    private const val PULSE_LOW_INTERVAL_MS = 5 * 60 * 1000L
    private const val PULSE_DISPLAY_SEC = 15

    @Volatile
    private var lastAlertAt: Long = 0L

    @Volatile
    private var lastIntentPromptAt: Long = 0L

    @Volatile
    private var lastBudgetPulseAt: Long = 0L

    @Volatile
    private var lastBudgetPulseRemain: Int = -1

    @Volatile
    private var lastEntertainPkg: String = ""

    @Volatile
    private var continuousEntertainPkg: String = ""

    @Volatile
    private var continuousEntertainStartMs: Long = 0L

    fun ensureChannel(context: Context) {
        HyperIslandHub.ensureChannels(context)
    }

    // 干预疲劳与自适应退避：连续忽略时拉长冷却并切换更温柔的提醒方式；采纳后重置
    fun recordUserFeedback(context: Context, followed: Boolean) {
        val sp = context.getSharedPreferences(PREF_STATE, Context.MODE_PRIVATE)
        val cur = sp.getInt("consecutive_dismissals", 0)
        val next = if (followed) 0 else (cur + 1).coerceAtMost(6)
        sp.edit()
            .putInt("consecutive_dismissals", next)
            .putLong("last_feedback_at", System.currentTimeMillis())
            .apply()
    }

    private fun consecutiveDismissals(context: Context): Int {
        return context.getSharedPreferences(PREF_STATE, Context.MODE_PRIVATE)
            .getInt("consecutive_dismissals", 0)
    }

    private fun effectiveCooldownMs(context: Context, policy: JitaiPolicy): Long {
        val dismiss = consecutiveDismissals(context)
        val fatigueMult = when {
            dismiss >= 4 -> 12L // 60 min
            dismiss >= 3 -> 6L  // 30 min
            dismiss >= 2 -> 3L  // 15 min
            else -> 1L          // 5 min
        }
        val gentleMult = if (policy.gentleOverride || (policy.sleepHours != null && policy.sleepHours < 6.0)) 2L else 1L
        return BASE_COOLDOWN_MS * fatigueMult * gentleMult
    }

    private fun appLabel(context: Context, pkg: String): String {
        return try {
            val pm = context.packageManager
            pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
        } catch (_: Exception) {
            pkg.substringAfterLast('.')
        }
    }

    fun updateLiveQuotaProgress(context: Context, currentPkg: String?, policy: JitaiPolicy?) {
        // 若用户正在本地专注或休息倒计时，优先保活专注/休息超级岛
        val activeLocal = LocalSessionStore.current(context)
        if (activeLocal != null) {
            LocalSessionStore.syncIsland(context, activeLocal)
            return
        }
        if (currentPkg.isNullOrBlank() || policy == null || policy.paused || !policy.entertainPackages.contains(currentPkg)) {
            lastEntertainPkg = ""
            continuousEntertainPkg = ""
            continuousEntertainStartMs = 0L
            return
        }
        if (AppIntentStore.isStudyLeaseActive(context, currentPkg)) {
            return
        }

        val now = System.currentTimeMillis()
        if (continuousEntertainPkg != currentPkg) {
            continuousEntertainPkg = currentPkg
            continuousEntertainStartMs = now
        }

        val remain = policy.remainMin.coerceAtLeast(0.0).toInt()
        val intervalMs = if (remain <= 15) PULSE_LOW_INTERVAL_MS else PULSE_NORMAL_INTERVAL_MS
        val switchedToEntertain = lastEntertainPkg != currentPkg
        val crossedDropStep = lastBudgetPulseRemain >= 0 && (lastBudgetPulseRemain - remain) >= 10
        val intervalReached = (now - lastBudgetPulseAt) >= intervalMs

        // 刚进入娱乐 App，或间隔达到区间（常规 10 分钟 / 低余量 5 分钟），或余额跨度消耗满 10 分钟时脉冲上岛，15 秒后自动收起
        if (switchedToEntertain || intervalReached || crossedDropStep) {
            lastEntertainPkg = currentPkg
            lastBudgetPulseAt = now
            lastBudgetPulseRemain = remain
            HyperIslandHub.showBudgetPulseIsland(
                context = context,
                remainMin = remain,
                appName = appLabel(context, currentPkg),
                displayDurationSec = PULSE_DISPLAY_SEC,
            )
        }
    }

    fun checkAndNotify(context: Context, currentPkg: String?, policy: JitaiPolicy?) {
        if (currentPkg.isNullOrBlank() || policy == null || policy.paused) return
        // 尊重电脑端 Thompson Sampling / MRT 随机静默观察臂
        if (!policy.interventionAllowed || LocalSessionStore.current(context) != null) return
        // 已声明学习/查资料意图租约时保持安静
        if (AppIntentStore.isStudyLeaseActive(context, currentPkg)) return

        val now = System.currentTimeMillis()
        val isDualUse = policy.dualUsePackages.contains(currentPkg)
        val isEntertain = policy.entertainPackages.contains(currentPkg)
        if (!isEntertain && !isDualUse) return

        // 场景 A：双用途应用（如 B站/YouTube）仅在高风险情境（电脑专注中或余额 <= 30m）且无租约时触发轻量意图确认
        if (isDualUse && AppIntentStore.activeIntent(context, currentPkg) == null &&
            (policy.pcFocusActive || policy.remainMin <= 30.0) &&
            (now - lastIntentPromptAt >= 20 * 60_000L)
        ) {
            lastIntentPromptAt = now
            HyperIslandHub.showDualUseIntentPrompt(context, currentPkg, appLabel(context, currentPkg))
            return
        }

        if (!isEntertain) return

        // 场景 B：今日已深度专注 >= 90 分钟且额度充裕时，主动允许安心休息，不打扰
        if (policy.todayStudyMin >= 90 && policy.remainMin > policy.warnThresholdMin && !policy.pcFocusActive) {
            return
        }

        val cooldown = effectiveCooldownMs(context, policy)
        if (now - lastAlertAt < cooldown) return

        val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
        val isLateNight = hour >= 23 || hour < 5
        val continuousMs = if (continuousEntertainPkg == currentPkg && continuousEntertainStartMs > 0L) {
            now - continuousEntertainStartMs
        } else 0L
        val lowSleep = policy.sleepHours != null && policy.sleepHours < 6.0
        val gentle = policy.gentleOverride || lowSleep || consecutiveDismissals(context) >= 2
        val remainInt = policy.remainMin.coerceAtLeast(0.0).toInt()
        val firstContract = policy.contracts.firstOrNull()?.second
        val shared = SharedLearningTips.enabled(context)
        val allowLearningBranch = SharedLearningTips.learningBranch(shared, isLateNight, policy.remainMin, policy.warnThresholdMin)
        fun learningTip(post: (String?) -> Unit) {
            if (!shared) {
                lastAlertAt = now
                post(null)
                return
            }
            val previousAlert = lastAlertAt
            SharedLearningTips.offer(context.applicationContext, currentPkg, cooldown, {
                lastAlertAt == previousAlert
            }, post)
        }

        when {
            // 场景 1：电脑正在专注，手机切到娱乐 App → 询问是否遇到学习卡点
            policy.pcFocusActive && allowLearningBranch -> {
                val taskName = policy.pcFocusTitle.ifBlank { "当前任务" }
                learningTip { nonce ->
                    HyperIslandHub.showJitaiContract(
                        context = context,
                        currentPkg = currentPkg,
                        remainMin = remainInt,
                        contractText = if (gentle) {
                            "电脑端「$taskName」还在等你，如果卡住了可以直接点下方记下疑问，我们拆小一步再继续。"
                        } else {
                            "电脑端「$taskName」正在专注中。是遇到学习困难了吗？记下卡点后即可轻松回到节奏。"
                        },
                        customTitle = "💻 电脑正在专注 · 需要帮忙吗？",
                        actionKind = "blocker",
                        receiptNonce = nonce,
                    )
                }
            }
            // 场景 2：深夜反复打开娱乐软件 → 建议结束今日活动早点休息
            isLateNight -> {
                lastAlertAt = now
                HyperIslandHub.showJitaiContract(
                    context = context,
                    currentPkg = currentPkg,
                    remainMin = remainInt,
                    contractText = "已经很晚了，今天辛苦了。现在收尾休息，明天精力会好很多。",
                    customTitle = "🌙 深夜护航 · 建议结束今天活动",
                    actionKind = "study",
                )
            }
            // 场景 3：连续刷娱乐软件 >= 25 分钟 → 提供退出与 2 分钟碎片学习入口
            continuousMs >= CONTINUOUS_BINGE_MS && allowLearningBranch -> {
                val mins = (continuousMs / 60_000L).toInt()
                learningTip { nonce ->
                    HyperIslandHub.showJitaiContract(
                        context = context,
                        currentPkg = currentPkg,
                        remainMin = remainInt,
                        contractText = "已连续使用 ${appLabel(context, currentPkg)} ${mins} 分钟。要不要顺手花 2 分钟巩固 1 张知识点卡片切换一下状态？",
                        customTitle = "⏱ 已连续娱乐 ${mins} 分钟 · 2 分钟切回学习",
                        actionKind = "study",
                        receiptNonce = nonce,
                    )
                }
            }
            // 场景 4：额度低于阈值 → 契约提醒 + 费曼解锁（睡眠不足/疲劳时放柔语气）
            policy.remainMin <= policy.warnThresholdMin -> {
                lastAlertAt = now
                val sleepHint = if (lowSleep) "昨晚睡眠偏少（${String.format("%.1f", policy.sleepHours)}h），今天节奏放缓也没关系。" else ""
                val text = listOf(sleepHint, firstContract?.let { "契约：$it" } ?: "做 2 次深呼吸，或用 2 分钟碎片复习切换状态。")
                    .filter { it.isNotBlank() }
                    .joinToString(" ")
                HyperIslandHub.showJitaiContract(
                    context = context,
                    currentPkg = currentPkg,
                    remainMin = remainInt,
                    contractText = text,
                    customTitle = if (remainInt <= 0) "自由时间已归零 · 行为契约触发" else "自由时间仅剩 ${remainInt} 分钟",
                    actionKind = "feynman",
                )
            }
        }
    }
}
