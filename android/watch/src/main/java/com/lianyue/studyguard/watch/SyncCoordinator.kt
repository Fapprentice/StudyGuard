package com.lianyue.studyguard.watch

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

object SyncCoordinator {
    data class Result(val ok: Boolean, val msg: String)

    private val syncing = AtomicBoolean(false)

    fun sync(
        context: Context,
        measureHr: Boolean = false,
        measureBp: Boolean = false,
        done: (Result) -> Unit,
    ) {
        if (!syncing.compareAndSet(false, true)) {
            done(Result(false, "同步进行中"))
            return
        }
        fun finish(r: Result) {
            syncing.set(false)
            done(r)
        }

        val app = context.applicationContext
        val prefs = Prefs(app)
        if (!prefs.enabled) {
            finish(Result(false, "未启用"))
            return
        }
        if (!prefs.configured()) {
            finish(Result(false, "先在设置里填写 relay / 设备 / token"))
            return
        }

        HealthClient(app, measureHr, measureBp) { snapshot ->
            Thread {
                val quotaResult = try {
                    RelayClient.fetchQuota(prefs)
                } catch (e: Exception) {
                    RelayClient.QuotaResult(null, e.message ?: "额度读取失败")
                }
                quotaResult.quota?.let {
                    prefs.lastQuotaJson = quotaToJson(it).toString()
                    maybeHapticNudge(app, it)
                }

                val metrics = metricsJson(snapshot)
                val batchId = UUID.randomUUID().toString()
                val payload = JSONObject().apply {
                    put("batchId", batchId)
                    put("capturedAt", isoTime(snapshot.capturedAt))
                    put("metrics", metrics)
                    put("model", Build.MODEL)
                    put("sdk", Build.VERSION.SDK_INT)
                    quotaResult.quota?.let {
                        put("quota", JSONObject().apply {
                            put("remainMin", it.remainMin)
                            put("totalMin", it.totalMin)
                            put("usedMin", it.usedMin)
                            put("usedMobileMin", it.usedMobileMin)
                        })
                    }
                }
                val db = HealthDb(app)
                val display = mergeMetrics(prefs.lastHealthJson, metrics)
                val currentSleep = display.optJSONObject("sleep")
                val currentHours = currentSleep?.optDouble("hours", 0.0) ?: 0.0
                if (currentSleep == null || currentHours < 0.1 || currentHours > 24.0) {
                    try {
                        val old = db.latestPayloadWithSleep()?.let { JSONObject(it) }
                        old?.optJSONObject("metrics")?.optJSONObject("sleep")?.let {
                            display.put("sleep", it)
                        }
                    } catch (_: Exception) {
                    }
                }
                prefs.lastHealthJson = JSONObject().apply {
                    put("capturedAt", isoTime(snapshot.capturedAt))
                    put("metrics", display)
                }.toString()

                if (snapshot.hasAny() || snapshot.measuredHr || snapshot.measuredBp) {
                    db.insert(batchId, snapshot.capturedAt, payload.toString())
                }

                var error: String? = null
                var sent = 0
                try {
                    for (row in db.pending()) {
                        val e = RelayClient.postHealth(prefs, row.payload)
                        if (e == null) {
                            db.markSent(row.batchId)
                            sent++
                        } else {
                            error = e
                            break
                        }
                    }
                } catch (e: Exception) {
                    error = e.message ?: "上传失败"
                }
                db.prune()

                val msg = when {
                    error != null -> error
                    snapshot.error.isNotBlank() && !snapshot.hasAny() -> snapshot.error
                    !snapshot.hasAny() -> "没有健康数据"
                    quotaResult.error.isNotBlank() -> "健康已同步 · 额度${quotaResult.error}"
                    else -> "已同步 $sent 条"
                }
                prefs.lastSyncAt = System.currentTimeMillis()
                prefs.lastStatus = msg
                Handler(Looper.getMainLooper()).post {
                    finish(Result(error == null, msg))
                }
            }.start()
        }.start()
    }

    fun fetchQuotaOnly(context: Context, done: (Result) -> Unit) {
        val prefs = Prefs(context.applicationContext)
        Thread {
            val r = RelayClient.fetchQuota(prefs)
            r.quota?.let { prefs.lastQuotaJson = quotaToJson(it).toString() }
            val msg = if (r.quota != null) "额度已更新" else r.error.ifBlank { "额度不可用" }
            prefs.lastStatus = msg
            Handler(Looper.getMainLooper()).post { done(Result(r.quota != null, msg)) }
        }.start()
    }

    private fun mergeMetrics(previousJson: String, fresh: JSONObject): JSONObject {
        val old = try {
            if (previousJson.isBlank()) null else JSONObject(previousJson).optJSONObject("metrics")
        } catch (_: Exception) {
            null
        } ?: return fresh
        val merged = JSONObject(old.toString())
        for (key in fresh.keys()) merged.put(key, fresh.get(key))
        return merged
    }

    private fun metricsJson(s: HealthSnapshot): JSONObject = JSONObject().apply {
        s.hr?.let { put("hr", it) }
        s.spo2?.let { put("spo2", it) }
        s.stress?.let { put("stress", it) }
        s.skinTempC?.takeIf { it > 0.0 }?.let { put("skinTempC", it) }
        s.vitalityScore?.let { put("vitalityScore", it) }
        if ((s.sleepHours ?: 0.0) > 0.0 || (s.sleepScore ?: 0) > 0) {
            put("sleep", JSONObject().apply {
                s.sleepHours?.takeIf { it > 0.0 }?.let { put("hours", it) }
                s.sleepScore?.takeIf { it > 0 }?.let { put("score", it) }
                s.sleepState?.let { put("state", it) }
            })
        }
        put("bp", JSONObject().apply {
            put("available", s.bpAvailable)
            s.bpSystolic?.let { put("systolic", it) }
            s.bpDiastolic?.let { put("diastolic", it) }
        })
        put("source", "watch")
        put("measuredHr", s.measuredHr)
        put("measuredBp", s.measuredBp)
    }

    fun quotaToJson(q: RelayClient.Quota): JSONObject = JSONObject().apply {
        put("monthKey", q.monthKey)
        put("remainMin", q.remainMin)
        put("totalMin", q.totalMin)
        put("usedMin", q.usedMin)
        put("usedMobileMin", q.usedMobileMin)
        put("updatedAt", q.updatedAt)
        put("nextQuestTitle", q.nextQuestTitle)
        if (q.activeSessionJson.isNotBlank()) {
            try { put("activeSession", JSONObject(q.activeSessionJson)) } catch (_: Exception) {}
        }
        put("events", try { org.json.JSONArray(q.eventsJson) } catch (_: Exception) { org.json.JSONArray() })
        put("daily", try { org.json.JSONArray(q.dailyJson) } catch (_: Exception) { org.json.JSONArray() })
        put("flowLabel", q.flowLabel)
        put("flowRecMin", q.flowRecMin)
        put("ultradianAlert", q.ultradianAlert)
        put("goldenSlotLabel", q.goldenSlotLabel)
        put("readinessScore", q.readinessScore)
        put("readinessLabel", q.readinessLabel)
        put("coins", q.coins)
        put("dopamineScore", q.dopamineScore)
        put("relapseHazard", q.relapseHazard)
        put("relapseLevel", q.relapseLevel)
    }

    // 手表端无声触觉点醒（心魔高危或超日 90 分钟过劳时轻柔双短震，45 分钟防打扰冷却）
    private fun maybeHapticNudge(context: Context, q: RelayClient.Quota) {
        if (q.relapseLevel != "critical" && !q.ultradianAlert) return
        val sp = context.getSharedPreferences("sg3_watch_haptic", Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (now - sp.getLong("last_haptic_at", 0L) < 45 * 60_000L) return
        sp.edit().putLong("last_haptic_at", now).apply()
        try {
            @Suppress("DEPRECATION")
            val vib = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
            if (!vib.hasVibrator()) return
            val pattern = longArrayOf(0L, 75L, 130L, 75L)
            if (Build.VERSION.SDK_INT >= 26) {
                vib.vibrate(VibrationEffect.createWaveform(pattern, -1))
            } else {
                @Suppress("DEPRECATION")
                vib.vibrate(pattern, -1)
            }
        } catch (_: Exception) {
        }
    }

    fun isoTime(ms: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(Date(ms))
}
