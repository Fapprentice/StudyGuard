package com.lianyue.studyguard.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

// StudyGuard 5.0 · 2x1 桌面自由时间与语音/费曼直达微件（纯原生 RemoteViews）
class QuotaWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        val prefs = context.getSharedPreferences(WIDGET_PREFS, Context.MODE_PRIVATE)
        val remain = prefs.getInt(KEY_REMAIN_MIN, -1)
        for (id in appWidgetIds) {
            appWidgetManager.updateAppWidget(id, buildViews(context, remain))
        }
    }

    companion object {
        private const val WIDGET_PREFS = "sg_widget_state"
        private const val KEY_REMAIN_MIN = "remain_min"

        fun updateAll(context: Context, remainMin: Int) {
            val appCtx = context.applicationContext
            appCtx.getSharedPreferences(WIDGET_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_REMAIN_MIN, remainMin)
                .apply()
            val mgr = AppWidgetManager.getInstance(appCtx)
            val ids = mgr.getAppWidgetIds(ComponentName(appCtx, QuotaWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val views = buildViews(appCtx, remainMin)
            for (id in ids) {
                mgr.updateAppWidget(id, views)
            }
        }

        private fun buildViews(context: Context, remainMin: Int): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_quota)
            val pendingCount = try { UsageDb(context).countPendingActions() } catch (_: Exception) { 0 }
            val text = if (remainMin >= 0) "${remainMin} 分钟" else "-- 分钟"
            val sub = if (pendingCount > 0) "待同步 $pendingCount 条" else "StudyGuard 5.0"
            views.setTextViewText(R.id.widget_remain_text, text)
            views.setTextViewText(R.id.widget_sub_text, sub)

            val openIntent = PendingIntent.getActivity(
                context,
                7330,
                Intent(context, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val voiceIntent = PendingIntent.getActivity(
                context,
                7331,
                Intent(context, MainActivity::class.java).putExtra(MainActivity.EXTRA_START_VOICE, true),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val feynmanIntent = PendingIntent.getActivity(
                context,
                7332,
                Intent(context, MainActivity::class.java).putExtra(JitaiGuard.EXTRA_OPEN_FEYNMAN, true),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            views.setOnClickPendingIntent(R.id.widget_root, openIntent)
            views.setOnClickPendingIntent(R.id.widget_btn_voice, voiceIntent)
            views.setOnClickPendingIntent(R.id.widget_btn_feynman, feynmanIntent)
            return views
        }
    }
}
