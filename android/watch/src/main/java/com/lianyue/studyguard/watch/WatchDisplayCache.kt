package com.lianyue.studyguard.watch

import android.database.SQLException
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.CancellationException

/** The only data shared between display and outbox is an immutable serialized packet. */
internal object WatchDisplayCache {
    enum class Issue { CACHE_INVALID, CACHE_READ_FAILED, HISTORY_INVALID, HISTORY_READ_FAILED, CACHE_WRITE_FAILED }

    // Keep optional storage failures local. Cancellation, interruption, fatal errors and
    // unexpected faults must not be relabelled as a missing cache.
    fun <T> optional(issue: Issue, report: (Issue) -> Unit, read: () -> T): T? = try {
        read()
    } catch (e: Exception) {
        when (e) {
            is CancellationException, is InterruptedIOException -> throw e
            is SQLException, is IOException, is SecurityException, is IllegalStateException,
            is ClassCastException, is JSONException -> report(issue)
            else -> throw e
        }
        null
    }

    fun commit(
        upload: String,
        report: (Issue) -> Unit,
        updateDisplay: (String) -> Unit,
        enqueue: (String) -> Unit,
    ) {
        optional(Issue.CACHE_WRITE_FAILED, report) { updateDisplay(upload) }
        // Never suppress an actual outbox failure as a display failure.
        enqueue(upload)
    }

    fun hours(value: Any?): Double? = (value as? Number)?.toDouble()?.takeIf { it in 0.1..24.0 }

    // A valid score-only row is not corrupt, but cannot supply display hours.
    fun historyHours(raw: String, report: (Issue) -> Unit): Double? =
        optional(Issue.HISTORY_INVALID, report) {
            val sleep = JSONObject(raw).getJSONObject("metrics").getJSONObject("sleep")
            if (!sleep.has("hours")) return@optional null
            hours(sleep.opt("hours")) ?: throw JSONException("invalid history field")
        }

    private fun previous(read: () -> String, report: (Issue) -> Unit): JSONObject? {
        val raw = optional(Issue.CACHE_READ_FAILED, report, read) ?: return null
        if (raw.isBlank()) return null
        return optional(Issue.CACHE_INVALID, report) {
            val root = JSONObject(raw)
            val metrics = root.getJSONObject("metrics")
            if (root.has("metricTimes")) root.getJSONObject("metricTimes")
            if (metrics.has("sleep")) {
                val sleep = metrics.getJSONObject("sleep")
                if (sleep.has("hours") && hours(sleep.opt("hours")) == null) throw JSONException("invalid cache field")
            }
            root
        }
    }

    fun render(
        upload: String,
        capturedAt: Long,
        readCache: () -> String,
        readHistory: () -> Double?,
        report: (Issue) -> Unit,
    ): String {
        // Parse the frozen string into a *new tree*, even for a missing or malformed cache.
        // No JSONObject or nested map in this function can alias the producer's payload.
        val packet = JSONObject(upload)
        val fresh = packet.getJSONObject("metrics")
        val old = previous(readCache, report)
        val display = old?.optJSONObject("metrics") ?: JSONObject()
        for (key in fresh.keys()) display.put(key, fresh.get(key))
        val previousTimes = old?.optJSONObject("metricTimes")
        val freshTimes = packet.optJSONObject("metricTimes")
        val displayTimes = WatchDisplayTime.merge(
            WatchDisplayTime.keys.associateWith { previousTimes?.opt(it) },
            fresh.keys().asSequence().toSet(),
            WatchDisplayTime.keys.associateWith { freshTimes?.opt(it) },
            capturedAt,
        ).filterKeys { display.has(it) }
        if (hours(display.optJSONObject("sleep")?.opt("hours")) == null) {
            val prior = optional(Issue.HISTORY_READ_FAILED, report, readHistory)
            // Never combine a historical duration with today's score, state or time.
            if (hours(prior) != null) display.put("sleep", JSONObject().put("hours", prior))
        }
        return JSONObject().apply {
            put("capturedAt", packet.getString("capturedAt"))
            put("metrics", display)
            if (displayTimes.isNotEmpty()) put("metricTimes", JSONObject(displayTimes))
        }.toString()
    }
}
