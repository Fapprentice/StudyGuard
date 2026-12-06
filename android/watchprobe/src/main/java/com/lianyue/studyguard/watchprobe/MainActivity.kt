package com.lianyue.studyguard.watchprobe

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Binder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Parcel
import android.os.PowerManager
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList

class MainActivity : Activity() {
    private companion object {
        const val TAG = "SGWatchProbe"
        const val PROBE_MS = 30_000L
        const val SERVICE_PROBE_MS = 15_000L
        const val REQ_PERMS = 100
        const val HEALTH_DESCRIPTOR = "com.xiaomi.miwear.healthservices.IMiHealthService"
        const val HEALTH_CB_DESCRIPTOR = "com.xiaomi.miwear.healthservices.IMiHealthServiceCallback"
    }

    private lateinit var sensorManager: SensorManager
    private lateinit var status: TextView
    private lateinit var result: TextView
    private lateinit var authorize: Button
    private lateinit var start: Button
    private lateinit var serviceButton: Button

    private val handler = Handler(Looper.getMainLooper())
    private val reports = mutableListOf<Report>()
    private val reportsByKey = HashMap<String, Report>()
    private val registered = CopyOnWriteArrayList<Sensor>()
    @Volatile private var running = false

    private var healthBinder: IBinder? = null
    @Volatile private var serviceProbe = false
    private var serviceProbeMs = SERVICE_PROBE_MS
    private var measureType = 1
    private val serviceLog = CopyOnWriteArrayList<String>()
    private var wakeLock: PowerManager.WakeLock? = null

    private var healthBindAttempted = false
    private var healthBound = false
    private var healthWasBound = false
    private var healthResolved = 0
    private var healthDescriptor = ""
    private var healthError = ""

    private data class Report(
        val sensor: Sensor,
        var registered: Boolean = false,
        var events: Int = 0,
        var last: String = "",
        var lastFull: String = "",
        var accuracy: Int = -1,
        var error: String = "",
        var firstTs: Long = 0L,
        var lastTs: Long = 0L,
        var lastValues: FloatArray? = null,
        val samples: MutableList<Sample> = mutableListOf(),
    )

    private data class Sample(val t: Long, val v: FloatArray)

    private val listener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            val r = reportsByKey[key(event.sensor)] ?: return
            r.events++
            r.accuracy = event.accuracy
            r.lastValues = event.values.copyOf()
            if (r.firstTs == 0L) r.firstTs = event.timestamp
            r.lastTs = event.timestamp
            if (isKeyType(event.sensor.type)) {
                if (r.samples.size < 800) {
                    r.samples.add(Sample(event.timestamp, event.values.copyOf()))
                }
            }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
            val r = sensor?.let { reportsByKey[key(it)] } ?: return
            r.accuracy = accuracy
        }
    }

    private val healthCallback = object : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            return try {
                when (code) {
                    7 -> {
                        data.enforceInterface(HEALTH_CB_DESCRIPTOR)
                        val present = data.readInt()
                        if (present != 0) {
                            data.readInt() // TopicReport flags
                            val topic = data.readInt()
                            val detail = when (topic) {
                                2 -> readHrTopic(data)
                                3 -> readSpo2Topic(data)
                                4 -> readStressTopic(data)
                                5 -> readSleepTopic(data)
                                else -> "topic=$topic size=${data.dataSize()}"
                            }
                            logService("callback topicReport $detail")
                        } else {
                            logService("callback topicReport null")
                        }
                        true
                    }
                    6 -> {
                        data.enforceInterface(HEALTH_CB_DESCRIPTOR)
                        val present = data.readInt()
                        if (present != 0) {
                            data.readInt() // MeasureReport flags
                            val ts = data.readLong()
                            val value = data.readInt()
                            val type = data.readInt()
                            val status = data.readInt()
                            val confidence = data.readInt()
                            logService(
                                "callback measureReport type=$type value=$value status=$status conf=$confidence ts=$ts"
                            )
                        } else {
                            logService("callback measureReport null")
                        }
                        true
                    }
                    else -> {
                        logService("callback code=$code size=${data.dataSize()}")
                        true
                    }
                }
            } catch (e: Exception) {
                logService("callback code=$code err=${e.javaClass.simpleName}:${e.message}")
                true
            }
        }
    }

    private fun readHrTopic(data: Parcel): String {
        if (data.readInt() != 0) return "HR topic: vigor present (unparsed)"
        if (data.readInt() == 0) return "HR null"
        data.readInt() // flags
        data.readInt() // updateTs
        data.readInt() // maxUpdateTs
        data.readInt() // minUpdateTs
        val lastHr = data.readInt()
        repeat(8) { data.readInt() } // maxHr, minHr, range, extreme, anaerobic, aerobics, fatBurn, warmUp
        return "HR last=$lastHr"
    }

    private fun readSpo2Topic(data: Parcel): String {
        if (data.readInt() != 0) return "SpO2 topic: vigor present (unparsed)"
        val hrPresent = data.readInt()
        if (hrPresent != 0) {
            data.readInt() // flags
            repeat(12) { data.readInt() }
        }
        if (data.readInt() == 0) return "SpO2 null"
        data.readInt() // flags
        data.readInt() // updateTs
        val value = data.readInt()
        data.readInt() // valueMax
        data.readInt() // valueMin
        return "SpO2 value=$value"
    }

    private fun readStressTopic(data: Parcel): String {
        if (data.readInt() != 0) return "Stress topic: vigor present (unparsed)"
        val hrPresent = data.readInt()
        if (hrPresent != 0) {
            data.readInt() // flags
            repeat(12) { data.readInt() }
        }
        val spo2Present = data.readInt()
        if (spo2Present != 0) {
            data.readInt() // flags
            repeat(4) { data.readInt() }
        }
        if (data.readInt() == 0) return "Stress null"
        data.readInt() // flags
        data.readInt() // updateTs
        val value = data.readInt()
        repeat(7) { data.readInt() } // range, sever, moderate, mild, relax, max, min
        return "Stress value=$value"
    }

    private fun readSleepTopic(data: Parcel): String {
        if (data.readInt() != 0) return "Sleep topic: vigor present (unparsed)"
        val hrPresent = data.readInt()
        if (hrPresent != 0) {
            data.readInt() // flags
            repeat(12) { data.readInt() }
        }
        val spo2Present = data.readInt()
        if (spo2Present != 0) {
            data.readInt() // flags
            repeat(4) { data.readInt() }
        }
        val stressPresent = data.readInt()
        if (stressPresent != 0) {
            data.readInt() // flags
            repeat(9) { data.readInt() }
        }
        if (data.readInt() == 0) return "Sleep null"
        data.readInt() // flags
        val state = data.readInt()
        val time = data.readFloat()
        val score = data.readInt()
        val evaluation = data.readInt()
        return "Sleep state=$state time=$time score=$score eval=$evaluation"
    }

    private val healthConn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            healthBound = true
            healthWasBound = true
            healthBinder = service
            healthDescriptor = try {
                service?.interfaceDescriptor ?: ""
            } catch (e: Exception) {
                "descriptor error: ${e.message}"
            }
            Log.i(TAG, "health service connected name=$name descriptor=$healthDescriptor")
            if (serviceProbe) {
                handler.post { runServiceCalls() }
            } else if (running) {
                status.text = "MiHealthService 已绑定 · 采集中…"
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            healthBound = false
            Log.i(TAG, "health service disconnected name=$name")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sensorManager = getSystemService(SensorManager::class.java)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }

        setContentView(buildUi())
        authorize.setOnClickListener { requestProbePermissions() }
        start.setOnClickListener { startProbe() }
        updatePermissionStatus()

        handler.postDelayed({
            if (isFinishing || isDestroyed) return@postDelayed
            if (intent.getBooleanExtra("service_probe", false)) {
                startServiceProbe()
            } else if (intent.getBooleanExtra("no_autorun", false)) {
                updatePermissionStatus()
            } else if (missingPermissions().isEmpty()) {
                startProbe()
            } else {
                requestProbePermissions()
            }
        }, 1_200)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        updatePermissionStatus()
        handler.postDelayed({ startProbe() }, 600)
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        serviceProbe = false
        stopProbeInternal()
        releaseWakeLock()
        unbindHealthService()
        super.onDestroy()
    }

    private fun buildUi(): View {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.BLACK)
            isFillViewport = true
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(14), dp(14), dp(18))
        }
        scroll.addView(root)

        root.addView(TextView(this).apply {
            text = "SG WATCH PROBE"
            textSize = 16f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            setTextColor(Color.WHITE)
            letterSpacing = 0.08f
        })
        root.addView(TextView(this).apply {
            text = "心率 / 计步 / PPG / ECG / 私有传感器"
            textSize = 10f
            setTextColor(Color.rgb(150, 150, 150))
            setPadding(0, dp(3), 0, dp(8))
        })

        status = TextView(this).apply {
            textSize = 10.5f
            setTextColor(Color.rgb(200, 200, 200))
            setLineSpacing(dp(2).toFloat(), 1f)
        }
        root.addView(status)

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(8), 0, dp(8))
        }
        authorize = button("授权") { requestProbePermissions() }
        start = button("重新探测") { startProbe() }
        row.addView(authorize, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = dp(6)
        })
        row.addView(start, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(6)
        })
        root.addView(row)

        serviceButton = button("测 MiHealthService（15 秒）") { startServiceProbe() }
        root.addView(serviceButton, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(8) })

        result = TextView(this).apply {
            text = "等待探测…\n会读取 15 秒传感器事件。"
            textSize = 9.5f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.rgb(232, 232, 232))
            setLineSpacing(dp(2).toFloat(), 1f)
        }
        root.addView(result)

        return scroll
    }

    private fun button(text: String, onClick: () -> Unit): Button = Button(this).apply {
        this.text = text
        isAllCaps = false
        textSize = 11f
        typeface = Typeface.MONOSPACE
        setTextColor(Color.WHITE)
        background = GradientDrawable().apply {
            setColor(Color.rgb(28, 28, 28))
            setStroke(dp(1), Color.rgb(95, 95, 95))
            cornerRadius = dp(8).toFloat()
        }
        stateListAnimator = null
        elevation = 0f
        setPadding(dp(8), 0, dp(8), 0)
        setOnClickListener { onClick() }
    }

    private fun missingPermissions(): List<String> {
        val missing = mutableListOf<String>()
        if (checkSelfPermission(Manifest.permission.BODY_SENSORS) != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.BODY_SENSORS)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) != PackageManager.PERMISSION_GRANTED
        ) {
            missing.add(Manifest.permission.ACTIVITY_RECOGNITION)
        }
        return missing
    }

    private fun requestProbePermissions() {
        val missing = missingPermissions()
        if (missing.isEmpty()) {
            updatePermissionStatus()
            startProbe()
            return
        }
        requestPermissions(missing.toTypedArray(), REQ_PERMS)
    }

    private fun updatePermissionStatus() {
        val missing = missingPermissions()
        val count = try {
            sensorManager.getSensorList(Sensor.TYPE_ALL).size
        } catch (_: Exception) {
            0
        }
        status.text = if (missing.isEmpty()) {
            "权限已就绪 · 系统传感器 $count 个"
        } else {
            "缺少权限：" + missing.joinToString { it.substringAfterLast('.') } + " · 传感器 $count 个"
        }
    }

    private fun startServiceProbe() {
        if (running || serviceProbe) return
        serviceProbe = true
        serviceProbeMs = intent.getIntExtra("service_ms", SERVICE_PROBE_MS.toInt()).toLong()
        measureType = intent.getIntExtra("measure_type", 1)
        serviceLog.clear()
        healthBinder = null
        healthBindAttempted = false
        healthBound = false
        healthWasBound = false
        healthResolved = 0
        healthDescriptor = ""
        healthError = ""

        result.text = "连接 MiHealthService…"
        status.text = "绑定健康服务"
        acquireWakeLock()
        bindHealthService()
        handler.postDelayed({ finishServiceProbe() }, serviceProbeMs)
    }

    private fun runServiceCalls() {
        val binder = healthBinder ?: run {
            logService("no binder")
            return
        }
        callHealth(binder, 8, "setCallback", false) {
            it.writeStrongBinder(healthCallback)
        }
        val topics = listOf(
            2 to "HR",
            3 to "SpO2",
            4 to "Stress",
            5 to "Sleep",
            7 to "Vitality",
            15 to "HealthToday",
        )
        for ((id, name) in topics) {
            callHealth(binder, 4, "subscribe($name)", true) { it.writeInt(id) }
        }
        callHealth(binder, 2, "startMeasure($measureType)", true) { it.writeInt(measureType) }
    }

    private fun finishServiceProbe() {
        if (!serviceProbe) return
        serviceProbe = false
        val binder = healthBinder
        if (binder != null) {
            callHealth(binder, 3, "stopMeasure($measureType)", true) { it.writeInt(measureType) }
            val topics = listOf(
                2 to "HR",
                3 to "SpO2",
                4 to "Stress",
                5 to "Sleep",
                7 to "Vitality",
                15 to "HealthToday",
            )
            for ((id, name) in topics) {
                callHealth(binder, 5, "unsubscribe($name)", true) { it.writeInt(id) }
            }
        }
        unbindHealthService()
        healthBinder = null
        releaseWakeLock()

        val serviceJson = try {
            val root = JSONObject().apply {
                put("time", SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(Date()))
                put("model", Build.MODEL)
                put("descriptor", healthDescriptor)
                put("bound", healthWasBound)
                put("log", JSONArray(serviceLog.toList()))
            }
            val dir = getExternalFilesDir(null) ?: filesDir
            val f = File(dir, "service-probe.json")
            f.writeText(root.toString(2))
            f
        } catch (e: Exception) {
            Log.e(TAG, "write service json failed", e)
            null
        }

        result.text = buildString {
            append("MiHealthService 探测 ${serviceProbeMs / 1000} 秒\n")
            append("descriptor: ").append(healthDescriptor.ifBlank { "-" }).append('\n')
            append("bound: ").append(healthWasBound).append('\n')
            append("JSON: ").append(serviceJson?.absolutePath ?: "写入失败").append("\n\n")
            if (serviceLog.isEmpty()) {
                append("没有返回\n")
            } else {
                for (line in serviceLog) append(line).append('\n')
            }
        }
        status.text = "服务探测完成"
        Log.i(TAG, result.text.toString())
    }

    private fun callHealth(
        binder: IBinder,
        code: Int,
        label: String,
        expectsInt: Boolean,
        write: (Parcel) -> Unit,
    ) {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        try {
            data.writeInterfaceToken(HEALTH_DESCRIPTOR)
            write(data)
            val ok = binder.transact(code, data, reply, 0)
            reply.readException()
            val ret = if (expectsInt && reply.dataAvail() >= 4) reply.readInt() else Int.MIN_VALUE
            logService(
                if (expectsInt) "$label transact=$ok ret=$ret"
                else "$label transact=$ok ret=void"
            )
        } catch (e: Exception) {
            logService("$label ERR ${e.javaClass.simpleName}: ${e.message}")
        } finally {
            data.recycle()
            reply.recycle()
        }
    }

    private fun logService(line: String) {
        Log.i(TAG, line)
        serviceLog.add(line)
        while (serviceLog.size > 60) serviceLog.removeAt(0)
    }

    private fun startProbe() {
        if (running) return
        running = true
        reports.clear()
        reportsByKey.clear()
        registered.clear()
        healthBindAttempted = false
        healthBound = false
        healthWasBound = false
        healthResolved = 0
        healthDescriptor = ""
        healthError = ""

        result.text = "探测中 ${PROBE_MS / 1000} 秒…\n请保持手表佩戴，屏幕常亮。"
        status.text = "注册传感器…"
        acquireWakeLock()
        bindHealthService()

        val sensors = try {
            sensorManager.getSensorList(Sensor.TYPE_ALL)
        } catch (e: Exception) {
            Log.e(TAG, "getSensorList failed", e)
            emptyList()
        }

        for (s in sensors) {
            val r = Report(s)
            reports.add(r)
            reportsByKey[key(s)] = r
        }

        val registerList = mutableListOf<Sensor>()
        var seenHeartRate = false
        for (s in sensors) {
            if (s.type == Sensor.TYPE_HEART_RATE) {
                if (seenHeartRate) {
                    reportsByKey[key(s)]?.error = "skipped duplicate heart-rate handle"
                    continue
                }
                seenHeartRate = true
            }
            registerList.add(s)
        }

        handler.postDelayed({ finishProbe() }, PROBE_MS)
        Log.i(TAG, "probe start: sensors=${sensors.size} register=${registerList.size} permission=${missingPermissions().isEmpty()}")
        Thread({ registerSensors(registerList) }, "sensor-register").start()
    }

    private fun registerSensors(sensors: List<Sensor>) {
        for (s in sensors) {
            if (!running) break
            val r = reportsByKey[key(s)] ?: continue
            try {
                Log.i(TAG, "register start ${s.type} ${s.name}")
                val ok = sensorManager.registerListener(
                    listener, s, SensorManager.SENSOR_DELAY_NORMAL, 0, handler
                )
                Log.i(TAG, "register done ${s.type} ${s.name} ok=$ok")
                if (ok) registered.add(s)
                runOnUiThread {
                    if (!running) {
                        if (ok) {
                            try {
                                sensorManager.unregisterListener(listener, s)
                            } catch (_: Exception) {
                            }
                        }
                        return@runOnUiThread
                    }
                    r.registered = ok
                    if (!ok) {
                        r.error = "registerListener=false"
                    }
                    status.text = "已注册 ${registered.size}/${sensors.size} · 采集中…"
                }
            } catch (e: SecurityException) {
                Log.i(TAG, "register denied ${s.type} ${s.name}: ${e.message}")
                runOnUiThread {
                    if (running) r.error = "SecurityException: ${e.message}"
                }
            } catch (e: Exception) {
                Log.i(TAG, "register failed ${s.type} ${s.name}: ${e.message}")
                runOnUiThread {
                    if (running) r.error = "${e.javaClass.simpleName}: ${e.message}"
                }
            }
        }
        Log.i(TAG, "register loop finished registered=${registered.size}/${sensors.size} running=$running")
    }

    private fun finishProbe() {
        if (!running) return
        stopProbeInternal()
        releaseWakeLock()
        unbindHealthService()

        for (r in reports) {
            r.lastValues?.let { v ->
                r.last = formatValues(v)
                r.lastFull = v.joinToString(", ") { String.format(Locale.US, "%.4f", it) }
            }
        }

        val jsonFile = writeJson()
        val top = reports.sortedWith(
            compareByDescending<Report> { interestingRank(it.sensor) }.thenBy { it.sensor.type }
        )

        result.text = buildString {
            append("权限: ").append(if (missingPermissions().isEmpty()) "OK" else "缺 ${missingPermissions().size}").append('\n')
            append("传感器: ").append(reports.size)
            append(" · 注册 ").append(reports.count { it.registered })
            append(" · 有事件 ").append(reports.count { it.events > 0 }).append('\n')
            append("MiHealthService: ").append(
                when {
                    healthWasBound -> "已绑定 ${healthDescriptor.take(48)}"
                    healthError.isNotBlank() -> "失败 ${healthError.take(48)}"
                    else -> "未绑定 (resolved=$healthResolved)"
                }
            ).append('\n')
            append("JSON: ").append(jsonFile?.absolutePath ?: "写入失败").append("\n\n")

            for (r in top) {
                val state = when {
                    r.error.isNotBlank() -> "ERR"
                    r.events > 0 -> "OK "
                    r.registered -> "·· "
                    else -> "-- "
                }
                append(state).append(' ').append(r.sensor.name)
                append(" [").append(r.sensor.type).append("] ev=").append(r.events)
                if (r.events > 1 && r.lastTs > r.firstTs) {
                    append(' ').append(
                        String.format(Locale.US, "%.1fHz", (r.events - 1) * 1_000_000_000.0 / (r.lastTs - r.firstTs))
                    )
                }
                if (r.last.isNotBlank()) append(' ').append(r.last)
                append('\n')
                if (r.error.isNotBlank()) append("    ").append(r.error).append('\n')
            }
        }
        status.text = "探测完成 · ${reports.count { it.events > 0 }} 个传感器有数据"
        Log.i(TAG, result.text.toString())
    }

    private fun stopProbeInternal() {
        running = false
        for (s in registered.toList()) {
            try {
                sensorManager.unregisterListener(listener, s)
            } catch (_: Exception) {
            }
        }
        registered.clear()
    }

    private fun interestingRank(sensor: Sensor): Int = when (sensor.type) {
        Sensor.TYPE_HEART_RATE -> 100
        Sensor.TYPE_STEP_COUNTER, Sensor.TYPE_STEP_DETECTOR -> 95
        65572 -> 94 // com.xiaomi.sensor.ecg
        65573, 65574, 65575, 65576, 65577, 65578 -> 93 // com.xiaomi.sensor.ppg.*
        65590 -> 92 // com.xiaomi.sensor.skin_temperature
        65582, 65584, 65585 -> 91 // com.xiaomi.sensor.mi_gesture*
        65591, 65593 -> 90 // com.xiaomi.sensor.mi_algo*
        Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE -> 60
        Sensor.TYPE_LIGHT, Sensor.TYPE_PRESSURE -> 55
        else -> 10
    }

    private fun isKeyType(type: Int): Boolean = when (type) {
        Sensor.TYPE_HEART_RATE,
        Sensor.TYPE_STEP_COUNTER,
        Sensor.TYPE_STEP_DETECTOR,
        65572, 65573, 65574, 65575, 65576, 65577, 65578,
        65582, 65584, 65585, 65590, 65591, 65592, 65593 -> true
        else -> false
    }

    private fun formatValues(v: FloatArray): String {
        if (v.isEmpty()) return ""
        val n = minOf(v.size, 6)
        val parts = (0 until n).map { String.format(Locale.US, "%.2f", v[it]) }
        return parts.joinToString(", ") + if (v.size > n) " …(${v.size})" else ""
    }

    private fun key(sensor: Sensor): String =
        "${sensor.type}|${sensor.name}|${sensor.vendor}"

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(PowerManager::class.java)
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SGWatchProbe:probe").apply {
            acquire(60_000L)
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    private fun bindHealthService() {
        val intent = Intent("com.xiaomi.miwear.healthservices.action.BIND_MI_HEALTH_SERVICE")
            .setPackage("com.xiaomi.miwear.healthservices")
        healthResolved = try {
            packageManager.queryIntentServices(intent, 0).size
        } catch (_: Exception) {
            0
        }
        try {
            healthBindAttempted = bindService(intent, healthConn, Context.BIND_AUTO_CREATE)
            if (!healthBindAttempted) healthError = "bindService=false"
        } catch (e: Exception) {
            healthError = "${e.javaClass.simpleName}: ${e.message}"
            Log.e(TAG, "bind health service failed", e)
        }
        Log.i(TAG, "bind health service resolved=$healthResolved attempted=$healthBindAttempted error=$healthError")
    }

    private fun unbindHealthService() {
        if (!healthBindAttempted) return
        try {
            unbindService(healthConn)
        } catch (_: Exception) {
        }
        healthBindAttempted = false
        healthBound = false
    }

    private fun writeJson(): File? {
        return try {
            val root = JSONObject()
            root.put("time", SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(Date()))
            root.put("device", JSONObject().apply {
                put("manufacturer", Build.MANUFACTURER)
                put("model", Build.MODEL)
                put("device", Build.DEVICE)
                put("product", Build.PRODUCT)
                put("release", Build.VERSION.RELEASE)
                put("sdk", Build.VERSION.SDK_INT)
            })
            root.put("features", JSONObject().apply {
                put("heartRate", packageManager.hasSystemFeature(PackageManager.FEATURE_SENSOR_HEART_RATE))
                put("stepCounter", packageManager.hasSystemFeature(PackageManager.FEATURE_SENSOR_STEP_COUNTER))
                put("stepDetector", packageManager.hasSystemFeature(PackageManager.FEATURE_SENSOR_STEP_DETECTOR))
                put("ecg", packageManager.hasSystemFeature("android.hardware.sensor.heartrate.ecg"))
            })
            root.put("permissions", JSONObject().apply {
                put("bodySensors", granted(Manifest.permission.BODY_SENSORS))
                put("activityRecognition", granted(Manifest.permission.ACTIVITY_RECOGNITION))
            })

            val arr = JSONArray()
            for (r in reports.sortedBy { it.sensor.type }) {
                arr.put(JSONObject().apply {
                    put("name", r.sensor.name)
                    put("type", r.sensor.type)
                    put("stringType", r.sensor.stringType ?: "")
                    put("vendor", r.sensor.vendor)
                    put("version", r.sensor.version)
                    put("permission", "")
                    put("maxRange", r.sensor.maximumRange.toDouble())
                    put("resolution", r.sensor.resolution.toDouble())
                    put("power", r.sensor.power.toDouble())
                    put("minDelayUs", r.sensor.minDelay)
                    put("maxDelayUs", r.sensor.maxDelay)
                    put("reportingMode", r.sensor.reportingMode)
                    put("wakeUp", r.sensor.isWakeUpSensor)
                    put("registered", r.registered)
                    put("events", r.events)
                    put("firstTs", r.firstTs)
                    put("lastTs", r.lastTs)
                    put("last", r.last)
                    put("lastFull", r.lastFull)
                    put("accuracy", r.accuracy)
                    put("error", r.error)
                    val samples = JSONArray()
                    for (s in r.samples) {
                        samples.put(JSONObject().apply {
                            put("t", s.t)
                            val values = JSONArray()
                            for (v in s.v) values.put(v.toDouble())
                            put("v", values)
                        })
                    }
                    put("samples", samples)
                })
            }
            root.put("sensors", arr)
            root.put("healthService", JSONObject().apply {
                put("action", "com.xiaomi.miwear.healthservices.action.BIND_MI_HEALTH_SERVICE")
                put("resolved", healthResolved)
                put("bound", healthWasBound)
                put("boundAtEnd", healthBound)
                put("descriptor", healthDescriptor)
                put("error", healthError)
            })

            val dir = getExternalFilesDir(null) ?: filesDir
            val f = File(dir, "probe.json")
            f.writeText(root.toString(2))
            Log.i(TAG, "probe json -> ${f.absolutePath}")
            f
        } catch (e: Exception) {
            Log.e(TAG, "writeJson failed", e)
            null
        }
    }

    private fun granted(permission: String): Boolean =
        checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()
}
