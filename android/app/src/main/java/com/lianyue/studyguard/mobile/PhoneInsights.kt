package com.lianyue.studyguard.mobile

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.net.ConnectivityManager
import android.os.BatteryManager
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.ZonedDateTime
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec

object PhoneInsights {
    fun settings(ctx: Context) = ctx.getSharedPreferences("phone_insights", Context.MODE_PRIVATE)

    private fun usage(ctx: Context, now: Long): JSONObject {
        val start = ZonedDateTime.now().toLocalDate().atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
        val events = ctx.getSystemService(UsageStatsManager::class.java).queryEvents(start, now)
            ?: error("无法读取使用事件")
        val hourly = IntArray(24)
        var unlocks = 0
        var wakes = 0
        var previous = ""
        val event = UsageEvents.Event()
        while (events.getNextEvent(event)) {
            when (event.eventType) {
                UsageEvents.Event.KEYGUARD_HIDDEN -> unlocks++
                UsageEvents.Event.SCREEN_INTERACTIVE -> wakes++
                UsageEvents.Event.MOVE_TO_FOREGROUND -> if (previous != event.packageName) {
                    previous = event.packageName
                    hourly[java.time.Instant.ofEpochMilli(event.timeStamp).atZone(java.time.ZoneId.systemDefault()).hour]++
                }
            }
        }
        val rows = UsageDb(ctx).use { it.getRows(listOf(java.time.LocalDate.now().toString())).sortedByDescending { row -> row.seconds } }
        val top = JSONArray()
        for (row in rows.take(12)) top.put(JSONArray().put(row.pkg.take(160)).put(row.seconds).put(row.launches))
        val result = JSONObject().put("hourly", JSONArray(hourly)).put("apps", rows.size)
            .put("seconds", rows.sumOf { it.seconds }).put("launches", rows.sumOf { it.launches }).put("top", top)
        if (android.os.Build.VERSION.SDK_INT >= 28) result.put("unlocks", unlocks).put("wakes", wakes)
        return result
    }

    @Synchronized
    fun sync(ctx: Context, manual: Boolean = false): String {
        val s = settings(ctx)
        val prefs = Prefs(ctx)
        val now = System.currentTimeMillis()
        val target = s.getString("target", null)
        val archive = s.getBoolean("archive", false)
        val selection = listOf("usage", "device", "health").filter { s.getBoolean(it, false) }
        if (!prefs.enabled || !LocalNetworkGate.hasAccess(ctx)) return "同步未开启或无局域网权限"
        if (!manual && now < s.getLong("next", 0)) return "尚未到同步时间"
        val key = s.getString("key", null) ?: return "请用新版桌面二维码配对"
        if (target == null || target != prefs.pcLanUrl) return "目标已变更，请重新扫码"
        if (selection.isEmpty()) return "未开启分析"
        s.edit().putLong("next", now + 300_000).apply()
        return try {
            val data = JSONObject().put("at", now).put("offset", ZonedDateTime.now().offset.totalSeconds / 60)
            val missing = mutableListOf<String>()
            if ("usage" in selection) {
                if (UsageDb(ctx).use { UsageCollector(ctx, prefs, it).hasUsageAccess() }) data.put("usage", usage(ctx, now))
                else missing.add("缺使用权限")
            }
            if ("device" in selection) {
                val battery = ctx.getSystemService(BatteryManager::class.java)
                val power = ctx.getSystemService(PowerManager::class.java)
                val device = JSONObject().put("charging", battery.isCharging).put("powerSave", power.isPowerSaveMode)
                    .put("interactive", power.isInteractive).put("metered", ctx.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered)
                val percent = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
                if (percent in 0..100) device.put("battery", percent)
                LocalSessionStore.current(ctx)?.let { device.put("session", it.kind) }
                data.put("device", device)
            }
            if ("health" in selection) {
                val snap = HealthConnectBridge.readRecentSnapshot(ctx)
                val health = JSONObject().put("steps", snap?.steps).put("sleepHours", snap?.sleepHours).put("heartRate", snap?.heartRate)
                if (health.length() > 0) data.put("health", health) else missing.add("无可读健康数据")
            }
            check(data.length() > 2) { missing.joinToString() }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(Base64.decode(key, Base64.URL_SAFE), "AES"))
            if (archive) data.put("archive", true)
            val encrypted = cipher.iv + cipher.doFinal(data.toString().toByteArray())
            val body = JSONObject().put("id", s.getString("id", null)).put("box", Base64.encodeToString(encrypted, Base64.NO_WRAP))
            check(prefs.enabled && s.getString("key", null) == key && target == prefs.pcLanUrl &&
                (!archive || s.getBoolean("archive", false)) && selection.all { s.getBoolean(it, false) }) { "配对或授权已变更" }
            val conn = URL(target + "/api/mobile/lan-insights").openConnection() as HttpURLConnection
            try {
                conn.instanceFollowRedirects = false
                conn.connectTimeout = 4000
                conn.readTimeout = 5000
                conn.doOutput = true
                conn.setRequestProperty("Authorization", "Bearer " + prefs.pcToken)
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
                check(conn.responseCode == 202) { "HTTP " + conn.responseCode }
            } finally { conn.disconnect() }
            s.edit().putLong("next", now + 3600_000).apply()
            "摘要已送达电脑 " + missing.joinToString()
        } catch (e: Exception) {
            Log.w("PhoneInsights", "摘要同步失败", e)
            "摘要同步失败 " + e.message
        }.also { s.edit().putString("status", it).apply() }
    }
}
