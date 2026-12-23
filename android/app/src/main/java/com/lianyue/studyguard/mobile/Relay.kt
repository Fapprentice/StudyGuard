package com.lianyue.studyguard.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

private fun hex(bytes: ByteArray): String {
    val sb = StringBuilder(bytes.size * 2)
    for (b in bytes) sb.append(String.format(Locale.US, "%02x", b.toInt() and 0xff))
    return sb.toString()
}

private fun sha256(body: ByteArray): String {
    val md = MessageDigest.getInstance("SHA-256")
    return hex(md.digest(body))
}

private fun hmac(token: String, message: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(token.toByteArray(Charsets.UTF_8), "HmacSHA256"))
    return hex(mac.doFinal(message.toByteArray(Charsets.UTF_8)))
}

object RelayClient {
    fun send(prefs: Prefs, payload: String) {
        val base = prefs.serverUrl.trim().trimEnd('/')
        val device = prefs.deviceId.trim()
        val token = prefs.token.trim()
        if (base.isEmpty()) throw IllegalStateException("未填写 relay 地址")
        if (device.isEmpty()) throw IllegalStateException("未填写设备名")
        if (token.isEmpty()) throw IllegalStateException("未填写 PC token")

        val body = payload.toByteArray(Charsets.UTF_8)
        val timestamp = (System.currentTimeMillis() / 1000).toString()
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val signature = hmac(token, "$timestamp\n$nonce\n$device\n${sha256(body)}")

        val conn = (URL("$base/v1/ingest").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10000
            readTimeout = 10000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("X-Device-Id", device)
            setRequestProperty("X-Timestamp", timestamp)
            setRequestProperty("X-Nonce", nonce)
            setRequestProperty("X-Signature", signature)
            setRequestProperty("Connection", "close")
        }
        try {
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) {
                val msg = try { JSONObject(text).optString("error", text) } catch (_: Exception) { text }
                throw IllegalStateException("relay $code: ${msg.take(160)}")
            }
        } finally {
            conn.disconnect()
        }
    }

    fun commandStatus(prefs: Prefs, commandId: String): JSONObject {
        val base = prefs.serverUrl.trim().trimEnd('/')
        val device = prefs.deviceId.trim()
        val token = prefs.token.trim()
        if (base.isEmpty() || device.isEmpty() || token.isEmpty()) throw IllegalStateException("未配置 relay")
        val body = ByteArray(0)
        val timestamp = (System.currentTimeMillis() / 1000).toString()
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val signature = hmac(token, "$timestamp\n$nonce\n$device\n${sha256(body)}")
        val encodedId = java.net.URLEncoder.encode(commandId, "UTF-8")
        val conn = (URL("$base/v1/command/$encodedId/status").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10000
            readTimeout = 10000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("X-Device-Id", device)
            setRequestProperty("X-Timestamp", timestamp)
            setRequestProperty("X-Nonce", nonce)
            setRequestProperty("X-Signature", signature)
            setRequestProperty("Connection", "close")
        }
        try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) throw IllegalStateException("relay $code: ${text.take(100)}")
            return JSONObject(text).getJSONObject("command")
        } finally {
            conn.disconnect()
        }
    }

    fun sendCommand(prefs: Prefs, action: String, payloadObj: JSONObject = JSONObject()): String {
        val base = prefs.serverUrl.trim().trimEnd('/')
        val device = prefs.deviceId.trim()
        val token = prefs.token.trim()
        if (base.isEmpty() || device.isEmpty() || token.isEmpty()) throw IllegalStateException("未配置 relay")
        val bodyStr = JSONObject().apply {
            put("action", action)
            put("payload", payloadObj)
        }.toString()
        val body = bodyStr.toByteArray(Charsets.UTF_8)
        val timestamp = (System.currentTimeMillis() / 1000).toString()
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val signature = hmac(token, "$timestamp\n$nonce\n$device\n${sha256(body)}")
        val conn = (URL("$base/v1/command").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10000
            readTimeout = 10000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("X-Device-Id", device)
            setRequestProperty("X-Timestamp", timestamp)
            setRequestProperty("X-Nonce", nonce)
            setRequestProperty("X-Signature", signature)
            setRequestProperty("Connection", "close")
        }
        try {
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) throw IllegalStateException("relay $code: ${text.take(100)}")
            return text
        } finally {
            conn.disconnect()
        }
    }
}

object QuotaClient {
    fun fetch(prefs: Prefs): QuotaSnapshot {
        val base = prefs.serverUrl.trim().trimEnd('/')
        val device = prefs.deviceId.trim()
        val token = prefs.token.trim()
        if (base.isEmpty() || device.isEmpty() || token.isEmpty()) throw IllegalStateException("未配置 relay")
        val timestamp = (System.currentTimeMillis() / 1000).toString()
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val body = ByteArray(0)
        val signature = hmac(token, "$timestamp\n$nonce\n$device\n${sha256(body)}")
        val url = "$base/v1/quota?device=" + java.net.URLEncoder.encode(device, "UTF-8")
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10000
            readTimeout = 10000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("X-Device-Id", device)
            setRequestProperty("X-Timestamp", timestamp)
            setRequestProperty("X-Nonce", nonce)
            setRequestProperty("X-Signature", signature)
            setRequestProperty("Connection", "close")
        }
        try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code == 404) throw IllegalStateException("额度尚未同步")
            if (code !in 200..299) {
                val msg = try { JSONObject(text).optString("error", text) } catch (_: Exception) { text }
                throw IllegalStateException("relay $code: ${msg.take(120)}")
            }
            val root = JSONObject(text)
            val q = root.getJSONObject("quota")
            return QuotaSnapshot(
                monthKey = q.optString("monthKey", ""),
                baseMin = q.optInt("baseMin", 0),
                carryMin = q.optInt("carryMin", 0),
                earnedMin = q.optInt("earnedMin", 0),
                bonusMin = q.optInt("bonusMin", 0),
                penaltyMin = q.optInt("penaltyMin", 0),
                usedMin = q.optInt("usedMin", 0),
                usedMobileMin = q.optInt("usedMobileMin", 0),
                usedMobileSec = q.optInt("usedMobileSec", 0),
                totalMin = q.optDouble("totalMin", 0.0),
                remainMin = q.optDouble("remainMin", 0.0),
                updatedAt = root.optString("updatedAt", q.optString("updatedAt", "")),
                hostName = q.optString("hostName", ""),
                hostLevel = q.optInt("hostLevel", 1),
                attributesJson = q.optJSONArray("attributes")?.toString() ?: "[]",
                nextQuestTitle = q.optString("nextQuestTitle", ""),
                nudgeUntilMs = q.optLong("nudgeUntilMs"),
                activeSessionJson = q.optJSONObject("activeSession")?.toString() ?: "",
                eventsJson = q.optJSONArray("events")?.toString() ?: "[]",
                dailyJson = q.optJSONArray("daily")?.toString() ?: "[]",
                flowLabel = q.optJSONObject("flowChannel")?.optString("label", "") ?: "",
                flowRecMin = q.optJSONObject("flowChannel")?.optInt("recommendedMin", 25) ?: 25,
                ultradianAlert = q.optJSONObject("chronobiology")?.optBoolean("ultradianAlert", false) ?: false,
                goldenSlotLabel = q.optJSONObject("chronobiology")?.optString("goldenSlotLabel", "") ?: "",
                readinessScore = q.optJSONObject("readiness")?.optInt("score", -1) ?: -1,
                readinessLabel = q.optJSONObject("readiness")?.optString("label", "") ?: "",
                coins = q.optInt("coins", 0),
                archetypeName = q.optJSONObject("archetype")?.optString("name", "") ?: "",
                dopamineScore = q.optJSONObject("dopamineBaseline")?.optInt("score", -1) ?: -1,
                relapseHazard = q.optJSONObject("relapseRadar")?.optInt("hazardScore", -1) ?: -1,
                relapseLevel = q.optJSONObject("relapseRadar")?.optString("level", "") ?: "",
                pcLanUrl = q.optString("pcLanUrl", ""),
                pcToken = q.optString("pcToken", ""),
            )
        } finally {
            conn.disconnect()
        }
    }
}

data class QuotaSnapshot(
    val monthKey: String,
    val baseMin: Int,
    val carryMin: Int,
    val earnedMin: Int,
    val bonusMin: Int,
    val penaltyMin: Int,
    val usedMin: Int,
    val usedMobileMin: Int,
    val usedMobileSec: Int,
    val totalMin: Double,
    val remainMin: Double,
    val updatedAt: String,
    val hostName: String = "",
    val hostLevel: Int = 1,
    val attributesJson: String = "[]",
    val nextQuestTitle: String = "",
    val nudgeUntilMs: Long = 0,
    val activeSessionJson: String = "",
    val eventsJson: String = "[]",
    val dailyJson: String = "[]",
    val flowLabel: String = "",
    val flowRecMin: Int = 25,
    val ultradianAlert: Boolean = false,
    val goldenSlotLabel: String = "",
    val readinessScore: Int = -1,
    val readinessLabel: String = "",
    val coins: Int = 0,
    val archetypeName: String = "",
    val dopamineScore: Int = -1,
    val relapseHazard: Int = -1,
    val relapseLevel: String = "",
    val pcLanUrl: String = "",
    val pcToken: String = "",
)

object SyncCoordinator {
    private const val TAG = "StudyGuardSync"
    data class Result(val ok: Boolean, val msg: String, val rows: Int, val collectedSec: Long)

    private fun dayString(offset: Int = 0): String {
        val cal = Calendar.getInstance()
        cal.add(Calendar.DAY_OF_YEAR, offset)
        return String.format(
            Locale.US, "%04d-%02d-%02d",
            cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH)
        )
    }

    private fun recentDays(): List<String> = listOf(dayString(-1), dayString(0))

    @Synchronized
    fun run(context: Context): Result {
        val prefs = Prefs(context)
        if (!prefs.enabled) return Result(false, "未启用", 0, 0)

        val db = UsageDb(context)
        val collector = UsageCollector(context, prefs, db)
        if (!collector.hasUsageAccess()) return Result(false, "缺少使用情况访问权限", 0, 0)

        val collectResult = try {
            collector.collect()
        } catch (e: Exception) {
            val err = "用量采集失败：${e.message ?: e.javaClass.simpleName}"
            Log.w(TAG, err, e)
            prefs.lastSyncError = err
            prefs.lastStatus = err
            return Result(false, err, 0, 0)
        }
        val collected = collectResult.totalSec

        if (prefs.serverUrl.isBlank() || prefs.token.isBlank()) {
            if (prefs.pcLanUrl.isNotBlank() && prefs.pcToken.isNotBlank()) {
                val flush = LanDirectClient.flushLanUsageOutbox(context)
                if (flush.pendingBatches > 0) {
                    Scheduler.schedulePendingFlush(context)
                }
                if (flush.ok) {
                    if (flush.flushedBatches > 0) {
                        prefs.lastSyncAt = System.currentTimeMillis()
                        prefs.lastSyncError = ""
                        prefs.lastStatus = "局域网已确认 ${flush.flushedRows} 个应用"
                        return Result(true, prefs.lastStatus, flush.flushedRows, collected)
                    }
                    prefs.lastStatus = "局域网已就绪（无新增用量）"
                    return Result(true, prefs.lastStatus, 0, collected)
                }
                val errMsg = flush.error.ifBlank { "局域网暂不可达" }
                prefs.lastStatus = "待补传 ${flush.pendingBatches} 批：${errMsg.take(60)}"
                return Result(false, prefs.lastStatus, flush.pendingBatches, collected)
            }
            val pending = db.pendingLanUsageCount()
            prefs.lastStatus = if (pending > 0) "已离线采集（待补传 $pending 批）" else "已采集，未配置同步"
            return Result(true, prefs.lastStatus, 0, collected)
        }

        val rows = db.getRows(recentDays())
        if (rows.isEmpty()) {
            prefs.lastStatus = "无数据"
            return Result(true, "无数据", 0, collected)
        }

        val arr = JSONArray()
        for (r in rows) {
            arr.put(JSONObject().apply {
                put("date", r.day)
                put("package", r.pkg)
                put("label", r.label)
                put("foregroundSec", r.seconds)
                put("launches", r.launches)
                put("lastEventAt", java.time.Instant.ofEpochMilli(prefs.lastCursor).toString())
            })
        }
        val batchId = UUID.randomUUID().toString()
        val payload = JSONObject().apply {
            put("batchId", batchId)
            put("epoch", prefs.epoch)
            put("agentVersion", "0.1.0")
            put("tz", TimeZone.getDefault().id)
            put("rows", arr)
        }.toString()

        db.enqueueBatch(batchId, payload)
        val batch = db.pendingBatch()
        return try {
            if (batch != null) {
                RelayClient.send(prefs, batch.payload)
                db.markSent(batch.id)
            }
            prefs.lastSyncAt = System.currentTimeMillis()
            prefs.lastSyncError = ""
            prefs.lastStatus = "已同步"
            try {
                val q = QuotaClient.fetch(prefs)
                if (q.pcLanUrl.isNotBlank()) prefs.pcLanUrl = q.pcLanUrl
                if (q.pcToken.isNotBlank()) prefs.pcToken = q.pcToken
                prefs.lastConfirmedRemainMin = q.remainMin
                prefs.lastConfirmedAt = System.currentTimeMillis()
                maybeNotifyHost(context, q)
            } catch (e: Exception) {
                Log.w(TAG, "Relay quota fetch failed after ingest", e)
            }
            Result(true, "已同步 ${rows.size} 个应用", rows.size, collected)
        } catch (e: Exception) {
            val msg = e.message ?: "同步失败"
            if (batch != null) db.markFailed(batch.id, msg)
            prefs.lastSyncError = msg.take(160)
            prefs.lastStatus = "失败：${msg.take(120)}"
            Scheduler.schedulePendingFlush(context)
            Result(false, msg, rows.size, collected)
        }
    }

    fun todayRows(context: Context): List<UsageRow> {
        val db = UsageDb(context)
        return db.getRows(listOf(dayString(0))).sortedByDescending { it.seconds }
    }

    // 手机端主动预警通知（45 分钟冷却防打扰：心魔高危 / 超日 90 分钟过劳 / 娱乐余量告急）
    private fun maybeNotifyHost(context: Context, q: QuotaSnapshot) {
        if (q.nudgeUntilMs - System.currentTimeMillis() !in 1L..300_000L || LocalSessionStore.current(context) != null) return
        val alert: Pair<String, String> = when {
            q.relapseLevel == "critical" ->
                "⚠ 心魔风险 ${q.relapseHazard}%" to "检测到注意力波动或深夜疲劳，先放下手机深呼吸 60 秒"
            q.ultradianAlert ->
                "⚡ 超日 90 分钟负荷提醒" to "连续推进已近 90 分钟，建议离屏休整 10 分钟固化记忆"
            q.remainMin <= 15.0 && q.totalMin > 0.0 ->
                "⏳ 共享娱乐余量仅剩 ${Math.round(q.remainMin)} 分" to "完成一轮主线推进即可补充共享预算"
            else -> return
        }
        val sp = context.getSharedPreferences("sg3_proactive_alerts", Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (now - sp.getLong("last_alert_at", 0L) < 45 * 60_000L) return
        sp.edit().putLong("last_alert_at", now).apply()

        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val channelId = "sg3_proactive_alert"
            if (Build.VERSION.SDK_INT >= 26) {
                val ch = NotificationChannel(channelId, "StudyGuard 主动系统提醒", NotificationManager.IMPORTANCE_DEFAULT)
                nm.createNotificationChannel(ch)
            }
            val builder = if (Build.VERSION.SDK_INT >= 26) {
                Notification.Builder(context, channelId)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(context)
            }
            val notif = builder
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(alert.first)
                .setContentText(alert.second)
                .setAutoCancel(true)
                .build()
            nm.notify(39101, notif)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to post proactive alert notification", e)
        }
    }
}
