package com.lianyue.studyguard.mobile

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.util.Log

// StudyGuard 5.0 · 基于 Android 原生 NsdManager 的局域网 PC 自动发现（_studyguard._tcp.）
// 路由器重启或 DHCP 变更 PC IP 后无感刷新 Prefs.pcLanUrl，保持已配对 token 不失联
object LanDiscovery {
    private const val TAG = "StudyGuardNsd"
    private const val SERVICE_TYPE = "_studyguard._tcp."

    @Volatile
    private var discovering = false
    private var nsdManager: NsdManager? = null
    private var listener: NsdManager.DiscoveryListener? = null

    @Synchronized
    fun start(context: Context, onDiscovered: ((String) -> Unit)? = null) {
        if (discovering) return
        val appCtx = context.applicationContext
        val prefs = Prefs(appCtx)
        // 仅在已完成配对（存在 pcToken）且具备局域网权限时自动更新同网段 PC 地址，防止被未知局域网广播劫持
        if (prefs.pcToken.isBlank()) return
        if (!LocalNetworkGate.hasAccess(appCtx)) {
            Log.i(TAG, "Skip mDNS discovery: ACCESS_LOCAL_NETWORK not granted")
            return
        }
        val mgr = appCtx.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return
        nsdManager = mgr

        val dl = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {
                discovering = true
            }

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (!serviceInfo.serviceType.contains("_studyguard")) return
                try {
                    @Suppress("DEPRECATION")
                    mgr.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(si: NsdServiceInfo, errorCode: Int) {
                            Log.d(TAG, "resolve failed code=$errorCode")
                        }

                        override fun onServiceResolved(resolved: NsdServiceInfo) {
                            @Suppress("DEPRECATION")
                            val host = resolved.host?.hostAddress ?: return
                            val port = resolved.port
                            if (port !in 1..65535 || !LanDirectClient.isAllowedPrivateHost(host)) return
                            val newUrl = "http://$host:$port"
                            val p = Prefs(appCtx)
                            if (p.pcToken.isNotBlank() && p.pcLanUrl != newUrl) {
                                p.pcLanUrl = newUrl
                                Log.i(TAG, "Auto-updated PC LAN endpoint via mDNS: $newUrl")
                                onDiscovered?.invoke(newUrl)
                            }
                        }
                    })
                } catch (e: Exception) {
                    Log.w(TAG, "resolveService error", e)
                }
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {
                discovering = false
            }

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                discovering = false
                stop()
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                discovering = false
            }
        }
        listener = dl
        try {
            mgr.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, dl)
        } catch (e: Exception) {
            discovering = false
            Log.w(TAG, "discoverServices failed", e)
        }
    }

    @Synchronized
    fun stop() {
        val mgr = nsdManager
        val dl = listener
        discovering = false
        listener = null
        if (mgr != null && dl != null) {
            try {
                mgr.stopServiceDiscovery(dl)
            } catch (_: Exception) {
            }
        }
    }
}
