package com.lianyue.studyguard.mobile

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Process
import java.util.Calendar
import java.util.Locale

data class UsageDelta(
    val day: String,
    val pkg: String,
    val label: String,
    val deltaSec: Long,
    val launches: Int,
)

internal fun UsageDelta.lanRows(): List<UsageDelta> {
    require(deltaSec >= 0 && launches >= 0)
    val rows = mutableListOf<UsageDelta>()
    var left = deltaSec
    while (left > 0) {
        val part = minOf(left, 7200L)
        rows += copy(deltaSec = part, launches = if (rows.isEmpty()) launches else 0)
        left -= part
    }
    return rows
}

data class CollectResult(
    val totalSec: Long,
    val deltas: List<UsageDelta>,
)

class UsageCollector(
    private val context: Context,
    private val prefs: Prefs,
    private val db: UsageDb,
) {
    private val packageManager = context.packageManager
    private val labels = mutableMapOf<String, String>()

    fun hasUsageAccess(): Boolean {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = appOps.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS,
            Process.myUid(),
            context.packageName
        )
        return mode == AppOpsManager.MODE_ALLOWED
    }

    private fun labelOf(pkg: String): String {
        labels[pkg]?.let { return it }
        val label = try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (_: Exception) {
            pkg
        }
        labels[pkg] = label
        return label
    }

    private fun dayOf(ts: Long): String {
        val cal = Calendar.getInstance()
        cal.timeInMillis = ts
        return String.format(
            Locale.US, "%04d-%02d-%02d",
            cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH)
        )
    }

    private fun nextMidnight(ts: Long): Long {
        val cal = Calendar.getInstance()
        cal.timeInMillis = ts
        cal.set(Calendar.HOUR_OF_DAY, 0)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        cal.add(Calendar.DAY_OF_YEAR, 1)
        return cal.timeInMillis
    }

    private data class Acc(var ms: Long = 0L, var launches: Int = 0)

    fun collect(): CollectResult {
        if (!hasUsageAccess()) return CollectResult(0L, emptyList())
        val now = System.currentTimeMillis()
        val sql = db.writableDatabase
        sql.execSQL("CREATE TABLE IF NOT EXISTS collection_cursor(id INTEGER PRIMARY KEY, at_ms INTEGER, pkg TEXT, started INTEGER, exits TEXT)")
        val saved = sql.rawQuery("SELECT at_ms,pkg,started,exits FROM collection_cursor WHERE id=1", null)
        val last: Long
        var currentPkg: String?
        var currentStart: Long
        val lastExit: MutableMap<String, Long>
        saved.use {
            if (it.moveToFirst()) {
                last = it.getLong(0)
                currentPkg = it.getString(1)
                currentStart = it.getLong(2)
                val exits = org.json.JSONObject(it.getString(3))
                lastExit = exits.keys().asSequence().associateWith { key -> exits.getLong(key) }.toMutableMap()
            } else {
                last = prefs.lastCursor
                currentPkg = prefs.currentPkg
                currentStart = prefs.currentStart
                lastExit = prefs.lastExit()
            }
        }
        if (last <= 0L) {
            prefs.lastCursor = now
            return CollectResult(0L, emptyList())
        }

        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val events = usm.queryEvents(last, now) ?: return CollectResult(0L, emptyList())
        val event = UsageEvents.Event()

        val acc = mutableMapOf<String, Acc>()

        fun accFor(ts: Long, pkg: String): Acc {
            val key = dayOf(ts) + "|" + pkg
            return acc.getOrPut(key) { Acc() }
        }

        fun addInterval(pkg: String, start: Long, end: Long) {
            var s = start.coerceAtLeast(0L)
            val safeEnd = end.coerceAtLeast(s)
            var guard = 0
            while (s < safeEnd && guard++ < 64) {
                val day = dayOf(s)
                val next = nextMidnight(s)
                val e = minOf(safeEnd, next)
                acc.getOrPut("$day|$pkg") { Acc() }.ms += (e - s)
                s = e
            }
        }

        fun closeCurrent(at: Long) {
            val pkg = currentPkg ?: return
            if (currentStart <= 0L) return
            var end = at
            if (end < currentStart) end = currentStart
            if (end - currentStart > 4L * 3600000L) end = currentStart + 4L * 3600000L
            addInterval(pkg, currentStart, end)
        }
        while (events.hasNextEvent()) {            events.getNextEvent(event)
            val ts = event.timeStamp
            if (ts < last) continue
            val pkg = event.packageName ?: continue
            when (event.eventType) {
                1 -> { // ACTIVITY_RESUMED / MOVE_TO_FOREGROUND
                    if (pkg != currentPkg) {
                        closeCurrent(ts)
                        val exit = lastExit[pkg]
                        if (exit == null || ts - exit >= 30000L) {
                            accFor(ts, pkg).launches += 1
                        }
                        lastExit.remove(pkg)
                        currentPkg = pkg
                        currentStart = ts
                    }
                }
                2, 23 -> { // ACTIVITY_PAUSED / ACTIVITY_STOPPED / MOVE_TO_BACKGROUND
                    if (pkg == currentPkg) {
                        closeCurrent(ts)
                        currentPkg = null
                        currentStart = 0L
                        lastExit[pkg] = ts
                    }
                }
                16, 18 -> { // screen off / keyguard
                    closeCurrent(ts)
                    currentPkg = null
                    currentStart = 0L
                }
            }
        }

        // 当前仍在最前台的应用也要把“到此刻”的区间入账，避免整段时间要等切走才显示
        if (currentPkg != null && currentStart > 0L && now > currentStart) {
            var end = now
            if (end - currentStart > 4L * 3600000L) end = currentStart + 4L * 3600000L
            addInterval(currentPkg, currentStart, end)
            currentStart = end
        }


        val seconds = mutableMapOf<String, Long>()
        val launches = mutableMapOf<String, Int>()
        val labelsOut = mutableMapOf<String, String>()
        val deltas = mutableListOf<UsageDelta>()
        for ((key, value) in acc) {
            val parts = key.split('|', limit = 2)
            if (parts.size != 2) continue
            val day = parts[0]
            val pkg = parts[1]
            val sec = Math.round(value.ms / 1000.0)
            val key2 = "$day|$pkg"
            val lbl = labelOf(pkg)
            if (sec > 0) seconds[key2] = (seconds[key2] ?: 0L) + sec
            if (value.launches > 0) launches[key2] = (launches[key2] ?: 0) + value.launches
            labelsOut[pkg] = lbl
            if (sec > 0 || value.launches > 0) {
                deltas += UsageDelta(day = day, pkg = pkg, label = lbl, deltaSec = sec, launches = value.launches)
            }
        }
        lastExit.entries.removeAll { it.value < now - 2 * 86400000L }
        sql.beginTransaction()
        try {
            db.addUsage(seconds, launches, labelsOut)
            if (prefs.serverUrl.isBlank() || prefs.token.isBlank()) {
                LanDirectClient.enqueueUsageDeltas(context, deltas, db)
            }
            sql.execSQL("INSERT OR REPLACE INTO collection_cursor VALUES(1,?,?,?,?)",
                arrayOf(now, currentPkg, currentStart, org.json.JSONObject(lastExit).toString()))
            sql.setTransactionSuccessful()
        } finally {
            sql.endTransaction()
        }
        prefs.currentPkg = currentPkg
        prefs.lastCursor = now
        return CollectResult(totalSec = seconds.values.sum(), deltas = deltas)
    }
}
