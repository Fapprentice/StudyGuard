package com.lianyue.studyguard.mobile

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

// Android 17 (API 37+) 局域网运行时权限门禁
// API < 37 保持放行；API >= 37 未授权时明确降级到离线 SQLite 队列，避免静默重试与异常
object LocalNetworkGate {
    const val PERMISSION_ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
    const val SDK_INT_ANDROID_17 = 37
    const val REQ_CODE_LOCAL_NETWORK = 4103

    fun requiresRuntimePermission(): Boolean = Build.VERSION.SDK_INT >= SDK_INT_ANDROID_17

    fun hasAccess(context: Context): Boolean {
        if (!requiresRuntimePermission()) return true
        return context.checkSelfPermission(PERMISSION_ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED
    }

    fun requestIfNeeded(activity: Activity): Boolean {
        if (hasAccess(activity)) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            activity.requestPermissions(arrayOf(PERMISSION_ACCESS_LOCAL_NETWORK), REQ_CODE_LOCAL_NETWORK)
            return true
        }
        return false
    }

    fun statusSummary(context: Context): String {
        if (!requiresRuntimePermission()) return "局域网权限：系统默认可用"
        return if (hasAccess(context)) {
            "局域网权限：已授权（Android 17+）"
        } else {
            "局域网权限：未授权（已切换离线队列，授权后自动补传）"
        }
    }
}
