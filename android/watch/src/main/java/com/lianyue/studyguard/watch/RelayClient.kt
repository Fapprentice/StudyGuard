package com.lianyue.studyguard.watch

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object RelayClient {
    data class Quota(
        val monthKey: String,
        val remainMin: Double,
        val totalMin: Double,
        val usedMin: Int,
        val usedMobileMin: Int,
        val updatedAt: String,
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
        val dopamineScore: Int = -1,
        val relapseHazard: Int = -1,
        val relapseLevel: String = "",
    )

    data class QuotaResult(val quota: Quota?, val error: String = "")

    fun postHealth(prefs: Prefs, payload: String): String? {
        if (prefs.lanConfigured()) {
            return postHealthLan(prefs, payload)
        }
        val base = prefs.relayUrl.trim().trimEnd('/')
        val device = prefs.deviceId.trim()
        val token = prefs.token.trim()
        if (base.isBlank() || device.isBlank() || token.isBlank()) return "未配置 relay"
        val body = payload.toByteArray(Charsets.UTF_8)
        val headers = signHeaders(token, device, body)
        val conn = (URL("$base/v1/health").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10000
            readTimeout = 10000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            for ((k, v) in headers) setRequestProperty(k, v)
            setRequestProperty("Connection", "close")
        }
        return try {
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) {
                val msg = try { JSONObject(text).optString("error", text) } catch (_: Exception) { text }
                "relay $code: ${msg.take(120)}"
            } else {
                null
            }
        } catch (e: Exception) {
            checkSyncCancellation(e)
            "上传请求失败"
        } finally {
            conn.disconnect()
        }
    }

    private fun postHealthLan(prefs: Prefs, payload: String): String? {
        val base = prefs.lanUrl.trim().trimEnd('/')
        val device = prefs.deviceId.trim()
        val token = prefs.lanToken.trim()
        if (base.isBlank() || device.isBlank() || token.isBlank()) return "未配置局域网同步"
        val bodyObj = try {
            JSONObject(payload).apply {
                if (!has("device") || optString("device", "").isBlank()) put("device", device)
            }
        } catch (_: Exception) {
            return "健康数据格式无效"
        }
        val body = bodyObj.toString().toByteArray(Charsets.UTF_8)
        val conn = (URL("$base/api/mobile/watch-sync").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 6000
            readTimeout = 8000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Connection", "close")
        }
        return try {
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) {
                val msg = try { JSONObject(text).optString("error", text) } catch (_: Exception) { text }
                "LAN $code: ${msg.take(120)}"
            } else {
                null
            }
        } catch (e: Exception) {
            checkSyncCancellation(e)
            "局域网上传失败"
        } finally {
            conn.disconnect()
        }
    }

    fun fetchQuota(prefs: Prefs): QuotaResult {
        if (prefs.lanConfigured()) {
            return fetchQuotaLan(prefs)
        }
        val base = prefs.relayUrl.trim().trimEnd('/')
        val device = prefs.deviceId.trim()
        val token = prefs.token.trim()
        if (base.isBlank() || device.isBlank() || token.isBlank()) {
            return QuotaResult(null, "未配置 relay")
        }
        val url = "$base/v1/quota?device=" + URLEncoder.encode(device, "UTF-8")
        val headers = signHeaders(token, device, ByteArray(0))
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10000
            readTimeout = 10000
            for ((k, v) in headers) setRequestProperty(k, v)
            setRequestProperty("Connection", "close")
        }
        return try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code == 404) {
                QuotaResult(null, "等待电脑同步额度")
            } else if (code !in 200..299) {
                val msg = try { JSONObject(text).optString("error", text) } catch (_: Exception) { text }
                QuotaResult(null, "relay $code: ${msg.take(120)}")
            } else {
                val root = JSONObject(text)
                val q = root.getJSONObject("quota")
                QuotaResult(
                    Quota(
                        monthKey = q.optString("monthKey", ""),
                        remainMin = q.optDouble("remainMin", 0.0),
                        totalMin = q.optDouble("totalMin", 0.0),
                        usedMin = q.optInt("usedMin", 0),
                        usedMobileMin = q.optInt("usedMobileMin", 0),
                        updatedAt = root.optString("updatedAt", q.optString("updatedAt", "")),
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
                        dopamineScore = q.optJSONObject("dopamineBaseline")?.optInt("score", -1) ?: -1,
                        relapseHazard = q.optJSONObject("relapseRadar")?.optInt("hazardScore", -1) ?: -1,
                        relapseLevel = q.optJSONObject("relapseRadar")?.optString("level", "") ?: "",
                    )
                )
            }
        } catch (e: Exception) {
            checkSyncCancellation(e)
            QuotaResult(null, "额度请求失败")
        } finally {
            conn.disconnect()
        }
    }

    private fun fetchQuotaLan(prefs: Prefs): QuotaResult {
        val base = prefs.lanUrl.trim().trimEnd('/')
        val token = prefs.lanToken.trim()
        if (base.isBlank() || token.isBlank()) return QuotaResult(null, "未配置局域网同步")
        val conn = (URL("$base/api/mobile/jitai-policy").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 5000
            readTimeout = 6000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Connection", "close")
        }
        return try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) {
                val msg = try { JSONObject(text).optString("error", text) } catch (_: Exception) { text }
                QuotaResult(null, "LAN $code: ${msg.take(120)}")
            } else {
                val root = JSONObject(text)
                val activeTitle = root.optString("pcFocusTitle", "")
                val activeSessionJson = if (root.optBoolean("pcFocusActive", false) && activeTitle.isNotBlank()) {
                    JSONObject().put("title", activeTitle).toString()
                } else ""
                QuotaResult(
                    Quota(
                        monthKey = "",
                        remainMin = root.optDouble("remainMin", 0.0),
                        totalMin = root.optDouble("remainMin", 0.0),
                        usedMin = 0,
                        usedMobileMin = 0,
                        updatedAt = SyncCoordinator.isoTime(System.currentTimeMillis()),
                        activeSessionJson = activeSessionJson,
                    )
                )
            }
        } catch (e: Exception) {
            checkSyncCancellation(e)
            QuotaResult(null, "局域网额度读取失败")
        } finally {
            conn.disconnect()
        }
    }

    private fun signHeaders(token: String, device: String, body: ByteArray): Map<String, String> {
        val timestamp = (System.currentTimeMillis() / 1000).toString()
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val bodyHash = sha256(body)
        val signature = hmac(token, "$timestamp\n$nonce\n$device\n$bodyHash")
        return mapOf(
            "Authorization" to "Bearer $token",
            "X-Device-Id" to device,
            "X-Timestamp" to timestamp,
            "X-Nonce" to nonce,
            "X-Signature" to signature,
        )
    }

    private fun hmac(token: String, message: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(token.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        return hex(mac.doFinal(message.toByteArray(Charsets.UTF_8)))
    }

    private fun sha256(body: ByteArray): String =
        hex(MessageDigest.getInstance("SHA-256").digest(body))

    private fun hex(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) sb.append(String.format(Locale.US, "%02x", b.toInt() and 0xff))
        return sb.toString()
    }
}
