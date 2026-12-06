package com.lianyue.studyguard.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import kotlin.concurrent.thread

class SyncJobService : JobService() {
    override fun onStartJob(params: JobParameters?): Boolean {
        thread {
            try {
                SyncCoordinator.run(applicationContext)
            } catch (_: Exception) {
            }
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters?): Boolean = true
}

object Scheduler {
    private const val JOB_ID = 7302
    private const val PERIOD_MS = 15L * 60L * 1000L

    fun schedule(context: Context) {
        if (!Prefs(context).enabled) return
        val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        if (js.getPendingJob(JOB_ID) != null) return
        val job = JobInfo.Builder(JOB_ID, ComponentName(context, SyncJobService::class.java))
            .setPeriodic(PERIOD_MS)
            .setPersisted(true)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .build()
        js.schedule(job)
    }

    fun cancel(context: Context) {
        val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        js.cancel(JOB_ID)
    }
}
