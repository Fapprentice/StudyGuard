package com.lianyue.studyguard.watch

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Binder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Parcel
import android.os.PowerManager
import android.util.Log

class HealthClient(
    context: Context,
    private val measureHr: Boolean,
    private val measureBp: Boolean,
    private val listener: (HealthSnapshot) -> Unit,
) {
    private companion object {
        const val TAG = "SGWatchHealth"
        const val ACTION = "com.xiaomi.miwear.healthservices.action.BIND_MI_HEALTH_SERVICE"
        const val PKG = "com.xiaomi.miwear.healthservices"
        const val DESC = "com.xiaomi.miwear.healthservices.IMiHealthService"
        const val CB_DESC = "com.xiaomi.miwear.healthservices.IMiHealthServiceCallback"
        const val SKIN_TEMP_TYPE = 65590
    }

    private val appContext = context.applicationContext
    private val handler = Handler(Looper.getMainLooper())
    private val snapshot = HealthSnapshot()
    private val sensorManager = appContext.getSystemService(SensorManager::class.java)
    private var binder: IBinder? = null
    private var bound = false
    private var finished = false
    private var skinRegistered = false
    private var skinListener: SensorEventListener? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var finishScheduled = false

    private val timeoutMs = when {
        measureBp -> 40_000L
        measureHr -> 22_000L
        else -> 7_000L
    }

    private val callback = object : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            return try {
                when (code) {
                    7 -> {
                        data.enforceInterface(CB_DESC)
                        val present = data.readInt()
                        if (present != 0) {
                            data.readInt()
                            val topic = data.readInt()
                            when (topic) {
                                2 -> readHrTopic(data)
                                3 -> readSpo2Topic(data)
                                4 -> readStressTopic(data)
                                5 -> readSleepTopic(data)
                            }
                        }
                        true
                    }
                    6 -> {
                        data.enforceInterface(CB_DESC)
                        val present = data.readInt()
                        if (present != 0) {
                            data.readInt()
                            val ts = data.readLong()
                            val value = data.readInt()
                            val type = data.readInt()
                            val status = data.readInt()
                            val confidence = data.readInt()
                            Log.i(TAG, "measureReport type=$type value=$value status=$status conf=$confidence ts=$ts")
                            when (type) {
                                1 -> {
                                    snapshot.hr = value
                                    snapshot.measuredHr = true
                                    maybeFinish()
                                }
                                2 -> if (value > 0) snapshot.spo2 = value
                                3 -> if (value > 0) snapshot.stress = value
                                5 -> {
                                    snapshot.bpSystolic = value
                                    snapshot.bpAvailable = value > 0
                                    snapshot.measuredBp = true
                                    maybeFinish()
                                }
                            }
                        }
                        true
                    }
                    else -> true
                }
            } catch (e: Exception) {
                Log.w(TAG, "callback code=$code: ${e.message}")
                true
            }
        }
    }

    private val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            binder = service
            snapshot.healthBound = true
            Log.i(TAG, "health service connected")
            call(8, "setCallback", false) { it.writeStrongBinder(callback) }
            for (topic in intArrayOf(2, 3, 4, 5, 7, 15)) {
                call(4, "subscribe($topic)", true) { it.writeInt(topic) }
            }
            if (measureHr) {
                call(2, "startMeasure(HR)", true) { it.writeInt(1) }
            }
            if (measureBp) {
                call(2, "startMeasure(BP)", true) { it.writeInt(5) }
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            snapshot.healthBound = false
            Log.i(TAG, "health service disconnected")
        }
    }

    fun start() {
        snapshot.capturedAt = System.currentTimeMillis()
        acquireWakeLock()
        collectSkinTemp()
        bindHealthService()
        handler.postDelayed({ finish() }, timeoutMs)
    }

    private fun bindHealthService() {
        val intent = Intent(ACTION).setPackage(PKG)
        try {
            bound = appContext.bindService(intent, conn, Context.BIND_AUTO_CREATE)
            if (!bound) snapshot.error = "无法绑定健康服务"
        } catch (e: Exception) {
            snapshot.error = e.message ?: "无法绑定健康服务"
            Log.w(TAG, "bind failed: ${e.message}")
        }
        if (!bound) {
            handler.postDelayed({ finish() }, 2500L)
        }
    }

    private fun call(code: Int, label: String, expectsInt: Boolean, write: (Parcel) -> Unit) {
        val b = binder ?: return
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        try {
            data.writeInterfaceToken(DESC)
            write(data)
            val ok = b.transact(code, data, reply, 0)
            reply.readException()
            val ret = if (expectsInt && reply.dataAvail() >= 4) reply.readInt() else 0
            Log.i(TAG, "$label ok=$ok ret=$ret")
        } catch (e: Exception) {
            Log.w(TAG, "$label failed: ${e.message}")
            if (snapshot.error.isBlank()) snapshot.error = e.message ?: label
        } finally {
            data.recycle()
            reply.recycle()
        }
    }

    private fun readHrTopic(data: Parcel) {
        if (data.readInt() != 0) return
        if (data.readInt() == 0) return
        data.readInt()
        data.readInt()
        data.readInt()
        data.readInt()
        val lastHr = data.readInt()
        repeat(8) { data.readInt() }
        if (lastHr > 0) snapshot.hr = lastHr
    }

    private fun readSpo2Topic(data: Parcel) {
        if (data.readInt() != 0) return
        if (data.readInt() != 0) {
            data.readInt()
            repeat(12) { data.readInt() }
        }
        if (data.readInt() == 0) return
        data.readInt()
        data.readInt()
        val value = data.readInt()
        data.readInt()
        data.readInt()
        if (value > 0) snapshot.spo2 = value
    }

    private fun readStressTopic(data: Parcel) {
        if (data.readInt() != 0) return
        if (data.readInt() != 0) {
            data.readInt()
            repeat(12) { data.readInt() }
        }
        if (data.readInt() != 0) {
            data.readInt()
            repeat(4) { data.readInt() }
        }
        if (data.readInt() == 0) return
        data.readInt()
        data.readInt()
        val value = data.readInt()
        repeat(7) { data.readInt() }
        if (value > 0) snapshot.stress = value
    }

    private fun readSleepTopic(data: Parcel) {
        if (data.readInt() != 0) return
        if (data.readInt() != 0) {
            data.readInt()
            repeat(12) { data.readInt() }
        }
        if (data.readInt() != 0) {
            data.readInt()
            repeat(4) { data.readInt() }
        }
        if (data.readInt() != 0) {
            data.readInt()
            repeat(9) { data.readInt() }
        }
        if (data.readInt() == 0) return
        data.readInt()
        val state = data.readInt()
        val time = data.readFloat().toDouble()
        val score = data.readInt()
        val evaluation = data.readInt()
        if ((time in 0.1..24.0) && (score in 0..100)) {
            snapshot.sleepState = state
            snapshot.sleepHours = time
            snapshot.sleepScore = score
        } else {
            Log.w(TAG, "ignore invalid sleep state=$state time=$time score=$score eval=$evaluation")
        }
        Log.i(TAG, "sleep state=$state time=$time score=$score eval=$evaluation")
    }

    private fun collectSkinTemp() {
        val sensor = try {
            sensorManager.getSensorList(Sensor.TYPE_ALL).firstOrNull { it.type == SKIN_TEMP_TYPE }
        } catch (_: Exception) {
            null
        } ?: return
        val l = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
                if (event.values.isNotEmpty()) {
                    snapshot.skinTempC = event.values[0].toDouble()
                }
            }

            override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
        }
        skinListener = l
        skinRegistered = try {
            sensorManager.registerListener(l, sensor, SensorManager.SENSOR_DELAY_NORMAL, 0, handler)
        } catch (_: Exception) {
            false
        }
    }

    private fun maybeFinish() {
        if (finished || finishScheduled) return
        if (measureHr && snapshot.measuredHr && !measureBp) {
            finishScheduled = true
            handler.postDelayed({ finish() }, 1200L)
        } else if (measureBp && snapshot.measuredBp) {
            finishScheduled = true
            handler.postDelayed({ finish() }, 1200L)
        }
    }

    private fun finish() {
        if (finished) return
        finished = true
        handler.removeCallbacksAndMessages(null)
        if (skinRegistered) {
            try {
                skinListener?.let { sensorManager.unregisterListener(it) }
            } catch (_: Exception) {
            }
        }
        if (binder != null) {
            if (measureHr) call(3, "stopMeasure(HR)", true) { it.writeInt(1) }
            if (measureBp) call(3, "stopMeasure(BP)", true) { it.writeInt(5) }
            for (topic in intArrayOf(2, 3, 4, 5, 7, 15)) {
                call(5, "unsubscribe($topic)", true) { it.writeInt(topic) }
            }
        }
        if (bound) {
            try {
                appContext.unbindService(conn)
            } catch (_: Exception) {
            }
        }
        releaseWakeLock()
        snapshot.capturedAt = System.currentTimeMillis()
        listener(snapshot)
    }

    private fun acquireWakeLock() {
        try {
            val pm = appContext.getSystemService(PowerManager::class.java)
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StudyGuardWatch:health").apply {
                acquire(60_000L)
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null
    }
}
