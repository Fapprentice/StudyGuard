package com.lianyue.studyguard.watch

import kotlin.math.abs
import kotlin.math.sin

// Mirrors app-guard/ui-modules/orb-state.mjs profiles and precedence for the watch Aurora orb.
enum class WatchOrbMode(
    val speed: Float,
    val hueShift: Float,
    val label: String,
    val glowR: Int,
    val glowG: Int,
    val glowB: Int,
) {
    IDLE(0.00115f, 0f, "待命", 130, 164, 255),
    FOCUS(0.00145f, -14f, "专注中", 56, 168, 255),
    REST(0.00055f, -18f, "建议休息", 74, 222, 128),
    SYNCING(0.0025f, 24f, "同步中", 176, 114, 255),
    ALERT(0.0008f, -28f, "状态预警", 248, 113, 113),
}

internal fun resolveWatchOrbMode(
    syncing: Boolean,
    alert: Boolean,
    rest: Boolean,
    focusing: Boolean,
): WatchOrbMode = when {
    syncing -> WatchOrbMode.SYNCING
    alert -> WatchOrbMode.ALERT
    rest -> WatchOrbMode.REST
    focusing -> WatchOrbMode.FOCUS
    else -> WatchOrbMode.IDLE
}

internal fun filamentHue(hueShift: Float, b: Double, time: Double): Float {
    require(hueShift.isFinite() && b.isFinite() && time.isFinite()) {
        "光球动画参数必须是有限数值"
    }
    val raw = (229.0 + hueShift.toDouble() + 54.0 * sin(3.0 * b + time * 0.7)) % 360.0
    return (if (raw < 0.0) raw + 360.0 else raw).toFloat()
}

internal fun hslToArgb(hueDeg: Float, sat: Float, light: Float, alpha: Float): Int {
    require(hueDeg.isFinite() && sat.isFinite() && light.isFinite() && alpha.isFinite()) {
        "色彩参数必须是有限数值"
    }
    val h = ((hueDeg % 360f) + 360f) % 360f
    val s = sat.coerceIn(0f, 1f)
    val l = light.coerceIn(0f, 1f)
    val a = (alpha.coerceIn(0f, 1f) * 255f + 0.5f).toInt()
    val c = (1f - abs(2f * l - 1f)) * s
    val x = c * (1f - abs((h / 60f) % 2f - 1f))
    val m = l - c / 2f
    val (r1, g1, b1) = when {
        h < 60f -> Triple(c, x, 0f)
        h < 120f -> Triple(x, c, 0f)
        h < 180f -> Triple(0f, c, x)
        h < 240f -> Triple(0f, x, c)
        h < 300f -> Triple(x, 0f, c)
        else -> Triple(c, 0f, x)
    }
    val r = ((r1 + m) * 255f + 0.5f).toInt().coerceIn(0, 255)
    val g = ((g1 + m) * 255f + 0.5f).toInt().coerceIn(0, 255)
    val b = ((b1 + m) * 255f + 0.5f).toInt().coerceIn(0, 255)
    return (a shl 24) or (r shl 16) or (g shl 8) or b
}
