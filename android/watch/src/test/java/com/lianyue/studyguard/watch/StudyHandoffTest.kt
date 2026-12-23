package com.lianyue.studyguard.watch

import org.junit.Assert.*
import org.junit.Test

class StudyHandoffTest {
    @Test fun rejectsExpiredInvalidAndFutureTimers() {
        assertTrue(watchTimerActive(100, 200, 100))
        assertFalse(watchTimerActive(100, 200, 200))
        assertFalse(watchTimerActive(100, 200, 99))
        assertFalse(watchTimerActive(0, 200, 100))
        assertFalse(watchTimerActive(200, 100, 150))
    }
}
