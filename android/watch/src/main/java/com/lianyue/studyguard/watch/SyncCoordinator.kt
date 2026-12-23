package com.lianyue.studyguard.watch

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.CancellationException
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import org.json.JSONException

object SyncCoordinator {
    data class Result(val ok: Boolean, val msg: String)

    private val gate = WatchSyncGate()

    fun sync(
        context: Context,
        measureHr: Boolean = false,
        measureBp: Boolean = false,
        done: (Result) -> Unit,
    ) {
        val main = Handler(Looper.getMainLooper())
        var watchdog: Runnable? = null
        gate.run(
            begin = { ready, expire ->
                val app = context.applicationContext
                val prefs = Prefs(app)
                when {
                    !prefs.enabled -> Result(false, "未启用")
                    !prefs.configured() -> Result(false, "请先配置同步服务")
                    else -> {
                        // The longest existing measurement is 40 seconds. This watchdog
                        // recovers only a missing collection callback, never a live upload.
                        val timer = Runnable { expire() }
                        watchdog = timer
                        if (!main.postDelayed(timer, 55_000L)) Result(false, "无法启动采集")
                        else {
                            HealthClient(app, measureHr, measureBp) { snapshot ->
                                ready { processSnapshot(app, prefs, snapshot) }
                            }.start()
                            null
                        }
                    }
                }
            },
            launch = { work ->
                Thread({
                    // This is the outermost Android worker. The gate has already released
                    // and delivered failure before these cooperative exits reach here.
                    try {
                        work()
                    } catch (_: CancellationException) {
                        Log.w("SGWatchHealth", "WATCH_SYNC_CANCELLED")
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                    } catch (_: InterruptedIOException) {
                        Thread.currentThread().interrupt()
                    }
                }, "StudyGuardWatchSync").start()
            },
            deliver = { result ->
                watchdog?.let { main.removeCallbacks(it) }
                if (!main.post { done(result) }) Log.w("SGWatchHealth", "WATCH_SYNC_CALLBACK_UNAVAILABLE")
            },
        )
    }

    private fun processSnapshot(app: Context, prefs: Prefs, snapshot: HealthSnapshot): Result {
        val quotaResult = try {
            RelayClient.fetchQuota(prefs)
        } catch (error: IOException) {
            checkSyncCancellation(error)
            RelayClient.QuotaResult(null, "额度读取失败")
        }
        quotaResult.quota?.let {
            prefs.lastQuotaJson = quotaToJson(it).toString()
            maybeHapticNudge(app, it)
        }

        val packet = snapshot.metricPacket()
        val metrics = JSONObject(packet.getValue("metrics"))
        val batchId = UUID.randomUUID().toString()
        val payload = JSONObject().apply {
            put("batchId", batchId)
            put("capturedAt", isoTime(snapshot.capturedAt))
            put("metrics", metrics)
            packet["metricTimes"]?.let { put("metricTimes", JSONObject(it)) }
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
        // Freeze before opening an optional cache or reading any historical row.
        val upload = payload.toString()
        val result = HealthDb(app).use { db ->
            val reported = mutableSetOf<WatchDisplayCache.Issue>()
            fun warn(issue: WatchDisplayCache.Issue) {
                if (reported.add(issue)) Log.w("SGWatchHealth", "WATCH_DISPLAY_${issue.name}")
            }
            var stored: HealthDb.Stored? = null
            WatchDisplayCache.commit(upload, ::warn, updateDisplay = { raw ->
                prefs.lastHealthJson = WatchDisplayCache.render(
                    raw, snapshot.capturedAt,
                    readCache = { prefs.lastHealthJson },
                    readHistory = { db.latestDisplayHours(::warn) },
                    report = ::warn,
                )
            }, enqueue = { raw ->
                if (snapshot.hasAny() || snapshot.measuredHr || snapshot.measuredBp) {
                    stored = db.insert(HealthDb.Row(batchId, snapshot.capturedAt, raw))
                }
            })

            val flushed = flushWatchQueue(
                stored, pending = { db.pending() },
                post = { row ->
                    // A malformed legacy row is kept for recovery, not uploaded under a different identity.
                    val matching = try {
                        JSONObject(row.payload).opt("batchId") == row.batchId
                    } catch (_: JSONException) {
                        false
                    }
                    matching && RelayClient.postHealth(prefs, row.payload) == null
                },
                mark = { row ->
                    db.markSent(row).also { marked ->
                        if (marked) prefs.lastUploadAt = System.currentTimeMillis()
                    }
                },
            )
            if (flushed.ok) db.prune()
            when {
                !flushed.ok -> flushed
                !snapshot.hasAny() && snapshot.error.isNotBlank() -> Result(false, "采集失败，已处理此前待同步记录")
                !snapshot.hasAny() -> Result(true, "没有新数据")
                quotaResult.error.isNotBlank() -> Result(true, "已同步，额度读取失败")
                else -> flushed
            }
        }
        prefs.lastStatus = result.msg
        return result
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

    fun quotaToJson(q: RelayClient.Quota): JSONObject = JSONObject().apply {
        put("monthKey", q.monthKey)
        put("remainMin", q.remainMin)
        put("totalMin", q.totalMin)
        put("usedMin", q.usedMin)
        put("usedMobileMin", q.usedMobileMin)
        put("updatedAt", q.updatedAt)
        put("nextQuestTitle", q.nextQuestTitle)
        if (q.activeSessionJson.isNotBlank()) {
            try { put("activeSession", JSONObject(q.activeSessionJson)) } catch (_: JSONException) { Log.w("SGWatchHealth", "WATCH_QUOTA_INVALID") }
        }
        put("events", try { org.json.JSONArray(q.eventsJson) } catch (_: JSONException) { org.json.JSONArray() })
        put("daily", try { org.json.JSONArray(q.dailyJson) } catch (_: JSONException) { org.json.JSONArray() })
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
        if (q.nudgeUntilMs - System.currentTimeMillis() !in 1L..300_000L) return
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
        } catch (e: Exception) {
            checkSyncCancellation(e)
            Log.w("SGWatchHealth", "WATCH_HAPTIC_UNAVAILABLE")
        }
    }

    fun isoTime(ms: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US).format(Date(ms))
}

// The JobService and manual UI share one in-process owner. The two distinct tokens
// prevent late collection callbacks or timers from releasing a newer run.
internal class WatchSyncGate {
    private val owner = AtomicReference<Any?>(null)

    fun run(
        begin: (ready: (() -> SyncCoordinator.Result) -> Unit, expire: () -> Unit) -> SyncCoordinator.Result?,
        launch: (() -> Unit) -> Unit,
        deliver: (SyncCoordinator.Result) -> Unit,
    ) {
        val collecting = Any()
        if (!owner.compareAndSet(null, collecting)) {
            deliver(SyncCoordinator.Result(false, "同步进行中"))
            return
        }
        val failed = SyncCoordinator.Result(false, "同步未完成，请重试")
        fun finish(token: Any, result: SyncCoordinator.Result) {
            if (owner.compareAndSet(token, null)) deliver(result)
        }
        fun ready(work: () -> SyncCoordinator.Result) {
            val uploading = Any()
            if (!owner.compareAndSet(collecting, uploading)) return
            var started = false
            try {
                launch {
                    var result = failed
                    try {
                        checkSyncCancellation()
                        result = work()
                    } catch (error: Exception) {
                        checkSyncFailure(error)
                    } finally {
                        finish(uploading, result)
                    }
                }
                started = true
            } catch (error: Exception) {
                checkSyncFailure(error)
            } finally {
                if (!started) finish(uploading, failed)
            }
        }
        var early: SyncCoordinator.Result? = failed
        try {
            early = begin(::ready) { finish(collecting, SyncCoordinator.Result(false, "采集超时，请重试")) }
        } catch (error: Exception) {
            checkSyncFailure(error)
        } finally {
            early?.let { finish(collecting, it) }
        }
    }
}

internal fun checkSyncCancellation(error: Exception? = null) {
    if (error is CancellationException) throw error
    if (error is InterruptedException || (error is InterruptedIOException && error !is SocketTimeoutException)) {
        Thread.currentThread().interrupt()
        throw error
    }
    if (Thread.currentThread().isInterrupted) throw InterruptedException("watch sync interrupted")
}

private fun checkSyncFailure(error: Exception) {
    checkSyncCancellation(error)
    if (error !is android.database.SQLException && error !is IOException && error !is JSONException &&
        error !is SecurityException && error !is IllegalStateException && error !is ClassCastException) throw error
}

internal fun flushWatchQueue(
    stored: HealthDb.Stored?,
    pending: () -> List<HealthDb.Row>,
    post: (HealthDb.Row) -> Boolean,
    mark: (HealthDb.Row) -> Boolean,
): SyncCoordinator.Result {
    if (stored == HealthDb.Stored.CONFLICT) return SyncCoordinator.Result(false, "批次冲突，原记录已保留")
    if (stored == HealthDb.Stored.FAILED) return SyncCoordinator.Result(false, "本次数据未能入队，未上传")
    var sent = 0
    for (row in pending()) {
        checkSyncCancellation()
        val accepted = post(row)
        checkSyncCancellation()
        if (!accepted) return SyncCoordinator.Result(false, "上传未确认，保留待同步记录")
        if (!mark(row)) return SyncCoordinator.Result(false, "发送状态未确认，请检查本地记录")
        sent++
    }
    return SyncCoordinator.Result(true, "已同步 $sent 条")
}
