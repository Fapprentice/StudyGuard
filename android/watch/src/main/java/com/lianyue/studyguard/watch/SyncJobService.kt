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
        val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
        val component = ComponentName(context, SyncJobService::class.java)
        val job = JobInfo.Builder(JOB_ID, component)
            .setPeriodic(15 * 60 * 1000L)
            .setPersisted(true)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .build()
        try {
            scheduler.schedule(job)
        } catch (_: Exception) {
        }
    }

    fun cancel(context: Context) {
        context.getSystemService(JobScheduler::class.java)?.cancel(JOB_ID)
    }
}
