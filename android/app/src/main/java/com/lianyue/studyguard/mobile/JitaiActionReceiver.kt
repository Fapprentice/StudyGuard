package com.lianyue.studyguard.mobile

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class JitaiActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val pkg = intent.getStringExtra(EXTRA_PKG) ?: ""
        val nm = context.getSystemService(NotificationManager::class.java)

        when (action) {
            ACTION_INTENT_STUDY, ACTION_INTENT_RESEARCH -> {
                val kind = if (action == ACTION_INTENT_STUDY) "study" else "research"
                AppIntentStore.setIntent(context, pkg, kind, 15)
                nm.cancel(HyperIslandHub.NOTIF_INTENT_ID)
                HyperIslandHub.showCaptureReceipt(context, "已开启 15 分钟学习/查资料意图", "期间不会打扰使用")
                return
            }
            ACTION_INTENT_ENTERTAIN -> {
                AppIntentStore.setIntent(context, pkg, "entertain", 30)
                nm.cancel(HyperIslandHub.NOTIF_INTENT_ID)
                return
            }
        }

        val followed = when (action) {
            ACTION_FOLLOWED -> true
            ACTION_DISMISSED -> false
            else -> return
        }
        val response = if (followed) "continued_study" else "declined_reminder"
        JitaiGuard.recordUserFeedback(context, followed)
        nm.cancel(HyperIslandHub.NOTIF_JITAI_ID)

        val pending = goAsync()
        Thread {
            try {
                LanDirectClient.sendEvolutionExperience(
                    context = context.applicationContext,
                    response = response,
                    note = "mobile_jitai:$pkg",
                )
            } finally {
                pending.finish()
            }
        }.start()
    }

    companion object {
        const val ACTION_FOLLOWED = "com.lianyue.studyguard.mobile.ACTION_JITAI_FOLLOWED"
        const val ACTION_DISMISSED = "com.lianyue.studyguard.mobile.ACTION_JITAI_DISMISSED"
        const val ACTION_INTENT_STUDY = "com.lianyue.studyguard.mobile.ACTION_INTENT_STUDY"
        const val ACTION_INTENT_RESEARCH = "com.lianyue.studyguard.mobile.ACTION_INTENT_RESEARCH"
        const val ACTION_INTENT_ENTERTAIN = "com.lianyue.studyguard.mobile.ACTION_INTENT_ENTERTAIN"
        const val EXTRA_PKG = "extra_pkg"
    }
}
