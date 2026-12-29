package com.lianyue.studyguard.watch

import org.junit.Assert.*
import org.junit.Test

class AuroraOrbTest {
    @Test fun resolvesWatchOrbModePrecedenceMatchingDesktop() {
        assertEquals(WatchOrbMode.IDLE, resolveWatchOrbMode(syncing = false, alert = false, rest = false, focusing = false))
        assertEquals(WatchOrbMode.FOCUS, resolveWatchOrbMode(syncing = false, alert = false, rest = false, focusing = true))
        assertEquals(WatchOrbMode.REST, resolveWatchOrbMode(syncing = false, alert = false, rest = true, focusing = true))
        assertEquals(WatchOrbMode.ALERT, resolveWatchOrbMode(syncing = false, alert = true, rest = true, focusing = true))
        assertEquals(WatchOrbMode.SYNCING, resolveWatchOrbMode(syncing = true, alert = true, rest = true, focusing = true))
    }

    @Test fun filamentHueAndColorStayBoundedAndRejectNonFiniteInputs() {
        val hue = filamentHue(-28f, 0.5, 1.25)
        assertTrue(hue in 0f..360f)
        val argb = hslToArgb(hue, 0.98f, 0.80f, 0.66f)
        assertTrue((argb ushr 24) in 160..175)

        try {
            filamentHue(Float.NaN, 0.0, 0.0)
            fail("expected IllegalArgumentException for NaN hueShift")
        } catch (_: IllegalArgumentException) {
            // expected
        }
        try {
            hslToArgb(Float.POSITIVE_INFINITY, 0.5f, 0.5f, 1f)
            fail("expected IllegalArgumentException for non-finite color")
        } catch (_: IllegalArgumentException) {
            // expected
        }
    }
}
