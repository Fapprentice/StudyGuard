package com.lianyue.studyguard.watch

import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.CancellationException

class WatchDisplayCacheTest {
    private val upload = """{"metrics":{"hr":75,"sleep":{"score":73}},"metricTimes":{"hr":1800000000000}}"""
    private val issues = mutableListOf<WatchDisplayCache.Issue>()
    private fun report(issue: WatchDisplayCache.Issue) { issues += issue }

    @Test fun optionalCacheReadAndHistoryFailureDoNotChangeQueuedOrRetriedBytes() {
        val rows = mutableListOf<String>()
        WatchDisplayCache.commit(upload, ::report, { raw ->
            assertEquals(upload, raw)
            val cache = WatchDisplayCache.optional<String>(WatchDisplayCache.Issue.CACHE_READ_FAILED, ::report) {
                throw ClassCastException("synthetic sensitive failure")
            }
            assertNull(cache)
            val history = WatchDisplayCache.optional<Double>(WatchDisplayCache.Issue.HISTORY_READ_FAILED, ::report) {
                throw IOException("synthetic private path")
            }
            assertNull(history)
        }, { rows += it })
        assertEquals(listOf(upload), rows)
        val retries = rows.map { it.toByteArray().decodeToString() }
        assertEquals(listOf(upload), retries)
        assertEquals(listOf("CACHE_READ_FAILED", "HISTORY_READ_FAILED"), issues.map { it.name })
    }

    @Test fun optionalMissingRowsAreQuietButWriteFailureDoesNotPreventEnqueue() {
        val rows = mutableListOf<String>()
        val missing = WatchDisplayCache.optional<Double?>(WatchDisplayCache.Issue.HISTORY_READ_FAILED, ::report) { null }
        assertNull(missing)
        assertTrue(issues.isEmpty())
        WatchDisplayCache.commit(upload, ::report, { throw SecurityException("private") }, { rows += it })
        assertEquals(listOf(upload), rows)
        assertEquals(listOf(WatchDisplayCache.Issue.CACHE_WRITE_FAILED), issues)
    }

    @Test fun interruptionCancellationFatalAndOutboxErrorsAreNeverDowngraded() {
        for (failure in listOf(CancellationException(), InterruptedIOException(), InterruptedException(),
            AssertionError(), IllegalArgumentException())) {
            assertSame(failure, assertThrows(failure.javaClass) {
                WatchDisplayCache.commit(upload, ::report, { throw failure }, { fail("cancelled") })
            })
        }
        assertThrows(IOException::class.java) {
            WatchDisplayCache.commit(upload, ::report, {}, { throw IOException("outbox failed") })
        }
        assertTrue(issues.isEmpty())
    }

    @Test fun historyAcceptsOnlyNumericFiniteDurations() {
        for (bad in listOf(null, -1, 0, 0.01, 24.01, "7", "NaN", Double.NaN, Double.POSITIVE_INFINITY)) {
            assertNull(WatchDisplayCache.hours(bad))
        }
        assertEquals(0.1, WatchDisplayCache.hours(0.1))
        assertEquals(7.0, WatchDisplayCache.hours(7))
        assertEquals(24.0, WatchDisplayCache.hours(24.0))
    }
}
