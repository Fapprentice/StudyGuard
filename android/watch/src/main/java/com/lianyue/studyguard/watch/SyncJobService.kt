package com.lianyue.studyguard.watch

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context

class SyncJobService : JobService() {
    override fun onStartJob(params: JobParameters?): Boolean {
        SyncCoordinator.sync(this, measureHr = false, measureBp = false) {
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters?): Boolean = true
}

object Scheduler {
    private const val JOB_ID = 4101

    fun schedule(context: Context) {
        val prefs = Prefs(context)
        if (!prefs.enabled || !prefs.autoSync) {
            cancel(context)
            return
        }
        val component = ComponentName(context, SyncJobService::class.java)
        val job = JobInfo.Builder(JOB_ID, component)
            .setPeriodic(15 * 60 * 1000L)
            .setPersisted(true)
            .build()
        // Capture offline too. The durable queue retries uploads on later runs.
        prefs.scheduleError = try {
            val scheduler = checkNotNull(context.getSystemService(JobScheduler::class.java))
            scheduleStatus(scheduler.getPendingJob(JOB_ID) == job) {
                scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS
            }
        } catch (error: RuntimeException) {
            android.util.Log.e("SGWatchHealth", "WATCH_JOB_REGISTRATION_FAILED", error)
            "后台采集注册失败：${error.javaClass.simpleName}"
        }
    }

    fun cancel(context: Context) {
        checkNotNull(context.getSystemService(JobScheduler::class.java)).cancel(JOB_ID)
        Prefs(context).scheduleError = ""
    }
}

internal fun scheduleStatus(unchanged: Boolean, register: () -> Boolean): String =
    if (unchanged || register()) "" else "系统拒绝后台采集任务"
