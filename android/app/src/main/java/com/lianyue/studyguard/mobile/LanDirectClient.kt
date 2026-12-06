package com.lianyue.studyguard.mobile

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

data class JitaiPolicy(
    val remainMin: Double = 999.0,
    val paused: Boolean = false,
    val warnThresholdMin: Double = 15.0,
    val contracts: List<Pair<String, String>> = emptyList(),
    val entertainPackages: Set<String> = DEFAULT_ENTERTAIN_PKGS,
) {
    companion object {
        val DEFAULT_ENTERTAIN_PKGS = setOf(
            "com.ss.android.ugc.aweme",
            "com.smile.gifmaker",
            "tv.danmaku.bili",
            "com.xingin.xhs",
            "com.tencent.tmgp.sgame",
            "com.tencent.tmgp.pubgmhd",
            "com.miHoYo.Yuanshen",
        )
    }
}

object LanDirectClient {
    fun applyPairUri(context: Context, rawUri: String): Boolean {
        val text = rawUri.trim()
        val uri = try { Uri.parse(text) } catch (_: Exception) { return false }
        if (uri.scheme != "studyguard" || uri.host != "pair") return false
        val lanUrl = uri.getQueryParameter("lanUrl")?.trim()?.trimEnd('/') ?: ""
        val pairToken = uri.getQueryParameter("pairToken")?.trim() ?: ""
        if (lanUrl.isBlank() || pairToken.isBlank()) return false
        val target = try { Uri.parse(lanUrl) } catch (_: Exception) { return false }
        val host = target.host?.lowercase() ?: return false
        val localHost = host == "localhost" || host == "::1" || host.startsWith("10.") || host.startsWith("192.168.") ||
            (host.startsWith("172.") && host.substringAfter("172.").substringBefore('.').toIntOrNull() in 16..31)
        if (target.scheme != "http" || target.userInfo != null || target.query != null || target.fragment != null ||
            target.port !in 1..65535 || !localHost) return false
        val token = try {
            val conn = (URL("$lanUrl/api/mobile/complete-pair").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 3500
                readTimeout = 4000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            conn.outputStream.use { it.write(JSONObject().put("pairToken", pairToken).toString().toByteArray(Charsets.UTF_8)) }
            if (conn.responseCode !in 200..299) return false
            JSONObject(conn.inputStream.bufferedReader().use { it.readText() }).optString("token", "")
        } catch (_: Exception) { return false }
        if (token.isBlank()) return false
        val prefs = Prefs(context)
        prefs.pcLanUrl = lanUrl
        prefs.pcToken = token
        prefs.enabled = true
        return true
    }

    fun fetchPolicy(context: Context): JitaiPolicy? {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank()) return null

        return try {
            val conn = (URL("$base/api/mobile/jitai-policy").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 3500
                readTimeout = 4000
                setRequestProperty("Authorization", "Bearer $token")
            }
            val code = conn.responseCode
            if (code !in 200..299) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            val contracts = mutableListOf<Pair<String, String>>()
            val arr = json.optJSONArray("contracts") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val c = arr.optJSONObject(i) ?: continue
                val t = c.optString("trigger", "")
                val a = c.optString("action", "")
                if (t.isNotBlank() || a.isNotBlank()) contracts.add(t to a)
            }
            val pkgs = mutableSetOf<String>()
            val parr = json.optJSONArray("entertainPackages")
            if (parr != null) {
                for (i in 0 until parr.length()) {
                    val p = parr.optString(i, "").trim()
                    if (p.isNotBlank()) pkgs.add(p)
                }
            }
            JitaiPolicy(
                remainMin = json.optDouble("remainMin", 999.0),
                paused = json.optBoolean("paused", false),
                warnThresholdMin = json.optDouble("warnThresholdMin", 15.0),
                contracts = contracts,
                entertainPackages = if (pkgs.isNotEmpty()) pkgs else JitaiPolicy.DEFAULT_ENTERTAIN_PKGS,
            )
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized fun pushUsageDelta(context: Context, pkg: String, deltaSec: Long): Boolean {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank() || pkg.isBlank() || deltaSec <= 0L) return false

        return try {
            val pending = context.getSharedPreferences("sg_lan_sync", Context.MODE_PRIVATE)
            val signature = "$pkg:$deltaSec"
            val batchId = if (pending.getString("signature", null) == signature) {
                pending.getString("batchId", null) ?: UUID.randomUUID().toString()
            } else UUID.randomUUID().toString()
            pending.edit().putString("signature", signature).putString("batchId", batchId).commit()
            val payload = JSONObject().apply {
                put("deviceId", prefs.deviceId)
                put("batchId", batchId)
                put("rows", JSONArray().put(JSONObject().apply {
                    put("pkg", pkg)
                    put("deltaSec", deltaSec)
                }))
            }.toString()

            val conn = (URL("$base/api/mobile/lan-sync").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 3500
                readTimeout = 4000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            val ok = conn.responseCode in 200..299
            if (ok) pending.edit().remove("signature").remove("batchId").commit()
            ok
        } catch (_: Exception) {
            false
        }
    }

    fun uploadVisionNote(context: Context, imageDataUrl: String, hint: String = ""): Boolean {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank() || imageDataUrl.isBlank()) return false

        return try {
            val payload = JSONObject().apply {
                put("imageDataUrl", imageDataUrl)
                put("hint", hint)
                put("folder", "手机拍照摘录")
            }.toString()
            val conn = (URL("$base/api/ai/vision-note").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 5000
                readTimeout = 60000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            conn.responseCode in 200..299
        } catch (_: Exception) {
            false
        }
    }
}
