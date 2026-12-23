package com.lianyue.studyguard.mobile

import org.junit.Assert.*
import org.junit.Test

class UsageDeltaTest {
    @Test fun splitPreservesUsage() {
        val row = UsageDelta("2026-12-16", "video", "Video", 14401, 3)
        val parts = row.lanRows()
        assertEquals(listOf(7200L, 7200L, 1L), parts.map { it.deltaSec })
        assertEquals(3, parts.sumOf { it.launches })
        assertThrows(IllegalArgumentException::class.java) { row.copy(deltaSec = -1).lanRows() }
    }
}
