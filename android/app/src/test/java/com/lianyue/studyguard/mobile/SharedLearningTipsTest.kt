package com.lianyue.studyguard.mobile

import java.io.IOException
import org.junit.Assert.*
import org.junit.Test

class SharedLearningTipsTest {
    private val id = "a".repeat(32)
    private val permit = """{"ok":true,"status":"reserved","claimId":"$id","ttlMs":15000}"""
    private val ack = """{"ok":true,"status":"channel_accepted"}"""
    private val token = "b".repeat(48)

    @Test fun pinnedPrivateIpAndSafeBearerOnly() {
        for (base in listOf("http://192.168.1.4:39100", "http://10.0.0.2", "https://172.31.0.2:444", "http://100.64.2.3")) {
            assertTrue(SharedLearningTips.validPair(base, base, token))
            assertFalse(SharedLearningTips.validPair(base, null, token))
            assertFalse(SharedLearningTips.validPair(base, "http://10.0.0.9", token))
            assertFalse(SharedLearningTips.validPair(base, base, ""))
            assertFalse(SharedLearningTips.validPair(base, base, token + "\r\nX: forged"))
        }
        for (addr in listOf("192.168.1.2@other.invalid", "192.168.1.2.example.invalid", "10.000.1.2",
            "10.1.1.256", "192.168.1.2:65536", "10.0.0.1/path", "10.0.0.1#title", "172.32.0.1",
            "100.128.0.2", "100.63.1.2", "example.invalid", "127.0.0.1", "8.8.8.8")) {
            assertFalse(SharedLearningTips.validPair("http://$addr", "http://$addr", token))
        }
    }

    @Test fun noNotificationOnRefusalMissingOrMalformedClaim() {
        for (reply in listOf(null, "", "{}", permit.replace("true", "false"), permit.replace("15000", "15001"),
            permit.replace("reserved", "denied"), permit.replace(id, id.uppercase()), permit + "{}",
            permit.replace("true", "\"true\""), permit.replace("true", "false,\"ok\":true"))) {
            var calls = 0
            assertFalse(SharedLearningTips.exchange({ 0L }, { true }, { action, _ ->
                assertEquals("claim", action)
                calls++
                reply
            }) { _, _ -> error("must not notify") })
            assertEquals(1, calls)
        }
    }

    @Test fun noRequestWithoutPermissionOrCurrentPairAndNoAckForUnknownDelivery() {
        var calls = 0
        assertFalse(SharedLearningTips.exchange({ 0L }, { false }, { _, _ -> error("no request") }) { _, _ -> error("no post") })
        assertFalse(SharedLearningTips.exchange({ 0L }, { true }, { action, _ ->
            assertEquals("claim", action)
            calls++
            permit
        }) { _, _ -> false })
        assertEquals(1, calls)
    }

    @Test fun staleLeaseOrOptOutCannotAuthorizeNotification() {
        for (end in listOf(-1L, 10_000L, 15_000L)) {
            var time = 0L
            assertFalse(SharedLearningTips.exchange({ time }, { true }, { _, _ ->
                time = end
                permit
            }) { _, _ -> error("stale") })
        }
        var allowed = true
        assertFalse(SharedLearningTips.exchange({ 10L }, { allowed }, { _, _ ->
            allowed = false
            permit
        }) { _, _ -> error("revoked") })
    }

    @Test fun expiryAfterSubmissionDoesNotAcknowledge() {
        var time = 0L
        assertFalse(SharedLearningTips.exchange({ time }, { true }, { action, _ ->
            assertEquals("claim", action)
            permit
        }) { _, stillFresh ->
            assertTrue(stillFresh())
            time = 10_000L
            true
        })
    }

    @Test fun oneAckAfterPositiveReceiptAndNoRetryOnUnknownAck() {
        for (reply in listOf(ack, null, "{}", """{"ok":true,"status":"failed"}""")) {
            val steps = mutableListOf<String>()
            val ok = SharedLearningTips.exchange({ 100L }, { true }, { action, body ->
                steps += action
                if (action == "claim") {
                    assertTrue(Regex("""\{"nudgeId":"learning_tip","requestId":"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"\}""").matches(body))
                    permit
                } else {
                    assertEquals("""{"claimId":"$id","displayed":true}""", body)
                    reply
                }
            }) { nonce, fresh ->
                assertTrue(fresh())
                assertNotEquals(id, nonce)
                steps += "active"
                true
            }
            assertEquals(reply == ack, ok)
            assertEquals(listOf("claim", "active", "ack"), steps)
        }
    }

    @Test fun offlineFailureCannotPublishOrRetry() {
        var calls = 0
        assertThrows(IOException::class.java) {
            SharedLearningTips.exchange({ 10L }, { true }, { _, _ ->
                calls++
                throw IOException("synthetic offline")
            }) { _, _ -> error("must not publish") }
        }
        assertEquals(1, calls)
        assertTrue(SharedLearningTips.recentlyAttempted(125L, 100L, 30L))
        assertFalse(SharedLearningTips.recentlyAttempted(130L, 100L, 30L))
        assertFalse(SharedLearningTips.recentlyAttempted(125L, null, 30L))
    }

    @Test fun legacyPriorityUnchangedAndSharedLearningNeverPreemptsBudgetOrRest() {
        assertTrue(SharedLearningTips.learningBranch(false, true, 0.0, 15.0))
        assertTrue(SharedLearningTips.learningBranch(true, false, 16.0, 15.0))
        assertFalse(SharedLearningTips.learningBranch(true, true, 16.0, 15.0))
        for (left in listOf(-1.0, 0.0, 15.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertFalse(SharedLearningTips.learningBranch(true, false, left, 15.0))
        }
    }

    @Test fun changedFutureMissingAndStalePoliciesHold() {
        assertTrue(SharedLearningTips.currentPolicy(100, 100, 60100))
        assertFalse(SharedLearningTips.currentPolicy(100, 100, 60101))
        assertFalse(SharedLearningTips.currentPolicy(100, 101, 101))
        assertFalse(SharedLearningTips.currentPolicy(100, 100, 99))
        assertFalse(SharedLearningTips.currentPolicy(0, 0, 1))
    }

    @Test fun oldNotificationWithSameIdIsNotAnAcknowledgement() {
        val channel = HyperIslandHub.CHANNEL_JITAI
        val id = HyperIslandHub.NOTIF_JITAI_ID
        assertTrue(SharedLearningTips.matchesReceipt(id, channel, "new", "new"))
        assertFalse(SharedLearningTips.matchesReceipt(id, channel, "old", "new"))
        assertFalse(SharedLearningTips.matchesReceipt(id, channel, null, "new"))
        assertFalse(SharedLearningTips.matchesReceipt(id + 1, channel, "new", "new"))
        assertFalse(SharedLearningTips.matchesReceipt(id, "other", "new", "new"))
    }
}
