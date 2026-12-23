package com.lianyue.studyguard.mobile

import android.content.Context
import android.content.pm.PackageManager
import android.health.connect.HealthConnectManager
import android.health.connect.ReadRecordsRequestUsingFilters
import android.health.connect.TimeInstantRangeFilter
import android.health.connect.datatypes.HeartRateRecord
import android.health.connect.datatypes.SleepSessionRecord
import android.health.connect.datatypes.StepsRecord
import android.os.Build
import android.os.OutcomeReceiver
import android.util.Log
import java.time.Duration
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class HealthSnapshot(
    val heartRate: Double? = null,
    val sleepHours: Double? = null,
    val steps: Long? = null,
)

// StudyGuard 5.0 · Android 14–16 系统级 Health Connect 原生桥接（零第三方 SDK）
object HealthConnectBridge {
    private const val TAG = "StudyGuardHealth"
    private const val PERM_HR = "android.permission.health.READ_HEART_RATE"
    private const val PERM_SLEEP = "android.permission.health.READ_SLEEP"
    private const val PERM_STEPS = "android.permission.health.READ_STEPS"

    @Volatile
    private var lastSyncMs: Long = 0L

    fun hasAnyPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 34) return false
        return context.checkSelfPermission(PERM_HR) == PackageManager.PERMISSION_GRANTED ||
            context.checkSelfPermission(PERM_SLEEP) == PackageManager.PERMISSION_GRANTED ||
            context.checkSelfPermission(PERM_STEPS) == PackageManager.PERMISSION_GRANTED
    }

    fun openPermissionsSettings(context: Context) {
        val intents = listOf(
            android.content.Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS").apply {
                putExtra(android.content.Intent.EXTRA_PACKAGE_NAME, context.packageName)
            },
            android.content.Intent("android.health.connect.action.HEALTH_HOME_SETTINGS"),
            android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:${context.packageName}")),
        )
        for (i in intents) {
            try {
                i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(i)
                return
            } catch (_: Exception) {
            }
        }
    }

    fun syncIfPermitted(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 34) return false
        val now = System.currentTimeMillis()
        if (now - lastSyncMs < 15 * 60 * 1000L) return false
        val snap = readRecentSnapshot(context) ?: return false
        if (snap.heartRate == null && snap.sleepHours == null && snap.steps == null) return false
        val ok = LanDirectClient.pushHealthSnapshot(context, snap.heartRate, snap.sleepHours, snap.steps)
        if (ok) lastSyncMs = now
        return ok
    }

    fun readRecentSnapshot(context: Context): HealthSnapshot? {
        if (Build.VERSION.SDK_INT < 34) return null
        val mgr = context.getSystemService(HealthConnectManager::class.java) ?: return null
        val hasHr = context.checkSelfPermission(PERM_HR) == PackageManager.PERMISSION_GRANTED
        val hasSleep = context.checkSelfPermission(PERM_SLEEP) == PackageManager.PERMISSION_GRANTED
        val hasSteps = context.checkSelfPermission(PERM_STEPS) == PackageManager.PERMISSION_GRANTED
        if (!hasHr && !hasSleep && !hasSteps) return null

        val end = Instant.now()
        val start = end.minus(Duration.ofHours(24))
        val filter = TimeInstantRangeFilter.Builder().setStartTime(start).setEndTime(end).build()
        val executor = Executors.newSingleThreadExecutor()

        var latestHr: Double? = null
        var totalSleepHours: Double? = null
        var totalSteps: Long? = null

        try {
            if (hasHr) {
                val latch = CountDownLatch(1)
                val req = ReadRecordsRequestUsingFilters.Builder(HeartRateRecord::class.java)
                    .setTimeRangeFilter(filter)
                    .build()
                mgr.readRecords(req, executor, object : OutcomeReceiver<android.health.connect.ReadRecordsResponse<HeartRateRecord>, android.health.connect.HealthConnectException> {
                    override fun onResult(result: android.health.connect.ReadRecordsResponse<HeartRateRecord>) {
                        val lastSample = result.records.lastOrNull()?.samples?.lastOrNull()
                        if (lastSample != null && lastSample.beatsPerMinute > 0) {
                            latestHr = lastSample.beatsPerMinute.toDouble()
                        }
                        latch.countDown()
                    }
                    override fun onError(error: android.health.connect.HealthConnectException) {
                        Log.d(TAG, "HR read error: ${error.message}")
                        latch.countDown()
                    }
                })
                latch.await(3, TimeUnit.SECONDS)
            }

            if (hasSleep) {
                val latch = CountDownLatch(1)
                val req = ReadRecordsRequestUsingFilters.Builder(SleepSessionRecord::class.java)
                    .setTimeRangeFilter(filter)
                    .build()
                mgr.readRecords(req, executor, object : OutcomeReceiver<android.health.connect.ReadRecordsResponse<SleepSessionRecord>, android.health.connect.HealthConnectException> {
                    override fun onResult(result: android.health.connect.ReadRecordsResponse<SleepSessionRecord>) {
                        var totalSec = 0L
                        for (r in result.records) {
                            val sec = Duration.between(r.startTime, r.endTime).seconds
                            if (sec > 0) totalSec += sec
                        }
                        if (totalSec > 0) totalSleepHours = totalSec / 3600.0
                        latch.countDown()
                    }
                    override fun onError(error: android.health.connect.HealthConnectException) {
                        Log.d(TAG, "Sleep read error: ${error.message}")
                        latch.countDown()
                    }
                })
                latch.await(3, TimeUnit.SECONDS)
            }

            if (hasSteps) {
                val latch = CountDownLatch(1)
                val req = ReadRecordsRequestUsingFilters.Builder(StepsRecord::class.java)
                    .setTimeRangeFilter(filter)
                    .build()
                mgr.readRecords(req, executor, object : OutcomeReceiver<android.health.connect.ReadRecordsResponse<StepsRecord>, android.health.connect.HealthConnectException> {
                    override fun onResult(result: android.health.connect.ReadRecordsResponse<StepsRecord>) {
                        var sum = 0L
                        for (r in result.records) sum += r.count
                        if (sum > 0) totalSteps = sum
                        latch.countDown()
                    }
                    override fun onError(error: android.health.connect.HealthConnectException) {
                        Log.d(TAG, "Steps read error: ${error.message}")
                        latch.countDown()
                    }
                })
                latch.await(3, TimeUnit.SECONDS)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Health Connect read failed", e)
        } finally {
            executor.shutdownNow()
        }

        return HealthSnapshot(heartRate = latestHr, sleepHours = totalSleepHours, steps = totalSteps)
    }
}
