package com.lianyue.studyguard.watch

import android.content.Context

class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("studyguard_watch", Context.MODE_PRIVATE)

    var relayUrl: String
        get() = sp.getString("relayUrl", DEFAULT_RELAY) ?: DEFAULT_RELAY
        set(value) = sp.edit().putString("relayUrl", value.trim()).apply()

    var deviceId: String
        get() = sp.getString("deviceId", DEFAULT_DEVICE) ?: DEFAULT_DEVICE
        set(value) = sp.edit().putString("deviceId", value.trim()).apply()

    var token: String
        get() = sp.getString("token", "") ?: ""
        set(value) = sp.edit().putString("token", value.trim()).apply()

    var enabled: Boolean
        get() = sp.getBoolean("enabled", true)
        set(value) = sp.edit().putBoolean("enabled", value).apply()

    var autoSync: Boolean
        get() = sp.getBoolean("autoSync", true)
        set(value) = sp.edit().putBoolean("autoSync", value).apply()

    var lastSyncAt: Long
        get() = sp.getLong("lastSyncAt", 0L)
        set(value) = sp.edit().putLong("lastSyncAt", value).apply()

    var lastStatus: String
        get() = sp.getString("lastStatus", "") ?: ""
        set(value) = sp.edit().putString("lastStatus", value).apply()

    var lastQuotaJson: String
        get() = sp.getString("lastQuotaJson", "") ?: ""
        set(value) = sp.edit().putString("lastQuotaJson", value).apply()

    var lastHealthJson: String
        get() = sp.getString("lastHealthJson", "") ?: ""
        set(value) = sp.edit().putString("lastHealthJson", value).apply()

    fun configured(): Boolean =
        relayUrl.isNotBlank() && deviceId.isNotBlank() && token.isNotBlank()

    companion object {
        const val DEFAULT_RELAY = "https://lianyue.fun/studyguard"
        const val DEFAULT_DEVICE = "watch-grasslte"
    }
}
