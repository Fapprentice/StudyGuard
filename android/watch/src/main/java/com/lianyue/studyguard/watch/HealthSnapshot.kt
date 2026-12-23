package com.lianyue.studyguard.watch

// SensorEvent.timestamp is boot-relative, not UTC. Accept only events bracketed
// by two stable clock samples within this collection, never cached pre-start data.
internal data class SensorClock(val beforeNs: Long, val epochMs: Long, val afterNs: Long) {
    private fun stable() = beforeNs > 0L && afterNs >= beforeNs && afterNs - beforeNs <= 5_000_000L &&
        epochMs in MEASUREMENT_EPOCHS

    fun eventEpochMs(eventNs: Long, received: SensorClock): Long? {
        if (!stable() || !received.stable() || eventNs !in afterNs..received.beforeNs) return null
        val duration = received.beforeNs - beforeNs
        if (duration > 45_000_000_000L || received.beforeNs - eventNs > 5_000_000_000L) return null
        val wallDelta = received.epochMs - epochMs
        if (kotlin.math.abs(wallDelta - duration / 1_000_000L) > 6L) return null
        return (epochMs + (eventNs - afterNs) / 1_000_000L).takeIf { it <= received.epochMs }
    }
}

private val MEASUREMENT_EPOCHS = 946684800000L until 4102444800000L

class HealthSnapshot {
    private val values = mutableMapOf<String, Number>()
    private val times = mutableMapOf<String, Long>()
    @Volatile var sleepHours: Double? = null
    @Volatile var sleepScore: Int? = null
    @Volatile var sleepState: Int? = null
    @Volatile var bpDiastolic: Int? = null
    @Volatile var vitalityScore: Double? = null
    @Volatile var capturedAt: Long = System.currentTimeMillis()
    @Volatile var healthBound: Boolean = false
    @Volatile var measuredHr: Boolean = false
    @Volatile var measuredBp: Boolean = false
    @Volatile var error: String = ""

    // Xiaomi MeasureReport and passive topic callbacks share a single value/time
    // update. Untimed topics invalidate the previous stamp even for equal values.
    @Synchronized
    fun recordReport(type: Int, value: Int, ts: Long, status: Int, receivedAt: Long) {
        val key = when (type) {
            1 -> { measuredHr = true; "hr" }
            2 -> "spo2"
            3 -> "stress"
            5 -> { measuredBp = true; "bp" }
            else -> return
        }
        if ((type == 2 || type == 3) && value <= 0) return
        val measured = ts.takeIf { status == 0 && value > 0 && it in MEASUREMENT_EPOCHS && it <= receivedAt }
        update(key, value, measured)
    }

    @Synchronized
    fun recordTopic(key: String, value: Int) {
        require(key == "hr" || key == "spo2" || key == "stress")
        if (value > 0) update(key, value, null)
    }

    @Synchronized
    internal fun recordSkin(value: Double, eventNs: Long, start: SensorClock, received: SensorClock) {
        update("skinTempC", value, start.eventEpochMs(eventNs, received))
    }

    private fun update(key: String, value: Number, measured: Long?) {
        values[key] = value
        if (measured != null) times[key] = measured else times.remove(key)
    }

    @Synchronized
    fun hasAny(): Boolean = values.values.any { it.toDouble().isFinite() && it.toDouble() > 0.0 } ||
        (sleepHours ?: 0.0) > 0.0 || vitalityScore != null

    // Copy both maps under one lock before JSON encoding. No cached UI data is
    // included in this packet. The SQLite retry queue stores the same JSON bytes.
    @Synchronized
    internal fun metricPacket(): Map<String, Map<String, Any>> {
        val metrics = buildMap<String, Any> {
            for (key in listOf("hr", "spo2", "stress")) this@HealthSnapshot.values[key]?.let { put(key, it) }
            this@HealthSnapshot.values["skinTempC"]?.toDouble()?.takeIf { it.isFinite() && it > 0.0 }?.let { put("skinTempC", it) }
            vitalityScore?.let { put("vitalityScore", it) }
            if ((sleepHours ?: 0.0) > 0.0 || (sleepScore ?: 0) > 0) {
                put("sleep", buildMap<String, Any> {
                    sleepHours?.takeIf { it > 0.0 }?.let { put("hours", it) }
                    sleepScore?.takeIf { it > 0 }?.let { put("score", it) }
                    sleepState?.let { put("state", it) }
                })
            }
            val systolic = this@HealthSnapshot.values["bp"]?.toInt()
            put("bp", buildMap<String, Any> {
                put("available", (systolic ?: 0) > 0)
                systolic?.let { put("systolic", it) }
                bpDiastolic?.let { put("diastolic", it) }
            })
            put("source", "watch")
            put("measuredHr", measuredHr)
            put("measuredBp", measuredBp)
        }
        val measured = times.filter { (key, time) -> key in metrics && time in MEASUREMENT_EPOCHS && time <= capturedAt }
        return buildMap {
            put("metrics", metrics)
            if (measured.isNotEmpty()) put("metricTimes", measured)
        }
    }
}
