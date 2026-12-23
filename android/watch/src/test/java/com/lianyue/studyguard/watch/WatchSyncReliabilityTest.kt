package com.lianyue.studyguard.watch

import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException

class WatchSyncReliabilityTest {
    @Test fun periodicRegistrationReportsRejectionAndPreservesExistingSchedule() {
        assertEquals("", scheduleStatus(true) { error("must not reset pending job") })
        assertEquals("", scheduleStatus(false) { true })
        assertTrue(scheduleStatus(false) { false }.isNotBlank())
    }

    private val row = HealthDb.Row("synthetic-id", 1000L, """{"batchId":"synthetic-id"}""")
    private val ok = SyncCoordinator.Result(true, "ok")
    private fun immediate(gate: WatchSyncGate): SyncCoordinator.Result {
        val results = mutableListOf<SyncCoordinator.Result>()
        gate.run({ _, _ -> ok }, { fail("no worker expected") }, { results += it })
        return results.single()
    }

    @Test fun sameIdIsNotEnoughForIdempotentReuse() {
        assertEquals(HealthDb.Stored.ALREADY_PENDING, resolveExisting(row, row.copy(), 0))
        assertEquals(HealthDb.Stored.ALREADY_SENT, resolveExisting(row, row.copy(), 1))
        for (changed in listOf(row.copy(batchId = "other"), row.copy(capturedAt = 1001), row.copy(payload = "{}"))) {
            assertEquals(HealthDb.Stored.CONFLICT, resolveExisting(row, changed, 0))
        }
        assertEquals(HealthDb.Stored.FAILED, resolveExisting(row, row, 2))
    }

    @Test fun failedOrConflictingEnqueueNeverPostsNeverMarksAndDoesNotDrainOldQueue() {
        for (outcome in listOf(HealthDb.Stored.FAILED, HealthDb.Stored.CONFLICT)) {
            val result = flushWatchQueue(outcome, { error("no scan") }, { error("no post") }, { error("no mark") })
            assertFalse(result.ok)
            assertFalse(result.msg.contains(row.batchId))
        }
    }

    @Test fun onlyDurablePendingRowsAreUsedAndAcknowledgedOnce() {
        val events = mutableListOf<String>()
        val result = flushWatchQueue(HealthDb.Stored.ALREADY_PENDING, { listOf(row) }, {
            assertSame(row, it)
            events += "post"
            true
        }, {
            assertSame(row, it)
            events += "mark"
            true
        })
        assertTrue(result.ok)
        assertEquals(listOf("post", "mark"), events)
        assertTrue(flushWatchQueue(HealthDb.Stored.ALREADY_SENT, { emptyList() },
            { error("no duplicate") }, { error("no second mark") }).ok)
        assertTrue(flushWatchQueue(null, { listOf(row) }, { true }, { true }).ok)
    }

    @Test fun relayFailureOrFailedConditionalMarkHaltsBeforeNextRow() {
        for (accepted in listOf(false, true)) {
            var posts = 0
            var marks = 0
            val result = flushWatchQueue(HealthDb.Stored.INSERTED, { listOf(row, row.copy(batchId = "next")) },
                { posts++; accepted }, { marks++; false })
            assertFalse(result.ok)
            assertEquals(1, posts)
            assertEquals(if (accepted) 1 else 0, marks)
        }
    }

    @Test fun expiryNeverStealsActiveWorkerOrNewerOwnerAndDuplicateCallbackCannotUpload() {
        val gate = WatchSyncGate()
        var work: (() -> Unit)? = null
        lateinit var stale: () -> Unit
        lateinit var expiredCallback: (() -> SyncCoordinator.Result) -> Unit
        val results = mutableListOf<SyncCoordinator.Result>()
        gate.run({ ready, expire -> stale = expire; expiredCallback = ready; null },
            { fail("stale launch") }, { results += it })
        assertFalse(immediate(gate).ok)
        stale()
        assertFalse(results.single().ok)
        lateinit var currentExpiry: () -> Unit
        gate.run({ ready, expire ->
            currentExpiry = expire
            ready { ok }
            ready { error("second launch") }
            null
        }, { assertNull(work); work = it }, { results += it })
        stale()
        currentExpiry()
        expiredCallback { error("late result") }
        assertFalse(immediate(gate).ok)
        work!!()
        assertEquals(2, results.size)
        assertEquals(ok, results.last())
        assertEquals(ok, immediate(gate))
    }

    @Test fun setupLaunchAndWorkerFailureReleaseExactlyOnceWithoutLeakingDiagnostics() {
        for (phase in listOf("setup", "launch", "worker")) {
            val results = mutableListOf<SyncCoordinator.Result>()
            val gate = WatchSyncGate()
            fun reject(at: String) { if (at == phase) throw IOException("private-data") }
            gate.run({ ready, _ ->
                reject("setup")
                ready { reject("worker"); ok }
                null
            }, { reject("launch"); it() }, { results += it })
            assertFalse(results.single().ok)
            assertFalse(results.single().msg.contains("private-data"))
            assertEquals(ok, immediate(gate))
        }
    }

    @Test fun cancellationInterruptAndFatalWorkPropagateAfterOwnerRelease() {
        for (fault in listOf(CancellationException(), InterruptedException(), InterruptedIOException(),
            AssertionError(), IllegalArgumentException())) {
            val gate = WatchSyncGate()
            val results = mutableListOf<SyncCoordinator.Result>()
            lateinit var worker: () -> Unit
            gate.run({ ready, _ -> ready { throw fault }; null }, { worker = it }, { results += it })
            try {
                assertSame(fault, assertThrows(fault.javaClass) { worker() })
                assertEquals(fault is InterruptedException || fault is InterruptedIOException,
                    Thread.currentThread().isInterrupted)
            } finally {
                Thread.interrupted()
            }
            assertFalse(results.single().ok)
            assertTrue(immediate(gate).ok)
        }
        checkSyncCancellation(SocketTimeoutException())
        assertFalse(Thread.currentThread().isInterrupted)
    }

    @Test fun deliveryFailureCannotStrandTheGate() {
        val gate = WatchSyncGate()
        assertThrows(AssertionError::class.java) {
            gate.run({ _, _ -> ok }, { it() }, { throw AssertionError() })
        }
        assertTrue(immediate(gate).ok)
    }

    @Test fun cancellationAfterNetworkDoesNotMarkUnconfirmedRow() {
        try {
            assertThrows(InterruptedException::class.java) {
                flushWatchQueue(HealthDb.Stored.INSERTED, { listOf(row) },
                    { Thread.currentThread().interrupt(); true }, { error("mark after interrupt") })
            }
        } finally {
            Thread.interrupted()
        }
    }
}
