package com.lianyue.studyguard.mobile

import android.content.Context
import android.net.Uri
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

data class JitaiPolicy(
    val epoch: Int = 1,
    val remainMin: Double = 999.0,
    val paused: Boolean = false,
    val warnThresholdMin: Double = 15.0,
    val vitalState: String = "unavailable",
    val sleepHours: Double? = null,
    val pcFocusActive: Boolean = false,
    val pcFocusTitle: String = "",
    val todayStudyMin: Int = 0,
    val todayQuestsDone: Int = 0,
    val todayQuestsTotal: Int = 0,
    val recommendedIntervention: String = "",
    val interventionAllowed: Boolean = true,
    val gentleOverride: Boolean = false,
    val contracts: List<Pair<String, String>> = emptyList(),
    val entertainPackages: Set<String> = DEFAULT_ENTERTAIN_PKGS,
    val dualUsePackages: Set<String> = DEFAULT_DUAL_USE_PKGS,
    val multipliers: Map<String, Double> = DEFAULT_MULTIPLIERS,
) {
    companion object {
        val DEFAULT_ENTERTAIN_PKGS = setOf(
            "com.ss.android.ugc.aweme",
            "com.smile.gifmaker",
            "tv.danmaku.bili",
            "com.xingin.xhs",
            "com.tencent.tmgp.sgame",
            "com.tencent.tmgp.pubgmhd",
            "com.miHoYo.Yuanshen",
        )
        val DEFAULT_DUAL_USE_PKGS = setOf(
            "tv.danmaku.bili",
            "com.google.android.youtube",
            "com.xingin.xhs",
            "com.zhihu.android",
        )
        val DEFAULT_MULTIPLIERS = mapOf(
            "study" to 0.0,
            "video" to 2.0,
            "game" to 3.0,
            "entertainment" to 1.0,
        )
    }
}

data class LanFlushResult(
    val ok: Boolean,
    val flushedBatches: Int,
    val flushedRows: Int,
    val pendingBatches: Int,
    val remainMin: Double? = null,
    val epoch: Int = 0,
    val error: String = "",
)

data class QuotaEstimate(
    val confirmedRemainMin: Double?,
    val estimatedRemainMin: Double?,
    val pendingBatches: Int,
    val pendingEstimatedMin: Double,
    val confirmedAt: Long,
)

data class ActiveTaskHandoff(
    val projectId: String = "",
    val title: String = "",
    val milestoneTitle: String = "",
    val milestoneProgress: String = "",
    val lastProgress: String = "",
    val currentBlocker: String = "",
    val nextConcreteStep: String = "",
    val pcFocusUntilMs: Long = 0,
) {
    val pcFocusRunning get() = pcFocusUntilMs > System.currentTimeMillis()
}

data class StudyPackSnapshot(
    val dueCards: List<StudyCard>,
    val activeTask: ActiveTaskHandoff?,
    val estimatedMin: Int,
    val offlineCached: Boolean,
) {
    val blindspots get() = dueCards.filter { it.isDelayedCheck || it.modeHint == "5m" }
        .sortedByDescending { it.isDelayedCheck }

    fun suggestion(localActive: Boolean): StudyAction = when {
        localActive || activeTask?.pcFocusRunning == true -> StudyAction.ONGOING
        blindspots.isNotEmpty() -> StudyAction.WEAK
        dueCards.isNotEmpty() -> StudyAction.REVIEW
        activeTask != null -> StudyAction.RESUME
        else -> StudyAction.CHOOSE
    }
}

enum class StudyAction(val label: String) {
    ONGOING("计时中 · 更多方式"), WEAK("🎯 优先补弱"), REVIEW("🧠 开始复习"),
    RESUME("🚀 接续 10 分钟"), CHOOSE("🧠 碎片学习")
}

object LanDirectClient {
    private const val TAG = "StudyGuardLan"
    fun isAllowedPrivateHost(rawHost: String): Boolean {
        val host = rawHost.trim().lowercase()
        if (host.isBlank()) return false
        if (host == "localhost" || host == "::1" || host == "127.0.0.1") return true
        if (host.startsWith("10.") || host.startsWith("192.168.")) return true
        if (host.startsWith("172.") && host.substringAfter("172.").substringBefore('.').toIntOrNull() in 16..31) return true
        // 放行 Tailscale / WireGuard CGNAT 私人内网段（100.64.0.0/10）及 MagicDNS (*.ts.net)
        if (host.startsWith("100.") && host.substringAfter("100.").substringBefore('.').toIntOrNull() in 64..127) return true
        if (host.endsWith(".ts.net") && !host.startsWith(".")) return true
        return false
    }

    fun applyPairUri(context: Context, rawUri: String): Boolean {
        val text = rawUri.trim()
        val uri = try { Uri.parse(text) } catch (_: Exception) { return false }
        if (uri.scheme != "studyguard" || uri.host != "pair") return false
        val lanUrl = uri.getQueryParameter("lanUrl")?.trim()?.trimEnd('/') ?: ""
        val pairToken = uri.getQueryParameter("pairToken")?.trim() ?: ""
        if (lanUrl.isBlank() || pairToken.isBlank()) return false
        val target = try { Uri.parse(lanUrl) } catch (_: Exception) { return false }
        val host = target.host?.lowercase() ?: return false
        val allowedScheme = target.scheme == "http" || target.scheme == "https"
        if (!allowedScheme || target.userInfo != null || target.query != null || target.fragment != null ||
            (target.port != -1 && target.port !in 1..65535) || !isAllowedPrivateHost(host)) return false
        val token = try {
            val conn = (URL("$lanUrl/api/mobile/complete-pair").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 3500
                readTimeout = 4000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            conn.outputStream.use { it.write(JSONObject().put("pairToken", pairToken).toString().toByteArray(Charsets.UTF_8)) }
            if (conn.responseCode !in 200..299) return false
            JSONObject(conn.inputStream.bufferedReader().use { it.readText() }).optString("token", "")
        } catch (_: Exception) { return false }
        if (token.isBlank()) return false
        val prefs = Prefs(context)
        PhoneInsights.settings(context).edit().clear().putString("key", uri.getQueryParameter("insightKey"))
            .putString("target", lanUrl).putString("id", pairToken).apply()
        prefs.pcLanUrl = lanUrl
        prefs.pcToken = token
        prefs.enabled = true
        return true
    }

    private fun parsePolicy(json: JSONObject): JitaiPolicy {
        val contracts = mutableListOf<Pair<String, String>>()
        val arr = json.optJSONArray("contracts") ?: JSONArray()
        for (i in 0 until arr.length()) {
            val c = arr.optJSONObject(i) ?: continue
            val t = c.optString("trigger", "")
            val a = c.optString("action", "")
            if (t.isNotBlank() || a.isNotBlank()) contracts.add(t to a)
        }
        val pkgs = mutableSetOf<String>()
        val parr = json.optJSONArray("entertainPackages")
        if (parr != null) {
            for (i in 0 until parr.length()) {
                val p = parr.optString(i, "").trim()
                if (p.isNotBlank()) pkgs.add(p)
            }
        }
        val mults = JitaiPolicy.DEFAULT_MULTIPLIERS.toMutableMap()
        val mobj = json.optJSONObject("multipliers")
        if (mobj != null) {
            for (k in mobj.keys()) {
                val v = mobj.optDouble(k, Double.NaN)
                if (!v.isNaN() && v >= 0.0) mults[k] = v
            }
        }
        val dualPkgs = mutableSetOf<String>()
        val darr = json.optJSONArray("dualUsePackages")
        if (darr != null) {
            for (i in 0 until darr.length()) {
                val p = darr.optString(i, "").trim()
                if (p.isNotBlank()) dualPkgs.add(p)
            }
        }
        val sleepVal = if (json.has("sleepHours") && !json.isNull("sleepHours")) {
            json.optDouble("sleepHours", Double.NaN).takeIf { !it.isNaN() && it > 0.0 }
        } else null
        return JitaiPolicy(
            epoch = json.optInt("epoch", 1).coerceAtLeast(1),
            remainMin = json.optDouble("remainMin", 999.0),
            paused = json.optBoolean("paused", false),
            warnThresholdMin = json.optDouble("warnThresholdMin", 15.0),
            vitalState = json.optString("vitalState", "unavailable"),
            sleepHours = sleepVal,
            pcFocusActive = json.optBoolean("pcFocusActive", false),
            pcFocusTitle = json.optString("pcFocusTitle", ""),
            todayStudyMin = json.optInt("todayStudyMin", 0),
            todayQuestsDone = json.optInt("todayQuestsDone", 0),
            todayQuestsTotal = json.optInt("todayQuestsTotal", 0),
            recommendedIntervention = json.optString("recommendedIntervention", ""),
            interventionAllowed = json.optBoolean("interventionAllowed", true),
            gentleOverride = json.optBoolean("gentleOverride", false),
            contracts = contracts,
            entertainPackages = if (pkgs.isNotEmpty()) pkgs else JitaiPolicy.DEFAULT_ENTERTAIN_PKGS,
            dualUsePackages = if (dualPkgs.isNotEmpty()) dualPkgs else JitaiPolicy.DEFAULT_DUAL_USE_PKGS,
            multipliers = mults,
        )
    }

    fun cachedPolicy(context: Context): JitaiPolicy? {
        val raw = Prefs(context).cachedPolicyJson
        if (raw.isBlank()) return null
        return try {
            parsePolicy(JSONObject(raw))
        } catch (e: Exception) {
            Log.w(TAG, "Failed to parse cached JITAI policy", e)
            null
        }
    }

    fun quotaEstimate(context: Context): QuotaEstimate {
        val prefs = Prefs(context)
        val db = UsageDb(context)
        val pendingBatches = db.pendingLanUsageCount()
        val pendingSec = db.pendingEstimatedChargeSec()
        val pendingMin = Math.round((pendingSec / 60.0) * 10.0) / 10.0
        val confirmed = prefs.lastConfirmedRemainMin.takeIf { it >= 0.0 }
        val estimated = confirmed?.let { (it - pendingMin).coerceAtLeast(0.0) }
        return QuotaEstimate(
            confirmedRemainMin = confirmed,
            estimatedRemainMin = estimated,
            pendingBatches = pendingBatches,
            pendingEstimatedMin = pendingMin,
            confirmedAt = prefs.lastConfirmedAt,
        )
    }

    fun fetchPolicy(context: Context): JitaiPolicy? {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank()) return null
        if (!LocalNetworkGate.hasAccess(context)) {
            prefs.lastSyncError = "缺少局域网权限，使用本地缓存策略"
            return cachedPolicy(context)
        }

        return try {
            val conn = (URL("$base/api/mobile/jitai-policy").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 3500
                readTimeout = 4000
                setRequestProperty("Authorization", "Bearer $token")
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                prefs.lastSyncError = "策略拉取失败 HTTP $code"
                Log.w(TAG, "fetchPolicy HTTP $code")
                return cachedPolicy(context)
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            val policy = parsePolicy(json)
            val now = System.currentTimeMillis()
            prefs.cachedPolicyJson = body
            prefs.lastPolicySyncAt = now
            if (policy.epoch > 0) {
                if (prefs.pcLedgerEpoch > 0 && policy.epoch > prefs.pcLedgerEpoch) {
                    UsageDb(context).dropStaleLanUsageBatches(policy.epoch)
                }
                prefs.pcLedgerEpoch = policy.epoch
            }
            prefs.lastConfirmedRemainMin = policy.remainMin
            prefs.lastConfirmedAt = now
            val est = quotaEstimate(context)
            QuotaWidgetProvider.updateAll(context, (est.estimatedRemainMin ?: policy.remainMin).toInt())
            policy
        } catch (e: Exception) {
            prefs.lastSyncError = "策略拉取异常：${e.message ?: e.javaClass.simpleName}"
            Log.w(TAG, "fetchPolicy failed", e)
            cachedPolicy(context)
        }
    }

    private fun estimateChargeSec(deltas: List<UsageDelta>, policy: JitaiPolicy?): Long {
        val entertain = policy?.entertainPackages ?: JitaiPolicy.DEFAULT_ENTERTAIN_PKGS
        val mults = policy?.multipliers ?: JitaiPolicy.DEFAULT_MULTIPLIERS
        val videoMult = mults["video"] ?: 2.0
        val gameMult = mults["game"] ?: 3.0
        var total = 0L
        for (d in deltas) {
            if (d.deltaSec <= 0L) continue
            val mult = when {
                d.pkg.startsWith("com.tencent.tmgp.") || d.pkg.startsWith("com.miHoYo.") ||
                    d.pkg.startsWith("com.supercell.") || d.pkg == "com.roblox.client" -> gameMult
                entertain.contains(d.pkg) -> videoMult
                else -> 0.0
            }
            if (mult > 0.0) total += Math.round(d.deltaSec * mult)
        }
        return total
    }

    fun enqueueUsageDeltas(context: Context, deltas: List<UsageDelta>, db: UsageDb): Int {
        val valid = deltas.flatMap { require(it.pkg.isNotBlank()); it.lanRows() }
        if (valid.isEmpty()) return 0
        val prefs = Prefs(context)
        val policy = cachedPolicy(context)
        val epoch = prefs.pcLedgerEpoch
        var batches = 0
        for (chunk in valid.chunked(100)) {
            val batchId = UUID.randomUUID().toString()
            val rows = JSONArray()
            for (d in chunk) {
                rows.put(JSONObject().apply {
                    put("day", d.day)
                    put("pkg", d.pkg)
                    put("label", d.label)
                    put("deltaSec", d.deltaSec)
                    put("launches", d.launches)
                })
            }
            val payload = JSONObject().apply {
                put("deviceId", prefs.deviceId)
                put("batchId", batchId)
                if (epoch > 0) put("epoch", epoch)
                put("rows", rows)
            }.toString()
            val estSec = estimateChargeSec(chunk, policy)
            db.enqueueLanUsageBatch(batchId, epoch, payload, estSec)
            batches += 1
        }
        return batches
    }

    @Synchronized
    fun flushLanUsageOutbox(context: Context): LanFlushResult {
        val prefs = Prefs(context)
        val db = UsageDb(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        val pendingBefore = db.pendingLanUsageCount()
        if (pendingBefore == 0) {
            return LanFlushResult(ok = true, flushedBatches = 0, flushedRows = 0, pendingBatches = 0, epoch = prefs.pcLedgerEpoch)
        }
        if (base.isBlank() || token.isBlank()) {
            val err = "未配对 PC 局域网，${pendingBefore} 批用量已暂存离线队列"
            prefs.lastSyncError = err
            return LanFlushResult(ok = false, flushedBatches = 0, flushedRows = 0, pendingBatches = pendingBefore, error = err)
        }
        if (!LocalNetworkGate.hasAccess(context)) {
            val err = "缺少局域网权限，${pendingBefore} 批用量已暂存离线队列"
            prefs.lastSyncError = err
            return LanFlushResult(ok = false, flushedBatches = 0, flushedRows = 0, pendingBatches = pendingBefore, error = err)
        }

        val batches = db.listPendingLanUsageBatches(20)
        var flushedBatches = 0
        var flushedRows = 0
        var lastRemain: Double? = null
        var lastEpoch = prefs.pcLedgerEpoch
        var lastError = ""

        for (batch in batches) {
            try {
                val conn = (URL("$base/api/mobile/lan-sync").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 3500
                    readTimeout = 5000
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    setRequestProperty("Authorization", "Bearer $token")
                }
                conn.outputStream.use { it.write(batch.payload.toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
                val json = try { JSONObject(body) } catch (e: Exception) {
                    Log.w(TAG, "lan-sync non-JSON response HTTP $code", e)
                    JSONObject()
                }
                if (code in 200..299 && json.optBoolean("ok", false)) {
                    val serverEpoch = json.optInt("epoch", json.optInt("currentEpoch", 0))
                    if (serverEpoch > 0) {
                        lastEpoch = serverEpoch
                        prefs.pcLedgerEpoch = serverEpoch
                    }
                    if (json.optBoolean("staleEpoch", false)) {
                        db.markLanUsageBatchSent(batch.batchId)
                        if (serverEpoch > 0) db.dropStaleLanUsageBatches(serverEpoch)
                        Log.i(TAG, "Dropped stale epoch LAN batch=${batch.batchId} -> epoch=$serverEpoch")
                        flushedBatches += 1
                        continue
                    }
                    db.markLanUsageBatchSent(batch.batchId)
                    flushedBatches += 1
                    flushedRows += json.optInt("acceptedRows", 1)
                    if (json.has("remainMin")) {
                        val rem = json.optDouble("remainMin", -1.0)
                        if (rem >= 0.0) {
                            lastRemain = rem
                            val now = System.currentTimeMillis()
                            prefs.lastConfirmedRemainMin = rem
                            prefs.lastConfirmedAt = now
                            prefs.lastSyncAt = now
                        }
                    }
                    prefs.lastSyncError = ""
                } else {
                    lastError = json.optString("error", json.optString("msg", "HTTP $code"))
                    db.markLanUsageBatchFailed(batch.batchId, lastError)
                    prefs.lastSyncError = "局域网同步失败：$lastError"
                    Log.w(TAG, "lan-sync failed batch=${batch.batchId} code=$code err=$lastError")
                    break
                }
            } catch (e: Exception) {
                lastError = e.message ?: e.javaClass.simpleName
                db.markLanUsageBatchFailed(batch.batchId, lastError)
                prefs.lastSyncError = "局域网同步异常：$lastError"
                Log.w(TAG, "lan-sync exception batch=${batch.batchId}", e)
                break
            }
        }

        val remaining = db.pendingLanUsageCount()
        val est = quotaEstimate(context)
        val widgetMin = est.estimatedRemainMin ?: lastRemain
        if (widgetMin != null) {
            QuotaWidgetProvider.updateAll(context, widgetMin.toInt())
        }
        return LanFlushResult(
            ok = lastError.isBlank(),
            flushedBatches = flushedBatches,
            flushedRows = flushedRows,
            pendingBatches = remaining,
            remainMin = lastRemain,
            epoch = lastEpoch,
            error = lastError,
        )
    }

    fun uploadVisionNote(context: Context, imageDataUrl: String, hint: String = "", enqueueOnFail: Boolean = true): Boolean {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (imageDataUrl.isBlank()) return false

        val payloadObj = JSONObject().apply {
            put("imageDataUrl", imageDataUrl)
            put("hint", hint)
            put("folder", "手机拍照摘录")
        }
        if (base.isBlank() || token.isBlank()) {
            if (enqueueOnFail) UsageDb(context).enqueuePendingAction("vision_note", payloadObj.toString())
            return false
        }
        val ok = try {
            val conn = (URL("$base/api/ai/vision-note").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 5000
                readTimeout = 60000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payloadObj.toString().toByteArray(Charsets.UTF_8)) }
            conn.responseCode in 200..299
        } catch (_: Exception) {
            false
        }
        if (!ok && enqueueOnFail) {
            UsageDb(context).enqueuePendingAction("vision_note", payloadObj.toString())
        }
        return ok
    }

    fun sendEvolutionExperience(context: Context, response: String, note: String = "", enqueueOnFail: Boolean = true): Boolean {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (response.isBlank()) return false

        val payloadObj = JSONObject().apply {
            put("response", response)
            put("note", note)
        }
        if (base.isBlank() || token.isBlank()) {
            if (enqueueOnFail) UsageDb(context).enqueuePendingAction("evolution_experience", payloadObj.toString())
            return false
        }
        val ok = try {
            val conn = (URL("$base/api/evolution/experience").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 3500
                readTimeout = 4000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payloadObj.toString().toByteArray(Charsets.UTF_8)) }
            conn.responseCode in 200..299
        } catch (_: Exception) {
            false
        }
        if (!ok && enqueueOnFail) {
            UsageDb(context).enqueuePendingAction("evolution_experience", payloadObj.toString())
        }
        return ok
    }

    fun sendMobileVoiceNote(
        context: Context,
        audioBase64: String = "",
        mimeType: String = "audio/mp4",
        text: String = "",
        enqueueOnFail: Boolean = true,
    ): Pair<Boolean, String> {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (audioBase64.isBlank() && text.isBlank()) return false to "内容为空"

        val payloadObj = JSONObject().apply {
            if (audioBase64.isNotBlank()) {
                put("audioBase64", audioBase64)
                put("mimeType", mimeType)
                put("filename", "mobile-voice.m4a")
            }
            if (text.isNotBlank()) put("text", text)
        }
        if (base.isBlank() || token.isBlank()) {
            if (enqueueOnFail) {
                UsageDb(context).enqueuePendingAction("mobile_voice_note", payloadObj.toString())
                return false to "当前未连接 PC，已暂存本地离线队列（连网自动同步）"
            }
            return false to "未配对 PC 局域网"
        }

        return try {
            val conn = (URL("$base/api/ai/mobile-voice-note").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 5000
                readTimeout = 35000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payloadObj.toString().toByteArray(Charsets.UTF_8)) }
            val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
            val json = try { JSONObject(body) } catch (_: Exception) { JSONObject() }
            if (conn.responseCode in 200..299 && json.optBoolean("ok", true)) {
                val recognized = json.optString("text", text)
                val lc = json.optJSONObject("lifeContext")
                val hint = if (lc != null) "（已识别生活事件：${lc.optString("label", "")}）" else ""
                true to "${recognized.take(40)}$hint"
            } else {
                if (enqueueOnFail && conn.responseCode >= 500) {
                    UsageDb(context).enqueuePendingAction("mobile_voice_note", payloadObj.toString())
                }
                false to json.optString("error", "HTTP ${conn.responseCode}")
            }
        } catch (e: Exception) {
            if (enqueueOnFail) {
                UsageDb(context).enqueuePendingAction("mobile_voice_note", payloadObj.toString())
                false to "已暂存离线队列，回连 PC 自动同步"
            } else {
                false to (e.message ?: "网络异常")
            }
        }
    }

    fun fetchFeynmanCandidate(context: Context): JSONObject? {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        val db = UsageDb(context)

        if (base.isNotBlank() && token.isNotBlank()) {
            try {
                val conn = (URL("$base/api/ai/feynman/unlock-candidate").openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 5000
                    readTimeout = 45000
                    setRequestProperty("Authorization", "Bearer $token")
                }
                if (conn.responseCode in 200..299) {
                    val body = conn.inputStream.bufferedReader().use { it.readText() }
                    val json = JSONObject(body)
                    if (json.optBoolean("ok", false)) {
                        val cand = json.optJSONObject("candidate") ?: json
                        val id = cand.optString("id", cand.optString("artifactId", ""))
                        val title = cand.optString("questTitle", cand.optString("title", "碎片费曼复习"))
                        val q = json.optString("question", cand.optString("quizQuestion", ""))
                        if (q.isNotBlank()) db.cacheFeynmanCandidate(id, title, q)
                        return json
                    }
                }
            } catch (_: Exception) {
                // fallback to offline cache below
            }
        }
        val cached = db.getCachedFeynmanCandidate() ?: return null
        return JSONObject().apply {
            put("ok", true)
            put("offlineCached", true)
            put("question", cached.question)
            put("candidate", JSONObject().apply {
                put("id", cached.artifactId)
                put("questTitle", "${cached.title}（离线缓存）")
                put("quizQuestion", cached.question)
            })
        }
    }

    fun submitFeynmanUnlock(
        context: Context,
        artifactId: String,
        question: String,
        answer: String,
        enqueueOnFail: Boolean = true,
    ): Pair<Boolean, String> {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        val payloadObj = JSONObject().apply {
            put("artifactId", artifactId)
            put("question", question)
            put("answer", answer)
            put("userAnswer", answer)
        }
        if (base.isBlank() || token.isBlank()) {
            if (enqueueOnFail) {
                UsageDb(context).enqueuePendingAction("feynman_unlock", payloadObj.toString())
                return false to "当前离线，费曼答卷已入队，连回 PC 自动结算"
            }
            return false to "未配对 PC 局域网"
        }

        return try {
            val conn = (URL("$base/api/ai/feynman/unlock").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 5000
                readTimeout = 45000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payloadObj.toString().toByteArray(Charsets.UTF_8)) }
            val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
            val json = try { JSONObject(body) } catch (_: Exception) { JSONObject() }
            val gradeObj = json.optJSONObject("grade")
            val gradeFeedback = gradeObj?.optString("feedback", "")?.trim().orEmpty()
            val score = gradeObj?.optInt("score", -1) ?: -1
            val unlocked = json.optInt("unlockedMin", 10)
            if (conn.responseCode in 200..299 && json.optBoolean("passed", false)) {
                val scoreTag = if (score >= 0) "（${score}分）" else ""
                val msg = if (gradeFeedback.isNotBlank()) "通关$scoreTag +${unlocked}分钟：$gradeFeedback" else "费曼验收通过$scoreTag，已解锁 +${unlocked} 分钟自由时间！"
                true to msg
            } else {
                val err = gradeFeedback.ifBlank { json.optString("feedback", json.optString("error", "暂未通过，请补充核心概念")) }
                false to err
            }
        } catch (e: Exception) {
            if (enqueueOnFail) {
                UsageDb(context).enqueuePendingAction("feynman_unlock", payloadObj.toString())
                false to "已暂存离线队列，回连 PC 自动验收"
            } else {
                false to (e.message ?: "网络异常")
            }
        }
    }

    fun pushHealthSnapshot(
        context: Context,
        heartRate: Double? = null,
        sleepHours: Double? = null,
        steps: Long? = null,
        subjectiveFatigue: Int? = null,
    ): Boolean {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank() || !LocalNetworkGate.hasAccess(context)) return false
        if (heartRate == null && sleepHours == null && steps == null && subjectiveFatigue == null) return false

        return try {
            val payload = JSONObject().apply {
                if (heartRate != null) put("heartRate", heartRate)
                if (sleepHours != null) put("sleepHours", sleepHours)
                if (steps != null) put("steps", steps)
                if (subjectiveFatigue != null) put("subjectiveFatigue", subjectiveFatigue.coerceIn(1, 5))
            }.toString()
            val conn = (URL("$base/api/mobile/health-sync").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 3500
                readTimeout = 5000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            conn.responseCode in 200..299
        } catch (_: Exception) {
            false
        }
    }

    private fun parseActiveTask(obj: JSONObject?): ActiveTaskHandoff? {
        if (obj == null) return null
        val title = obj.optString("title", "").trim()
        val nextStep = obj.optString("nextConcreteStep", "").trim()
        if (title.isBlank() && nextStep.isBlank()) return null
        val sess = obj.optJSONObject("activeSession")
        return ActiveTaskHandoff(
            projectId = obj.optString("projectId", ""),
            title = title.ifBlank { nextStep },
            milestoneTitle = obj.optString("milestoneTitle", ""),
            milestoneProgress = obj.optString("milestoneProgress", ""),
            lastProgress = obj.optString("lastProgress", ""),
            currentBlocker = obj.optString("currentBlocker", ""),
            nextConcreteStep = nextStep,
            pcFocusUntilMs = if (sess?.optBoolean("running") == true && sess.has("endAt")) {
                java.time.Instant.parse(sess.getString("endAt")).toEpochMilli()
            } else 0L,
        )
    }

    fun cachedStudyPack(context: Context): StudyPackSnapshot {
        val db = UsageDb(context)
        val cards = db.listDueStudyCards(20)
        val rawTask = Prefs(context).cachedStudyTaskJson
        val task = if (rawTask.isNotBlank()) {
            try {
                parseActiveTask(JSONObject(rawTask))
            } catch (e: Exception) {
                Log.w(TAG, "Invalid cached study task", e)
                null
            }
        } else null
        return StudyPackSnapshot(
            dueCards = cards,
            activeTask = task,
            estimatedMin = Math.max(1, Math.ceil(cards.size * 0.7).toInt()),
            offlineCached = true,
        )
    }

    fun fetchStudyPack(context: Context): StudyPackSnapshot {
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank() || !LocalNetworkGate.hasAccess(context)) {
            return cachedStudyPack(context)
        }
        return try {
            val conn = (URL("$base/api/mobile/study-pack").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 3500
                readTimeout = 5000
                setRequestProperty("Authorization", "Bearer $token")
            }
            if (conn.responseCode !in 200..299) return cachedStudyPack(context)
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            if (!json.optBoolean("ok", false)) return cachedStudyPack(context)
            val arr = json.optJSONArray("dueCards") ?: JSONArray()
            val cards = mutableListOf<StudyCard>()
            for (i in 0 until arr.length()) {
                val c = arr.optJSONObject(i) ?: continue
                cards += StudyCard(
                    artifactId = c.optString("artifactId", ""),
                    title = c.optString("title", "知识点"),
                    prompt = c.optString("prompt", ""),
                    notePreview = c.optString("notePreview", ""),
                    modeHint = c.optString("modeHint", "30s"),
                    stabilityDays = c.optDouble("stabilityDays", 2.0),
                    isDelayedCheck = c.optBoolean("isDelayedCheck", false),
                )
            }
            val db = UsageDb(context)
            db.replaceStudyPackCards(cards)
            val taskObj = json.optJSONObject("activeTask")
            val task = parseActiveTask(taskObj)
            prefs.cachedStudyTaskJson = taskObj?.toString().orEmpty()
            prefs.lastStudyPackSyncAt = System.currentTimeMillis()
            val due = db.listDueStudyCards(20)
            StudyPackSnapshot(
                dueCards = due,
                activeTask = task,
                estimatedMin = Math.max(1, Math.ceil(due.size * 0.7).toInt()),
                offlineCached = false,
            )
        } catch (e: Exception) {
            Log.w(TAG, "fetchStudyPack failed, using offline cache", e)
            cachedStudyPack(context)
        }
    }

    fun submitStudyReview(
        context: Context,
        artifactId: String,
        mode: String = "fsrs",
        rating: Int = 3,
        answer: String = "",
        enqueueOnFail: Boolean = true,
        reviewId: String = UUID.randomUUID().toString(),
    ): Pair<Boolean, String> {
        val db = UsageDb(context)
        if (enqueueOnFail) {
            // 本地立刻标记为今日已复习，离线状态下也能流畅刷完复习包
            db.markStudyCardReviewed(artifactId)
        }
        val payloadObj = JSONObject().apply {
            put("reviewId", reviewId)
            put("artifactId", artifactId)
            put("mode", mode)
            if (mode == "feynman") {
                put("answer", answer)
            } else {
                put("rating", rating.coerceIn(1, 4))
            }
        }
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank() || !LocalNetworkGate.hasAccess(context)) {
            if (enqueueOnFail) {
                db.enqueuePendingAction("study_review", payloadObj.toString(), id = reviewId)
                Scheduler.schedulePendingFlush(context)
                return true to "已离线记录复习结果，回连 PC 自动更新 FSRS"
            }
            return false to "未连接 PC"
        }
        return try {
            val conn = (URL("$base/api/mobile/study-review").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 4000
                readTimeout = 8000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payloadObj.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
            val json = try { JSONObject(body) } catch (_: Exception) { JSONObject() }
            if (code in 200..299 && json.optBoolean("ok", false)) {
                val recall = json.optJSONObject("recall")
                val exp = recall?.optInt("rewardExp", 0) ?: 0
                val stab = recall?.optDouble("stabilityDays", -1.0) ?: -1.0
                val grade = json.optJSONObject("grade")
                val fb = grade?.optString("feedback", "")?.trim().orEmpty()
                val msg = when {
                    fb.isNotBlank() -> fb
                    stab > 0 && exp > 0 -> "FSRS 已更新（稳定度 ${String.format("%.1f", stab)} 天 · +$exp EXP）"
                    stab > 0 -> "FSRS 已更新（稳定度 ${String.format("%.1f", stab)} 天）"
                    else -> "复习已同步到 PC"
                }
                true to msg
            } else {
                if (enqueueOnFail && code >= 500) {
                    db.enqueuePendingAction("study_review", payloadObj.toString(), id = reviewId)
                    Scheduler.schedulePendingFlush(context)
                }
                false to json.optString("error", "HTTP $code")
            }
        } catch (e: Exception) {
            Log.w(TAG, "submitStudyReview failed", e)
            if (enqueueOnFail) {
                db.enqueuePendingAction("study_review", payloadObj.toString(), id = reviewId)
                Scheduler.schedulePendingFlush(context)
                true to "已离线保存复习结果，连回 PC 自动同步"
            } else {
                false to (e.message ?: "网络异常")
            }
        }
    }

    internal fun buildTaskHandoffFields(
        action: String,
        text: String,
        projectId: String = "",
        title: String = "",
        durationMin: Int = 0,
    ): LinkedHashMap<String, Any> = LinkedHashMap<String, Any>().apply {
        put("action", action)
        put("text", text)
        put("projectId", projectId)
        if (title.isNotBlank()) put("title", title)
        if (durationMin > 0) put("durationMin", durationMin)
    }

    fun sendTaskHandoff(
        context: Context,
        action: String,
        text: String,
        projectId: String = "",
        title: String = "",
        durationMin: Int = 0,
        enqueueOnFail: Boolean = true,
    ): Pair<Boolean, String> {
        val payloadObj = JSONObject().apply {
            for ((k, v) in buildTaskHandoffFields(action, text, projectId, title, durationMin)) {
                put(k, v)
            }
        }
        val prefs = Prefs(context)
        val base = prefs.pcLanUrl.trim().trimEnd('/')
        val token = prefs.pcToken.trim()
        if (base.isBlank() || token.isBlank() || !LocalNetworkGate.hasAccess(context)) {
            if (enqueueOnFail) {
                UsageDb(context).enqueuePendingAction("task_handoff", payloadObj.toString())
                Scheduler.schedulePendingFlush(context)
                return true to "已离线暂存，回到电脑前自动写入待解决问题列表"
            }
            return false to "未连接 PC"
        }
        return try {
            val conn = (URL("$base/api/mobile/task-handoff").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 4000
                readTimeout = 6000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.use { it.write(payloadObj.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
            val json = try { JSONObject(body) } catch (_: Exception) { JSONObject() }
            if (code in 200..299 && json.optBoolean("ok", false)) {
                true to json.optString("summary", "已同步至电脑端")
            } else {
                false to json.optString("error", "HTTP $code")
            }
        } catch (e: Exception) {
            Log.w(TAG, "sendTaskHandoff failed", e)
            if (enqueueOnFail) {
                UsageDb(context).enqueuePendingAction("task_handoff", payloadObj.toString())
                Scheduler.schedulePendingFlush(context)
                true to "已离线暂存，回连 PC 自动同步"
            } else {
                false to (e.message ?: "网络异常")
            }
        }
    }

    @Synchronized
    fun flushPendingOutbox(context: Context): Int {
        val prefs = Prefs(context)
        if (prefs.pcLanUrl.isBlank() || prefs.pcToken.isBlank()) return 0
        if (!LocalNetworkGate.hasAccess(context)) return 0
        val db = UsageDb(context)
        val items = db.listPendingActions(10)
        var flushed = 0
        for (item in items) {
            val json = try { JSONObject(item.payload) } catch (_: Exception) {
                db.removePendingAction(item.id)
                continue
            }
            val ok = when (item.kind) {
                "evolution_experience" -> sendEvolutionExperience(
                    context,
                    json.optString("response", ""),
                    json.optString("note", ""),
                    enqueueOnFail = false,
                )
                "mobile_voice_note" -> sendMobileVoiceNote(
                    context,
                    audioBase64 = json.optString("audioBase64", ""),
                    mimeType = json.optString("mimeType", "audio/mp4"),
                    text = json.optString("text", ""),
                    enqueueOnFail = false,
                ).first
                "vision_note" -> uploadVisionNote(
                    context,
                    json.optString("imageDataUrl", ""),
                    json.optString("hint", ""),
                    enqueueOnFail = false,
                )
                "feynman_unlock" -> submitFeynmanUnlock(
                    context,
                    json.optString("artifactId", ""),
                    json.optString("question", ""),
                    json.optString("answer", json.optString("userAnswer", "")),
                    enqueueOnFail = false,
                ).first
                "study_review" -> submitStudyReview(
                    context,
                    artifactId = json.optString("artifactId", ""),
                    mode = json.optString("mode", "fsrs"),
                    rating = json.optInt("rating", 3),
                    answer = json.optString("answer", ""),
                    enqueueOnFail = false,
                    reviewId = json.optString("reviewId", item.id),
                ).first
                "task_handoff" -> sendTaskHandoff(
                    context,
                    action = json.optString("action", "report_blocker"),
                    text = json.optString("text", ""),
                    projectId = json.optString("projectId", ""),
                    title = json.optString("title", ""),
                    durationMin = json.optInt("durationMin", 0),
                    enqueueOnFail = false,
                ).first
                else -> true
            }
            if (ok) {
                db.removePendingAction(item.id)
                flushed += 1
            } else {
                db.markPendingActionFailed(item.id, "retry_failed")
            }
        }
        return flushed
    }
}
