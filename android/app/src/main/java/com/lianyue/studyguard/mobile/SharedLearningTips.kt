package com.lianyue.studyguard.mobile

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/** Only for existing optional learning invitations. Never wraps quota, sync or watch operations. */
internal object SharedLearningTips {
    const val RECEIPT = "sg_learning_receipt"
    private const val PIN = "paired_budget_v1"
    private val running = AtomicBoolean()
    @Volatile private var attemptedAt: Long? = null
    private val origin = Regex("""https?://([0-9]{1,3}(?:\.[0-9]{1,3}){3})(?::([1-9][0-9]{0,4}))?""")
    private val tokenPattern = Regex("""[A-Za-z0-9._~+/-]{16,256}={0,2}""")

    // Never send a bearer token to a newly discovered address, arbitrary DNS name or relay.
    internal fun validPair(base: String, pairedTarget: String?, token: String): Boolean {
        if (base != pairedTarget || !tokenPattern.matches(token)) return false
        val match = origin.matchEntire(base) ?: return false
        if ((match.groups[2]?.value?.toInt() ?: 80) > 65535) return false
        val parts = match.groupValues[1].split('.')
        if (parts.any { it.toInt() > 255 || it.toInt().toString() != it }) return false
        val (a, b) = parts.map { it.toInt() }
        return a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 100 && b in 64..127)
    }

    private fun settings(ctx: Context) = ctx.getSharedPreferences("sg_learning_budget", Context.MODE_PRIVATE)
    fun enabled(ctx: Context) = settings(ctx).contains(PIN)

    private fun fingerprint(ctx: Context, base: String, token: String): String? {
        if (!validPair(base, PhoneInsights.settings(ctx).getString("target", null), token)) return null
        return MessageDigest.getInstance("SHA-256").digest("$base\n$token".toByteArray()).joinToString("") { "%02x".format(it) }
    }

    fun setEnabled(ctx: Context, enable: Boolean): Boolean {
        val edit = settings(ctx).edit()
        if (enable) {
            val prefs = Prefs(ctx)
            val pin = fingerprint(ctx, prefs.pcLanUrl, prefs.pcToken) ?: return false
            edit.putString(PIN, pin)
        } else edit.remove(PIN)
        edit.apply()
        return true
    }

    // Positive responses deliberately match only the paired server's bounded wire format.
    private val reservation = Regex("""\{"ok":true,"status":"reserved","claimId":"([0-9a-f]{32})","ttlMs":15000\}""")
    internal fun claimId(body: String?) = body?.let { reservation.matchEntire(it)?.groupValues?.get(1) }

    internal fun exchange(
        now: () -> Long,
        allowed: () -> Boolean,
        post: (String, String) -> String?,
        notifyAndVerify: (String, () -> Boolean) -> Boolean,
    ): Boolean {
        if (!allowed()) return false
        val start = now()
        val requestId = UUID.randomUUID()
        val id = claimId(post("claim", """{"nudgeId":"learning_tip","requestId":"$requestId"}""")) ?: return false
        // Reserve at least five seconds of the 15 s server lease for the one acknowledgement.
        val fresh = { allowed() && now() - start in 0L until 10_000L }
        if (!fresh()) return false
        val nonce = UUID.randomUUID().toString()
        if (!notifyAndVerify(nonce, fresh) || !fresh()) return false
        return post("ack", """{"claimId":"$id","displayed":true}""") == """{"ok":true,"status":"channel_accepted"}"""
    }

    private fun post(base: String, token: String, action: String, json: String): String? {
        val conn = URL("$base/api/mobile/attention/$action").openConnection(Proxy.NO_PROXY) as HttpURLConnection
        return try {
            val bytes = json.toByteArray()
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.connectTimeout = 1800
            conn.readTimeout = 2000
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.outputStream.use { it.write(bytes) }
            if (conn.responseCode !in 200..299 || conn.contentType?.substringBefore(';')?.trim() != "application/json") return null
            conn.inputStream.use { stream ->
                val buffer = ByteArray(513)
                var size = 0
                val start = SystemClock.elapsedRealtime()
                while (size < buffer.size && SystemClock.elapsedRealtime() - start < 2500) {
                    val read = stream.read(buffer, size, buffer.size - size)
                    if (read < 0) return String(buffer, 0, size, Charsets.UTF_8)
                    size += read
                }
                null
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun channelReady(ctx: Context, nm: NotificationManager): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        val channel = nm.getNotificationChannel(HyperIslandHub.CHANNEL_JITAI) ?: return false
        return nm.areNotificationsEnabled() && channel.importance > NotificationManager.IMPORTANCE_NONE &&
            nm.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
    }

    internal fun learningBranch(shared: Boolean, late: Boolean, remaining: Double, threshold: Double): Boolean =
        !shared || (!late && remaining.isFinite() && threshold.isFinite() && remaining > maxOf(0.0, threshold))

    internal fun currentPolicy(initial: Long, latest: Long, now: Long): Boolean =
        initial > 0 && initial == latest && now - initial in 0L..60_000L

    internal fun matchesReceipt(id: Int, channel: String?, observed: String?, expected: String): Boolean =
        id == HyperIslandHub.NOTIF_JITAI_ID && channel == HyperIslandHub.CHANNEL_JITAI && observed == expected

    internal fun recentlyAttempted(now: Long, previous: Long?, cooldown: Long): Boolean =
        previous != null && now - previous in 0L until cooldown

    /** Do not block the worker's required sync or enqueue another notification on failure. */
    fun offer(ctx: Context, pkg: String, cooldown: Long, stillCurrent: () -> Boolean, publish: (String) -> Unit) {
        if (!running.compareAndSet(false, true)) return
        val started = SystemClock.elapsedRealtime()
        val prefs = Prefs(ctx)
        val policyAt = prefs.lastPolicySyncAt
        val base = prefs.pcLanUrl
        val token = prefs.pcToken
        thread(name = "StudyGuardTip") {
            try {
                if (recentlyAttempted(started, attemptedAt, cooldown)) return@thread
                val pin = fingerprint(ctx, base, token) ?: return@thread
                val nm = ctx.getSystemService(NotificationManager::class.java)
                HyperIslandHub.ensureChannels(ctx)
                fun allowed(): Boolean {
                    val hour = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY)
                    return hour in 5..22 && prefs.enabled && prefs.currentPkg == pkg && stillCurrent() &&
                        currentPolicy(policyAt, prefs.lastPolicySyncAt, System.currentTimeMillis()) &&
                        SystemClock.elapsedRealtime() - started in 0L until 10_000L &&
                        settings(ctx).getString(PIN, null) == pin && base == prefs.pcLanUrl && token == prefs.pcToken &&
                        PhoneInsights.settings(ctx).getString("target", null) == base &&
                        LocalNetworkGate.hasAccess(ctx) && LocalSessionStore.current(ctx) == null &&
                        !AppIntentStore.isStudyLeaseActive(ctx, pkg) && channelReady(ctx, nm)
                }
                exchange(SystemClock::elapsedRealtime, ::allowed, { action, json -> post(base, token, action, json) }) { nonce, fresh ->
                    if (!fresh()) return@exchange false
                    attemptedAt = SystemClock.elapsedRealtime()
                    publish(nonce)
                    // notify() is void. Match this specific post, never an older notification with the same id.
                    repeat(5) {
                        if (nm.activeNotifications.any {
                            matchesReceipt(it.id, it.notification.channelId, it.notification.extras.getString(RECEIPT), nonce)
                        }) return@exchange true
                        Thread.sleep(40)
                    }
                    false
                }
            } catch (_: IOException) {
                // No fallback, retry queue or raw request diagnostics. Let any reservation expire.
            } catch (_: SecurityException) {
                // Permission may be revoked during a request; never infer channel acceptance.
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            } finally {
                running.set(false)
            }
        }
    }
}
