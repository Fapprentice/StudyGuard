package com.lianyue.studyguard.mobile

import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

data class BleSensorHit(
    val mac: String,
    val name: String,
    val rssi: Int,
    val isMiBeacon: Boolean,
    val isEs3: Boolean,
    val productId: Int,
    val serviceDataHex: String,
)

object BleSensorBridge {
    private val XIAOMI_FE95 = ParcelUuid.fromString("0000fe95-0000-1000-8000-00805f9b34fb")

    private fun productLabel(pid: Int): String = when (pid) {
        20731 -> "★ 领普 ES3BB 人体存在雷达"
        14879, 10631 -> "领普人体存在传感器"
        1371, 2455, 1115 -> "青萍/米家温湿度计"
        else -> if (pid > 0) "米家传感器 (PID:$pid)" else ""
    }

    private fun toHex(bytes: ByteArray?): String {
        if (bytes == null || bytes.isEmpty()) return ""
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) sb.append(String.format(Locale.US, "%02X", b.toInt() and 0xff))
        return sb.toString()
    }

    @SuppressLint("MissingPermission")
    fun scanNearby(
        context: Context,
        durationMs: Long = 7000L,
        onDone: (List<BleSensorHit>, String?) -> Unit,
    ) {
        val bm = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val adapter = bm?.adapter
        if (adapter == null || !adapter.isEnabled) {
            onDone(emptyList(), "请先开启手机蓝牙")
            return
        }
        val scanner = adapter.bluetoothLeScanner
        if (scanner == null) {
            onDone(emptyList(), "当前设备不支持 BLE 扫描")
            return
        }

        val found = linkedMapOf<String, BleSensorHit>()
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val dev = result.device ?: return
                val mac = dev.address ?: return
                val rec = result.scanRecord
                val fe95 = rec?.getServiceData(XIAOMI_FE95)
                val isMi = fe95 != null
                val pid = if (fe95 != null && fe95.size >= 4) {
                    (fe95[2].toInt() and 0xff) or ((fe95[3].toInt() and 0xff) shl 8)
                } else 0
                val isEs3 = pid == 20731 || pid == 14879 || pid == 10631
                val rawName = try {
                    rec?.deviceName ?: dev.name ?: ""
                } catch (_: Exception) {
                    ""
                }
                // 过滤掉无名称且非 FE95 的路人蓝牙噪点，避免列表杂乱难分辨
                if (!isMi && rawName.isBlank()) return
                val knownLabel = productLabel(pid)
                val displayName = when {
                    isEs3 -> "$knownLabel (${mac.takeLast(5)})"
                    knownLabel.isNotBlank() && rawName.isBlank() -> "$knownLabel (${mac.takeLast(5)})"
                    rawName.isNotBlank() && knownLabel.isNotBlank() -> "$knownLabel · $rawName"
                    rawName.isNotBlank() -> rawName
                    else -> "米家传感器 (${mac.takeLast(5)})"
                }
                val hex = if (fe95 != null) "95FE" + toHex(fe95) else ""
                val existing = found[mac]
                if (existing == null || (isMi && !existing.isMiBeacon) || (hex.length > existing.serviceDataHex.length)) {
                    found[mac] = BleSensorHit(
                        mac = mac,
                        name = displayName,
                        rssi = result.rssi,
                        isMiBeacon = isMi,
                        isEs3 = isEs3,
                        productId = pid,
                        serviceDataHex = hex,
                    )
                }
            }
        }

        try {
            val settings = ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build()
            scanner.startScan(null, settings, cb)
        } catch (e: Exception) {
            onDone(emptyList(), e.message ?: "启动蓝牙扫描失败")
            return
        }

        Handler(Looper.getMainLooper()).postDelayed({
            try { scanner.stopScan(cb) } catch (_: Exception) {}
            val sorted = found.values.sortedWith(
                compareByDescending<BleSensorHit> { it.isEs3 }
                    .thenByDescending { it.isMiBeacon }
                    .thenByDescending { it.rssi }
            ).take(20)
            onDone(sorted, null)
        }, durationMs)
    }

    fun pushToPc(prefs: Prefs, hit: BleSensorHit): Pair<Boolean, String> {
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val tok = prefs.pcToken.trim()
        if (base.isBlank() || tok.isBlank()) {
            return false to "请先填写电脑局域网地址与 Token"
        }
        val cleanMac = hit.mac.replace(":", "").uppercase(Locale.US)
        val payload = JSONObject().apply {
            put("deviceId", "ble-$cleanMac")
            put("deviceName", hit.name)
            put("deviceType", if (hit.isMiBeacon) "radar" else "generic")
            put("capabilities", JSONArray().apply {
                put("presence")
                put("environment")
            })
            put("confidence", 0.96)
            put("ttlSec", 180)
            put("bleMac", hit.mac)
            put("rssi", hit.rssi)
            if (hit.serviceDataHex.isNotBlank()) put("serviceDataHex", hit.serviceDataHex)
            if (prefs.bleBindKey.isNotBlank()) put("bindKey", prefs.bleBindKey.trim())
            put("signals", JSONObject().apply {
                put("present", true)
                put("awaySec", 0)
            })
        }.toString().toByteArray(Charsets.UTF_8)

        val conn = (URL("$base/api/devices/ingest").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 8000
            readTimeout = 8000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Authorization", "Bearer $tok")
            setRequestProperty("Connection", "close")
        }
        return try {
            conn.outputStream.use { it.write(payload) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code in 200..299) {
                true to "已接入电脑感知网格：${hit.name}"
            } else {
                false to "HTTP $code: ${text.take(100)}"
            }
        } catch (e: Exception) {
            false to (e.message ?: "连接电脑失败，请确认在同一局域网")
        } finally {
            conn.disconnect()
        }
    }
}
