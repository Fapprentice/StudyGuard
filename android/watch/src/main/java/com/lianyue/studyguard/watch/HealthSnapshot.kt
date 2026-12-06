package com.lianyue.studyguard.watch

class HealthSnapshot {
    @Volatile var hr: Int? = null
    @Volatile var spo2: Int? = null
    @Volatile var stress: Int? = null
    @Volatile var sleepHours: Double? = null
    @Volatile var sleepScore: Int? = null
    @Volatile var sleepState: Int? = null
    @Volatile var skinTempC: Double? = null
    @Volatile var bpSystolic: Int? = null
    @Volatile var bpDiastolic: Int? = null
    @Volatile var bpAvailable: Boolean = false
    @Volatile var vitalityScore: Double? = null
    @Volatile var capturedAt: Long = System.currentTimeMillis()
    @Volatile var healthBound: Boolean = false
    @Volatile var measuredHr: Boolean = false
    @Volatile var measuredBp: Boolean = false
    @Volatile var error: String = ""

    fun hasAny(): Boolean =
        (hr ?: 0) > 0 || (spo2 ?: 0) > 0 || (stress ?: 0) > 0 ||
            (sleepHours ?: 0.0) > 0.0 || (skinTempC ?: 0.0) > 0.0 ||
            bpAvailable || vitalityScore != null
}
