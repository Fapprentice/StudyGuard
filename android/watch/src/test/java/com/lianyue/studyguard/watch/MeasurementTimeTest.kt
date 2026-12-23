package com.lianyue.studyguard.watch

import org.junit.Assert.*
import org.junit.Test
import java.time.OffsetDateTime

class MeasurementTimeTest {
    private val capture = 1_800_000_000_987L
    private fun fresh() = HealthSnapshot().apply { capturedAt = capture }

    @Test fun activeMeasurementsHaveIndependentNumericTimesAndNoBatchTime() {
        val snapshot = fresh()
        val keys = mapOf(1 to "hr", 2 to "spo2", 3 to "stress", 5 to "bp")
        for (type in keys.keys) snapshot.recordReport(type, 80 + type, capture - type, 0, capture)
        val packet = snapshot.metricPacket()
        val metrics = packet.getValue("metrics")
        val times = packet.getValue("metricTimes")
        assertEquals(keys.values.toSet(), times.keys)
        for ((type, key) in keys) {
            assertEquals(capture - type, times[key])
            assertTrue(times[key] is Long)
            if (key != "bp") assertEquals(80 + type, metrics[key])
        }
        assertEquals(mapOf("available" to true, "systolic" to 85), metrics["bp"])
        assertEquals("watch", metrics["source"])
        assertEquals(true, metrics["measuredHr"])
        assertEquals(true, metrics["measuredBp"])
        assertEquals(capture, OffsetDateTime.parse(SyncCoordinator.isoTime(capture)).toInstant().toEpochMilli())
    }

    @Test fun equalOrDifferentUntimedTopicsInvalidateOnlyTheirOwnMeasurement() {
        val snapshot = fresh()
        for (type in 1..3) snapshot.recordReport(type, 80, capture - type, 0, capture)
        val before = snapshot.metricPacket()
        snapshot.recordTopic("hr", 80)
        snapshot.recordTopic("stress", 55)
        val after = snapshot.metricPacket()
        assertEquals(mapOf("spo2" to capture - 2), after["metricTimes"])
        assertEquals(55, after["metrics"]?.get("stress"))
        assertEquals(80, before["metrics"]?.get("stress"))
        assertEquals(3, before["metricTimes"]?.size)
        snapshot.recordTopic("spo2", 91)
        assertFalse(snapshot.metricPacket().containsKey("metricTimes"))
    }

    @Test fun invalidTimesOrStatusesAreNotCoercedOrPromoted() {
        for (ts in listOf(0L, -1L, capture / 1000L, capture * 1000, capture + 1, Long.MAX_VALUE)) {
            val snapshot = fresh()
            snapshot.recordReport(1, 70, capture - 2, 0, capture)
            snapshot.recordReport(1, 71, ts, 0, capture)
            val packet = snapshot.metricPacket()
            assertFalse(packet.containsKey("metricTimes"))
            assertEquals(71, packet["metrics"]?.get("hr"))
        }
        val snapshot = fresh()
        snapshot.recordReport(1, 70, capture - 1, 1, capture)
        snapshot.recordReport(2, 88, capture - 1, 0, capture - 5)
        snapshot.recordReport(3, 44, capture + 1, 0, capture + 2)
        snapshot.recordReport(5, 0, capture - 1, 0, capture)
        assertFalse(snapshot.metricPacket().containsKey("metricTimes"))
    }

    @Test fun subscriptionAndSleepOnlyPacketNeverBorrowsCaptureTime() {
        val snapshot = fresh()
        snapshot.recordTopic("hr", 65)
        snapshot.sleepHours = 6.5
        snapshot.sleepScore = 80
        val packet = snapshot.metricPacket()
        assertEquals(setOf("metrics"), packet.keys)
        assertEquals(mapOf("hours" to 6.5, "score" to 80), packet["metrics"]?.get("sleep"))
        assertEquals(false, packet["metrics"]?.get("measuredHr"))
        assertTrue(snapshot.hasAny())
    }

    @Test fun skinEventUsesItsBootTimeNotTheCallbackOrPacketTime() {
        val start = SensorClock(1_000_000_000, capture - 3000, 1_000_000_000)
        val received = SensorClock(3_000_000_000, capture - 1000, 3_000_000_000)
        val snapshot = fresh()
        snapshot.recordSkin(32.5, 1_500_000_000, start, received)
        val packet = snapshot.metricPacket()
        assertEquals(32.5, packet["metrics"]?.get("skinTempC"))
        assertEquals(capture - 2500, packet["metricTimes"]?.get("skinTempC"))
        snapshot.recordSkin(0.0, 1_500_000_000, start, received)
        assertFalse(snapshot.metricPacket().containsKey("metricTimes"))
        assertFalse(snapshot.metricPacket().getValue("metrics").containsKey("skinTempC"))
    }

    @Test fun cachedOutOfOrderDriftingAndDelayedSensorEventsRemainUntimed() {
        val start = SensorClock(1_000_000_000, capture - 3000, 1_000_000_000)
        val received = SensorClock(3_000_000_000, capture - 1000, 3_000_000_000)
        for (event in listOf(0L, 999_999_999L, 3_000_000_001L, Long.MAX_VALUE)) {
            assertNull(start.eventEpochMs(event, received))
        }
        assertNull(start.eventEpochMs(2_000_000_000, received.copy(epochMs = capture)))
        assertNull(start.eventEpochMs(2_000_000_000, received.copy(afterNs = 3_020_000_000)))
        assertNull(start.eventEpochMs(2_000_000_000, SensorClock(9_000_000_000, capture + 5000, 9_000_000_000)))
        val snapshot = fresh()
        snapshot.recordSkin(32.0, 2_000_000_000, start, received)
        snapshot.recordSkin(32.5, 0, start, received)
        assertFalse(snapshot.metricPacket().containsKey("metricTimes"))
        assertEquals(32.5, snapshot.metricPacket()["metrics"]?.get("skinTempC"))
    }
}
