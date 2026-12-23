package com.lianyue.studyguard.watch

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// Display-only. The cache can merge several snapshots, so a single packet or
// sync time never describes all its values. These times are not sent to Relay.
internal object WatchDisplayTime {
    val keys = listOf("hr", "spo2", "stress")

    fun merge(
        old: Map<String, Any?>,
        freshKeys: Set<String>,
        measured: Map<String, Any?>,
        now: Long,
    ): Map<String, Long> = buildMap {
        for (key in WatchDisplayTime.keys) {
            // A new value, even an equal one, invalidates the old time.
            val stamp = (if (key in freshKeys) measured[key] else old[key]) as? Long ?: continue
            if (stamp in 946684800000L until 4102444800000L && stamp <= now) put(key, stamp)
        }
    }

    data class Status(val marked: Set<String>, val legend: String) {
        fun show(key: String, value: String?) = when {
            value == null -> "—"
            key in marked -> "$value*"
            else -> value
        }
    }

    fun status(visible: Set<String>, times: Map<String, Any?>, now: Long): Status {
        val known = merge(emptyMap(), visible, times, now)
        val marked = visible - known.keys
        val hr = known["hr"]?.let { SimpleDateFormat("MM/dd HH:mm", Locale.US).format(Date(it)) }
        val legend = when {
            visible.isEmpty() -> "暂无记录"
            hr != null && marked.isNotEmpty() -> "心率 $hr · * 时间未知"
            marked.isNotEmpty() -> "* 测量时间未知"
            hr != null -> "心率测于 $hr"
            else -> "有测量时间 · 非实时"
        }
        return Status(marked, legend)
    }
}
