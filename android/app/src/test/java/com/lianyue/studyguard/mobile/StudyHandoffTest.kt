package com.lianyue.studyguard.mobile

import org.junit.Assert.*
import org.junit.Test

class StudyHandoffTest {
    @Test fun selectsStudyWithoutReplacingTimers() {
        val card = StudyCard("1", "title", "?", "", "30s", 4.0, false)
        val task = ActiveTaskHandoff(title = "task")
        val pack = StudyPackSnapshot(listOf(card), task, 1, true)
        assertEquals(StudyAction.REVIEW, pack.suggestion(false))
        assertEquals(StudyAction.ONGOING, pack.suggestion(true))
        val delayed = card.copy(artifactId = "2", isDelayedCheck = true)
        val weak = pack.copy(dueCards = listOf(card.copy(modeHint = "5m"), delayed))
        assertEquals(StudyAction.WEAK, weak.suggestion(false))
        assertEquals(delayed, weak.blindspots.first())
        assertEquals(StudyAction.ONGOING, weak.copy(activeTask = task.copy(pcFocusUntilMs = Long.MAX_VALUE)).suggestion(false))
        assertEquals(StudyAction.RESUME, pack.copy(dueCards = emptyList()).suggestion(false))
        assertEquals(StudyAction.CHOOSE, pack.copy(dueCards = emptyList(), activeTask = null).suggestion(false))
    }

    @Test fun includesPositiveDurationOnlyInHandoffPayload() {
        val focus = LanDirectClient.buildTaskHandoffFields("sync_focus", "复习", "p1", "复习", 10)
        assertEquals(10, focus["durationMin"])
        val blocker = LanDirectClient.buildTaskHandoffFields("report_blocker", "卡点", "", "", 0)
        assertFalse(blocker.containsKey("durationMin"))
    }
}
