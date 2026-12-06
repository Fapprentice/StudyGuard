package com.lianyue.studyguard.mobile

import android.content.Context
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.util.UUID

class Prefs(context: Context) {
    private val app = context.applicationContext
    private val sp = app.getSharedPreferences("studyguard_mobile", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = sp.getString("server_url", "") ?: ""
        set(v) = sp.edit().putString("server_url", v).apply()

    var deviceId: String
        get() {
            val saved = sp.getString("device_id", "") ?: ""
            if (saved.isNotBlank()) return saved
            val androidId = Settings.Secure.getString(app.contentResolver, Settings.Secure.ANDROID_ID) ?: "0000"
            val raw = "${Build.MODEL}-${androidId.takeLast(4)}"
            val id = raw.lowercase().replace(Regex("[^a-z0-9._-]"), "-").replace(Regex("-+"), "-")
            sp.edit().putString("device_id", id).apply()
            return id
        }
        set(v) = sp.edit().putString("device_id", v).apply()

    var token: String
        get() = sp.getString("token", "") ?: ""
        set(v) = sp.edit().putString("token", v).apply()

    var enabled: Boolean
        get() = sp.getBoolean("enabled", false)
        set(v) = sp.edit().putBoolean("enabled", v).apply()

    var lastCursor: Long
        get() = sp.getLong("last_cursor", 0L)
        set(v) = sp.edit().putLong("last_cursor", v).apply()

    var currentPkg: String?
        get() = sp.getString("current_pkg", "").takeUnless { it.isNullOrEmpty() }
        set(v) = sp.edit().putString("current_pkg", v ?: "").apply()

    var currentStart: Long
        get() = sp.getLong("current_start", 0L)
        set(v) = sp.edit().putLong("current_start", v).apply()

    var lastSyncAt: Long
        get() = sp.getLong("last_sync_at", 0L)
        set(v) = sp.edit().putLong("last_sync_at", v).apply()

    var lastStatus: String
        get() = sp.getString("last_status", "") ?: ""
        set(v) = sp.edit().putString("last_status", v).apply()

    var pcLanUrl: String
        get() = sp.getString("pc_lan_url", "") ?: ""
        set(v) = sp.edit().putString("pc_lan_url", v).apply()

    var pcToken: String
        get() = sp.getString("pc_token", "") ?: ""
        set(v) = sp.edit().putString("pc_token", v).apply()

    var pairedBleMac: String
        get() = sp.getString("paired_ble_mac", "") ?: ""
        set(v) = sp.edit().putString("paired_ble_mac", v).apply()

    var pairedBleName: String
        get() = sp.getString("paired_ble_name", "") ?: ""
        set(v) = sp.edit().putString("paired_ble_name", v).apply()

    var bleBindKey: String
        get() = sp.getString("ble_bind_key", "") ?: ""
        set(v) = sp.edit().putString("ble_bind_key", v).apply()

    val epoch: String
        get() {
            val saved = sp.getString("epoch", "") ?: ""
            if (saved.isNotBlank()) return saved
            val v = UUID.randomUUID().toString()
            sp.edit().putString("epoch", v).apply()
            return v
        }

    fun lastExit(): MutableMap<String, Long> {
        val out = mutableMapOf<String, Long>()
        try {
            val obj = JSONObject(sp.getString("last_exit", "{}") ?: "{}")
            for (key in obj.keys()) out[key] = obj.optLong(key)
        } catch (_: Exception) {
        }
        return out
    }

    fun saveLastExit(map: Map<String, Long>) {
        val obj = JSONObject()
        val cutoff = System.currentTimeMillis() - 2 * 86400000L
        for ((k, v) in map) if (v >= cutoff) obj.put(k, v)
        sp.edit().putString("last_exit", obj.toString()).apply()
    }
}
