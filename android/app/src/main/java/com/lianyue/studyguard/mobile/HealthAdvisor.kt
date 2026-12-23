package com.lianyue.studyguard.mobile

import android.content.Context
import java.time.LocalDate

// StudyGuard 5.4 · 生理状态驱动的学习节奏建议（严格辅助性质：不扣减额度、不判定偷懒、不作医学诊断）
data class PaceAdvice(
    val recommendedFocusMin: Int,
    val intensityLabel: String,
    val message: String,
    val fatigueLabel: String,
)

object HealthAdvisor {
    fun todayKey(): String = LocalDate.now().toString()

    fun currentFatigue(context: Context): Int {
        val prefs = Prefs(context)
        if (prefs.subjectiveFatigueDate != todayKey()) return 0
        return prefs.subjectiveFatigue
    }

    fun setFatigue(context: Context, level: Int) {
        val prefs = Prefs(context)
        prefs.subjectiveFatigue = level.coerceIn(1, 5)
        prefs.subjectiveFatigueDate = todayKey()
    }

    fun fatigueText(level: Int): String = when (level) {
        1 -> "精力充沛 (1/5)"
        2 -> "状态良好 (2/5)"
        3 -> "状态一般 (3/5)"
        4 -> "有些疲惫 (4/5)"
        5 -> "非常疲惫 (5/5)"
        else -> "未校正"
    }

    fun computeAdvice(
        context: Context,
        sleepHours: Double?,
        heartRate: Double?,
        steps: Long?,
    ): PaceAdvice {
        val fatigue = currentFatigue(context)
        val lowSleep = sleepHours != null && sleepHours > 0.0 && sleepHours < 6.0
        val highFatigue = fatigue >= 4
        val highHr = heartRate != null && heartRate > 95.0
        val lowActivity = steps != null && steps < 1500L

        val (min, label, msg) = when {
            lowSleep && highFatigue -> Triple(
                15,
                "轻量恢复模式",
                "昨晚睡眠仅 ${String.format("%.1f", sleepHours)} 小时且主观偏累，建议今天先做 15 分钟轻量复习与收尾，不硬扛。",
            )
            lowSleep -> Triple(
                20,
                "温和推进模式",
                "昨晚睡眠约 ${String.format("%.1f", sleepHours)} 小时偏少，建议上午先完成两轮 20 分钟轻量任务。",
            )
            highFatigue -> Triple(
                20,
                "低摩擦模式",
                "你反馈当前${fatigueText(fatigue)}，建议切到 20 分钟短专注或 30 秒碎片复习，降低启动阻力。",
            )
            fatigue == 1 && (sleepHours == null || sleepHours >= 7.0) -> Triple(
                45,
                "深度心流模式",
                "恢复状态与主观精力俱佳，适合开启 45 分钟深度专注攻克核心难点。",
            )
            else -> {
                val extra = when {
                    highHr -> "静息心率偏高，专注间隙记得深呼吸放松。"
                    lowActivity -> "今日步数较少，每轮专注后建议起身活动 3 分钟。"
                    else -> "状态平稳，按 25 分钟标准节律推进即可。"
                }
                Triple(25, "标准节律模式", extra)
            }
        }
        return PaceAdvice(
            recommendedFocusMin = min,
            intensityLabel = label,
            message = "$msg（仅作辅助建议，不扣额度、不作医学诊断）",
            fatigueLabel = fatigueText(fatigue),
        )
    }
}
