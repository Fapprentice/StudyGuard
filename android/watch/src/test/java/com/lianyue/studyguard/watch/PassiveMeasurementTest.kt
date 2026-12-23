package com.lianyue.studyguard.watch

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class PassiveMeasurementTest {
    private val now = 1_800_000_000_987L

    @Test fun scheduledJobRemainsPassiveAtBothActivationGates() {
        // Static regression contract for Android framework entrypoints; never start a job or a sensor.
        val src = File("src/main/java/com/lianyue/studyguard/watch")
        val job = src.resolve("SyncJobService.kt").readText()
        val client = src.resolve("HealthClient.kt").readText()
        assertTrue(job.contains("SyncCoordinator.sync(this, measureHr = false, measureBp = false)"))
        assertFalse(job.contains("startMeasure"))
        assertTrue(client.replace("\r", "").contains("if (measureHr) {\n                call(2, \"startMeasure(HR)\""))
        assertTrue(client.replace("\r", "").contains("if (measureBp) {\n                call(2, \"startMeasure(BP)\""))
    }

    @Test fun passiveValuesHaveNoMeasurementTimesAndDisplayUnknownIndividually() {
        val sample = HealthSnapshot().apply {
            capturedAt = now
            recordTopic("hr", 74)
            recordTopic("spo2", 95)
            recordTopic("stress", 44)
            sleepHours = 6.5
        }
        val packet = sample.metricPacket()
        assertFalse(packet.containsKey("metricTimes"))
        val metrics = packet.getValue("metrics")
        assertEquals(false, metrics["measuredHr"])
        assertEquals(false, metrics["measuredBp"])
        val visible = setOf("hr", "spo2", "stress", "sleep")
        val status = WatchDisplayTime.status(visible, mapOf("capturedAt" to now), now)
        assertEquals(visible, status.marked)
        assertEquals("74*", status.show("hr", "74"))
        assertEquals("6.5h*", status.show("sleep", "6.5h"))
        assertTrue(status.legend.contains("时间未知"))
    }

    @Test fun cachedTimeMayFollowOnlyItsUnchangedValueNeverAnUntimedReplacement() {
        val prior = mapOf("hr" to now - 1000, "spo2" to now - 2000)
        val merged = WatchDisplayTime.merge(prior, setOf("hr", "stress"), mapOf("stress" to now - 10), now)
        assertEquals(mapOf("spo2" to now - 2000, "stress" to now - 10), merged)
        val ui = WatchDisplayTime.status(setOf("hr", "spo2", "stress"), merged, now)
        assertEquals(setOf("hr"), ui.marked)
        assertEquals("95%", ui.show("spo2", "95%"))
        assertEquals("—", ui.show("sleep", null))
    }

    @Test fun legacyFutureOrNonNumericTimesAreNeverShownAsMeasured() {
        val keys = setOf("hr", "stress", "spo2")
        for (bad in listOf(null, now.toString(), now / 1000, now + 1, 0L, now.toDouble())) {
            val ui = WatchDisplayTime.status(keys, keys.associateWith { bad }, now)
            assertEquals(keys, ui.marked)
        }
        assertEquals(keys, WatchDisplayTime.status(keys, emptyMap(), now).marked)
    }

    @Test fun mixedPacketLabelsKnownHeartRateAndUnknownSleepWithoutBorrowing() {
        val sample = HealthSnapshot().apply {
            capturedAt = now
            recordReport(1, 76, now - 4000, 0, now)
            sleepHours = 6.75
        }
        val packet = sample.metricPacket()
        val display = WatchDisplayTime.status(setOf("hr", "sleep"), packet.getValue("metricTimes"), now)
        assertEquals(setOf("sleep"), display.marked)
        assertEquals("76", display.show("hr", "76"))
        assertTrue(display.legend.contains("心率"))
        assertTrue(display.legend.contains("时间未知"))
    }
}
