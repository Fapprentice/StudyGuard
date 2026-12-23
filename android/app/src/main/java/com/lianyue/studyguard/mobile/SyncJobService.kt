package com.lianyue.studyguard.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.util.Log
import kotlin.concurrent.thread

// 统一后台同步与 JITAI 执行管线（供前台服务与 JobScheduler 共享，确保 FGS 超时降级后行为一致）
object BackgroundSyncRunner {
    private const val TAG = "StudyGuardBgSync"
    private const val POLICY_MIN_INTERVAL_MS = 60_000L
    private const val HEALTH_MIN_INTERVAL_MS = 15L * 60_000L
    private const val STUDY_PACK_MIN_INTERVAL_MS = 30L * 60_000L

    data class RunSummary(
        val syncResult: SyncCoordinator.Result,
        val flushedActions: Int,
        val policy: JitaiPolicy?,
    )

    fun run(context: Context, forcePolicy: Boolean = false, forceHealth: Boolean = false): RunSummary {
        val appCtx = context.applicationContext
        val prefs = Prefs(appCtx)
        val now = System.currentTimeMillis()

        val syncResult = SyncCoordinator.run(appCtx)
        val flushedActions = LanDirectClient.flushPendingOutbox(appCtx)

        val shouldSyncHealth = forceHealth || (now - prefs.lastHealthSyncAt >= HEALTH_MIN_INTERVAL_MS)
        if (shouldSyncHealth) {
            try {
                if (HealthConnectBridge.syncIfPermitted(appCtx)) {
                    prefs.lastHealthSyncAt = now
                }
            } catch (e: Exception) {
                Log.w(TAG, "HealthConnect sync failed", e)
            }
        }

        val shouldFetchPolicy = forcePolicy || (now - prefs.lastPolicySyncAt >= POLICY_MIN_INTERVAL_MS)
        val policy = if (shouldFetchPolicy) {
            LanDirectClient.fetchPolicy(appCtx)
        } else {
            LanDirectClient.cachedPolicy(appCtx)
        }

        if (now - prefs.lastStudyPackSyncAt >= STUDY_PACK_MIN_INTERVAL_MS) {
            LanDirectClient.fetchStudyPack(appCtx)
        }

        JitaiGuard.updateLiveQuotaProgress(appCtx, prefs.currentPkg, policy)
        if (policy != null) {
            JitaiGuard.checkAndNotify(appCtx, prefs.currentPkg, policy)
        }

        PhoneInsights.sync(appCtx)
        return RunSummary(syncResult = syncResult, flushedActions = flushedActions, policy = policy)
    }
}

class SyncJobService : JobService() {
    override fun onStartJob(params: JobParameters?): Boolean {
        thread {
            var needsReschedule = false
            try {
                val summary = BackgroundSyncRunner.run(applicationContext, forcePolicy = true, forceHealth = false)
                val db = UsageDb(applicationContext)
                if (!summary.syncResult.ok && (db.pendingLanUsageCount() > 0 || db.countPendingActions() > 0)) {
                    needsReschedule = params?.jobId == Scheduler.JOB_ID_FLUSH
                }
            } catch (e: Exception) {
                Log.w(TAG, "SyncJob execution failed (jobId=${params?.jobId})", e)
                Prefs(applicationContext).lastSyncError = "后台同步异常：${e.message ?: e.javaClass.simpleName}"
                needsReschedule = params?.jobId == Scheduler.JOB_ID_FLUSH
            } finally {
                jobFinished(params, needsReschedule)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters?): Boolean = true

    companion object {
        private const val TAG = "StudyGuardSyncJob"
    }
}

object Scheduler {
    const val JOB_ID_PERIODIC = 7302
    const val JOB_ID_FLUSH = 7303
    private const val PERIOD_MS = 15L * 60L * 1000L

    fun schedule(context: Context) {
        if (!Prefs(context).enabled) return
        val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        if (js.getPendingJob(JOB_ID_PERIODIC) != null) return
        val job = JobInfo.Builder(JOB_ID_PERIODIC, ComponentName(context, SyncJobService::class.java))
            .setPeriodic(PERIOD_MS)
            .setPersisted(true)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .build()
        js.schedule(job)
    }

    fun schedulePendingFlush(context: Context) {
        if (!Prefs(context).enabled) return
        val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        if (js.getPendingJob(JOB_ID_FLUSH) != null) return
        val job = JobInfo.Builder(JOB_ID_FLUSH, ComponentName(context, SyncJobService::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setMinimumLatency(5_000L)
            .setOverrideDeadline(10L * 60_000L)
            .setPersisted(true)
            .build()
        js.schedule(job)
    }

    fun cancel(context: Context) {
        val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        js.cancel(JOB_ID_PERIODIC)
        js.cancel(JOB_ID_FLUSH)
    }
}
