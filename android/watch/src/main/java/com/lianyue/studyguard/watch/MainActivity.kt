package com.lianyue.studyguard.watch

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.widget.ViewFlipper
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs

// StudyGuard 3.0 手表端：三页可滑动圆屏卡片（额度页 / 下一步页 / 宿主状态页）
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var ring: QuotaRingView
    private lateinit var flipper: ViewFlipper
    private lateinit var dotsText: TextView
    private lateinit var gestureDetector: GestureDetector

    // Page 1: 额度页（推进中自动切换为同款圆环倒计时）
    private lateinit var remainText: TextView
    private lateinit var unitText: TextView
    private lateinit var monthText: TextView
    private lateinit var statusText: TextView
    private lateinit var syncButton: Button

    // 实时推进倒计时状态
    private data class ActiveSession(
        val title: String,
        val estMin: Int,
        val startedAtMs: Long,
        val endAtMs: Long,
    )
    private var activeSession: ActiveSession? = null
    private var vibratedEndAtMs = 0L
    private var cachedQuotaRemain = 0.0
    private var cachedQuotaTotal = 0.0
    private var cachedQuotaUsed = 0
    private var cachedQuotaMonth = ""
    private var hasCachedQuota = false

    private val tickRunnable = object : Runnable {
        override fun run() {
            if (activeSession != null) {
                renderPrimaryDisplay()
                handler.postDelayed(this, 1000)
            }
        }
    }

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (prefs.enabled && prefs.configured() && !busy) {
                fetchQuota(force = true)
            }
            handler.postDelayed(this, 10000)
        }
    }

    // Page 2: 状态事件 & 日常支线页
    private lateinit var nextKindText: TextView
    private lateinit var nextTitleText: TextView
    private lateinit var nextSubText: TextView
    private data class WatchQuestItem(val kindLabel: String, val title: String, val sub: String)
    private var questItems: List<WatchQuestItem> = emptyList()
    private var questIndex = 0

    // Page 3: 宿主状态页
    private lateinit var vitalStateText: TextView
    private lateinit var vitalPrimaryText: TextView
    private lateinit var vitalSecondaryText: TextView
    private lateinit var vitalTimeText: TextView
    private lateinit var measureButton: Button

    private val handler = Handler(Looper.getMainLooper())
    private var busy = false
    private var lastQuotaFetch = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        prefs = Prefs(this)
        applyIntentConfig()
        gestureDetector = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onFling(e1: MotionEvent?, e2: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
                if (e1 == null) return false
                val dx = e2.x - e1.x
                val dy = e2.y - e1.y
                if (abs(dx) > abs(dy) && abs(dx) > dp(28)) {
                    if (dx < 0) showPage((flipper.displayedChild + 1) % 3)
                    else showPage((flipper.displayedChild + 2) % 3)
                    return true
                }
                return false
            }
        })
        setContentView(buildUi())
        refreshCache()
        Scheduler.schedule(this)

        if (intent.getBooleanExtra("open_settings", false)) {
            handler.postDelayed({
                startActivity(Intent(this, SettingsActivity::class.java))
            }, 300)
        }

        handler.postDelayed({
            if (!prefs.enabled || !prefs.configured()) return@postDelayed
            if (intent.getBooleanExtra("sync_now", false)) {
                doSync(false, false)
            } else {
                fetchQuota()
            }
        }, 900)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        gestureDetector.onTouchEvent(ev)
        return super.dispatchTouchEvent(ev)
    }

    override fun onResume() {
        super.onResume()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (::prefs.isInitialized) {
            refreshCache()
            updateFooter()
            handler.removeCallbacks(pollRunnable)
            handler.postDelayed(pollRunnable, 3000)
        }
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(tickRunnable)
        handler.removeCallbacks(pollRunnable)
    }

    private fun applyIntentConfig() {
        // 仅允许 Debug 构建通过 adb Intent 覆写配置，防止 Release 下第三方应用劫持 relay/token
        val isDebuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (!isDebuggable) return
        var changed = false
        intent.getStringExtra("relay")?.takeIf { it.startsWith("https://") }?.let { prefs.relayUrl = it; changed = true }
        intent.getStringExtra("device")?.let { prefs.deviceId = it; changed = true }
        intent.getStringExtra("token")?.let { prefs.token = it; changed = true }
        if (intent.hasExtra("enabled")) {
            prefs.enabled = intent.getBooleanExtra("enabled", true)
            changed = true
        }
        if (intent.hasExtra("autoSync")) {
            prefs.autoSync = intent.getBooleanExtra("autoSync", true)
            changed = true
        }
        if (changed) Scheduler.schedule(this)
    }

    private fun buildUi(): View {
        val root = FrameLayout(this).apply { setBackgroundColor(BG) }
        ring = QuotaRingView(this)
        root.addView(ring, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ))

        val shell = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            layoutParams = FrameLayout.LayoutParams(dp(196), ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                gravity = Gravity.CENTER
            }
        }
        root.addView(shell)

        dotsText = label("●  ○  ○", 9f, MUTED, mono()).apply {
            setPadding(dp(12), dp(4), dp(12), dp(6))
            setOnClickListener { showPage((flipper.displayedChild + 1) % 3) }
        }
        shell.addView(dotsText)

        flipper = ViewFlipper(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        flipper.addView(buildQuotaPage())
        flipper.addView(buildNextPage())
        flipper.addView(buildVitalPage())
        shell.addView(flipper)

        return root
    }

    // 第 1 页：额度页（清晰大字 + 42dp 主触控按钮）
    private fun buildQuotaPage(): View {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        remainText = label("—", 48f, INK, serifBold()).apply { includeFontPadding = false }
        box.addView(remainText)
        unitText = label("分钟可用", 10f, MUTED, mono())
        box.addView(unitText)
        monthText = label("等待电脑同步", 8.5f, DIM, mono()).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(4), dp(3), dp(4), dp(8))
        }
        box.addView(monthText)

        syncButton = actionButton("同步额度", primary = true) { doSync(false, false) }
        box.addView(syncButton, LinearLayout.LayoutParams(dp(136), dp(40)))

        statusText = label("未同步", 8f, DIM, mono()).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(0, dp(8), 0, 0)
        }
        box.addView(statusText)
        return box
    }

    // 第 2 页：状态事件 & 日常支线页（点任务区循环翻看 + 大号刷新/设置按钮）
    private fun buildNextPage(): View {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val tapArea = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setOnClickListener {
                if (questItems.size > 1) {
                    questIndex = (questIndex + 1) % questItems.size
                    renderWatchQuest()
                }
            }
        }
        nextKindText = label("状态事件 & 支线", 9.5f, MUTED, mono()).apply { setPadding(0, 0, 0, dp(5)) }
        tapArea.addView(nextKindText)
        nextTitleText = label("等待电脑同步任务", 13.5f, INK, serifBold()).apply {
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(6), 0, dp(6), dp(4))
        }
        tapArea.addView(nextTitleText)
        nextSubText = label("点击此处可切换查看事件与支线", 8.5f, DIM, mono()).apply {
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(4), 0, dp(4), dp(10))
        }
        tapArea.addView(nextSubText)
        box.addView(tapArea)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        val refreshBtn = actionButton("刷新", primary = true) { fetchQuota() }
        val settingsBtn = actionButton("设置", primary = false) {
            startActivity(Intent(this@MainActivity, SettingsActivity::class.java))
        }
        btnRow.addView(refreshBtn, LinearLayout.LayoutParams(dp(74), dp(40)).apply { marginEnd = dp(8) })
        btnRow.addView(settingsBtn, LinearLayout.LayoutParams(dp(74), dp(40)))
        box.addView(btnRow)
        return box
    }

    // 第 3 页：宿主状态页（突出精力结论 + 核心指标 + 测量时间）
    private fun buildVitalPage(): View {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        vitalStateText = label("状态 · 等待数据", 13f, INK, serifBold()).apply {
            setPadding(0, 0, 0, dp(6))
        }
        box.addView(vitalStateText)

        vitalPrimaryText = label("心率 —  ·  睡眠 —", 11.5f, INK, mono()).apply {
            setPadding(0, dp(2), 0, dp(2))
        }
        box.addView(vitalPrimaryText)

        vitalSecondaryText = label("压力 —  ·  血氧 —", 10f, MUTED, mono()).apply {
            setPadding(0, dp(2), 0, dp(4))
        }
        box.addView(vitalSecondaryText)

        vitalTimeText = label("测量时间：—", 8f, DIM, mono()).apply {
            setPadding(0, 0, 0, dp(8))
        }
        box.addView(vitalTimeText)

        measureButton = actionButton("立即测量", primary = false) { doSync(true, false) }
        box.addView(measureButton, LinearLayout.LayoutParams(dp(136), dp(40)))
        return box
    }

    private fun showPage(index: Int) {
        flipper.displayedChild = index
        dotsText.text = when (index) {
            0 -> "●  ○  ○"
            1 -> "○  ●  ○"
            else -> "○  ○  ●"
        }
    }

    private fun label(text: String, size: Float, color: Int, face: android.graphics.Typeface): TextView =
        TextView(this).apply {
            this.text = text
            textSize = size
            setTextColor(color)
            typeface = face
            gravity = Gravity.CENTER
            includeFontPadding = false
        }

    private fun actionButton(text: String, primary: Boolean, onClick: () -> Unit): Button =
        Button(this).apply {
            this.text = text
            isAllCaps = false
            textSize = 11.5f
            typeface = mono()
            minHeight = 0
            minWidth = 0
            setPadding(dp(8), 0, dp(8), 0)
            setTextColor(if (primary) BG else INK)
            background = pill(
                this@MainActivity,
                if (primary) INK else Color.TRANSPARENT,
                if (primary) INK else HAIR,
                1.2f
            )
            stateListAnimator = null
            elevation = 0f
            setOnClickListener { onClick() }
        }

    private fun refreshCache() {
        var hasQuota = false
        var hasHealth = false
        try {
            if (prefs.lastQuotaJson.isNotBlank()) {
                applyQuota(JSONObject(prefs.lastQuotaJson))
                hasQuota = true
            }
        } catch (_: Exception) {
        }
        try {
            if (prefs.lastHealthJson.isNotBlank()) {
                val root = JSONObject(prefs.lastHealthJson)
                applyHealth(root.optJSONObject("metrics"), root.optString("capturedAt", ""))
                hasHealth = true
            }
        } catch (_: Exception) {
        }
        if (!hasQuota) {
            hasCachedQuota = false
            activeSession = null
            renderPrimaryDisplay()
        }
        if (!hasHealth) {
            vitalStateText.text = "状态 · 等待数据"
            vitalPrimaryText.text = "心率 —  ·  睡眠 —"
            vitalSecondaryText.text = "压力 —  ·  血氧 —"
            vitalTimeText.text = "测量时间：—"
        }
        updateFooter()
    }

    private fun applyQuota(q: JSONObject) {
        cachedQuotaRemain = q.optDouble("remainMin", 0.0)
        cachedQuotaTotal = q.optDouble("totalMin", 0.0)
        cachedQuotaUsed = q.optInt("usedMin", 0)
        cachedQuotaMonth = q.optString("monthKey", "")
        hasCachedQuota = true

        val sessObj = q.optJSONObject("activeSession")
        activeSession = if (sessObj != null && sessObj.optString("title", "").isNotBlank()) {
            val startMs = parseIsoMs(sessObj.optString("startedAt", ""))
            val endMs = parseIsoMs(sessObj.optString("endAt", ""))
            val estMin = sessObj.optInt("estMin", 25).coerceAtLeast(1)
            if (startMs > 0L && endMs > startMs) {
                ActiveSession(sessObj.optString("title", ""), estMin, startMs, endMs)
            } else null
        } else null

        renderPrimaryDisplay()
        handler.removeCallbacks(tickRunnable)
        if (activeSession != null) {
            handler.postDelayed(tickRunnable, 1000)
        }
        val list = mutableListOf<WatchQuestItem>()
        val events = q.optJSONArray("events")
        if (events != null) {
            for (i in 0 until events.length()) {
                val e = events.optJSONObject(i) ?: continue
                val done = e.optString("status") == "done"
                val rMin = e.optInt("rewardMin", 0)
                val desc = e.optString("desc", "")
                val statusTag = if (done) "已完成" else "+${rMin}分"
                list.add(WatchQuestItem(
                    kindLabel = "⚡ 状态事件",
                    title = e.optString("title", ""),
                    sub = listOf(desc, statusTag).filter { it.isNotBlank() }.joinToString(" · ")
                ))
            }
        }
        val daily = q.optJSONArray("daily")
        if (daily != null) {
            for (i in 0 until daily.length()) {
                val item = daily.optJSONObject(i) ?: continue
                val done = item.optString("status") == "done"
                val exp = item.optInt("rewardExp", 0)
                val min = item.optInt("rewardMin", 0)
                list.add(WatchQuestItem(
                    kindLabel = if (done) "✓ 日常支线" else "◆ 日常支线",
                    title = item.optString("title", ""),
                    sub = if (done) "今日已达成" else "+${exp} EXP · +${min} 分"
                ))
            }
        }
        val nextTitle = q.optString("nextQuestTitle", "")
        if (nextTitle.isNotBlank()) {
            list.add(WatchQuestItem(
                kindLabel = "◈ 今日主线",
                title = nextTitle,
                sub = "完成后同步结算预算"
            ))
        }
        val flowLabel = q.optString("flowLabel", "")
        val flowRecMin = q.optInt("flowRecMin", 25)
        val ultradianAlert = q.optBoolean("ultradianAlert", false)
        val goldenSlot = q.optString("goldenSlotLabel", "")
        val readinessScore = q.optInt("readinessScore", -1)
        val readinessLabel = q.optString("readinessLabel", "")
        val coins = q.optInt("coins", 0)
        val dopamineScore = q.optInt("dopamineScore", -1)
        val relapseHazard = q.optInt("relapseHazard", -1)
        val relapseLevel = q.optString("relapseLevel", "")
        if (relapseLevel == "critical") {
            list.add(0, WatchQuestItem(
                kindLabel = "⚠ 心魔风险 $relapseHazard%",
                title = "注意力波动高危预警",
                sub = "先深呼吸 60 秒或暂停切屏"
            ))
        } else if (ultradianAlert) {
            list.add(0, WatchQuestItem(
                kindLabel = "⚡ 超日节律提醒",
                title = "连续高强度已近 90 分",
                sub = "建议离屏休息 10 分钟固化记忆"
            ))
        } else if (flowLabel.isNotBlank() || readinessScore >= 0) {
            val readyStr = if (readinessScore >= 0) "精力 $readinessScore ($readinessLabel)" else flowLabel
            val dopaPart = if (dopamineScore >= 0) " · 纯净 $dopamineScore%" else ""
            list.add(WatchQuestItem(
                kindLabel = "✦ 精力与心流 · ◈ ${coins}币",
                title = readyStr,
                sub = "推荐 ${flowRecMin} 分$dopaPart${if (goldenSlot.isNotBlank()) " · $goldenSlot" else ""}"
            ))
        }
        questItems = list
        if (questIndex >= questItems.size) questIndex = 0
        renderWatchQuest()
    }

    private fun parseIsoMs(iso: String): Long {
        if (iso.isBlank()) return 0L
        return try {
            java.time.Instant.parse(iso).toEpochMilli()
        } catch (_: Exception) {
            0L
        }
    }

    private fun renderPrimaryDisplay() {
        val sess = activeSession
        if (sess != null) {
            val now = System.currentTimeMillis()
            val totalSec = ((sess.endAtMs - sess.startedAtMs) / 1000L).coerceAtLeast(1L)
            val diffSec = (sess.endAtMs - now) / 1000L
            remainText.textSize = 38f
            if (diffSec >= 0L) {
                val m = diffSec / 60L
                val s = diffSec % 60L
                remainText.text = String.format(Locale.US, "%02d:%02d", m, s)
                unitText.text = "推进倒计时"
                ring.setValues(diffSec.toDouble(), totalSec.toDouble())
            } else {
                if (vibratedEndAtMs != sess.endAtMs) {
                    vibratedEndAtMs = sess.endAtMs
                    vibrateGentle()
                }
                val over = -diffSec
                val m = over / 60L
                val s = over % 60L
                remainText.text = String.format(Locale.US, "+%02d:%02d", m, s)
                unitText.text = "已达标 · 继续冲刺"
                ring.setValues(1.0, 1.0)
            }
            monthText.text = sess.title
            syncButton.text = "刷新状态"
            return
        }

        remainText.textSize = 48f
        unitText.text = "分钟可用"
        syncButton.text = "同步额度"
        if (hasCachedQuota && cachedQuotaTotal > 0.0) {
            remainText.text = Math.round(cachedQuotaRemain).toString()
            monthText.text = "${cachedQuotaMonth.ifBlank { "本月" }} · 已用 $cachedQuotaUsed 分"
            ring.setValues(cachedQuotaRemain, cachedQuotaTotal)
        } else {
            remainText.text = "—"
            monthText.text = "等待电脑同步"
            ring.setValues(0.0, 1.0, false)
        }
    }

    private fun renderWatchQuest() {
        if (questItems.isEmpty()) {
            nextKindText.text = "状态事件 & 支线"
            nextTitleText.text = "等待电脑同步任务"
            nextSubText.text = "点下方刷新获取今日事件"
            return
        }
        val cur = questItems[questIndex]
        val pager = if (questItems.size > 1) " (${questIndex + 1}/${questItems.size})" else ""
        nextKindText.text = cur.kindLabel + pager
        nextTitleText.text = cur.title
        nextSubText.text = if (questItems.size > 1) "${cur.sub} · 点切换" else cur.sub
    }

    private fun applyHealth(m: JSONObject?, capturedAt: String) {
        if (m == null) return
        val hr = intOrNull(m, "hr")
        val spo2 = intOrNull(m, "spo2")
        val stress = intOrNull(m, "stress")
        val sleep = m.optJSONObject("sleep")
        val sleepHours = if (sleep != null && sleep.has("hours") && sleep.optDouble("hours") >= 0.1) {
            sleep.optDouble("hours")
        } else null

        val hrStr = hr?.toString() ?: "—"
        val sleepStr = sleepHours?.let { String.format(Locale.US, "%.1fh", it) } ?: "—"
        val stressStr = if (stress != null && stress > 0) stress.toString() else "—"
        val spo2Str = spo2?.let { "$it%" } ?: "—"

        vitalPrimaryText.text = "心率 $hrStr  ·  睡眠 $sleepStr"
        vitalSecondaryText.text = "压力 $stressStr  ·  血氧 $spo2Str"
        vitalTimeText.text = if (capturedAt.length >= 16) {
            "测量时间：${capturedAt.substring(11, 16)}（仅供参考）"
        } else {
            "测量时间：最近缓存（仅供参考）"
        }

        vitalStateText.text = when {
            sleepHours != null && sleepHours < 6.0 -> "精力偏低 · 睡眠不足"
            stress != null && stress >= 60 -> "压力偏高 · 建议休整"
            hr != null && hr >= 100 -> "心率偏高 · 注意放松"
            sleepHours != null && sleepHours >= 7.0 && (stress == null || stress < 45) -> "状态充沛 · 适合攻坚"
            hr != null || spo2 != null || sleepHours != null -> "状态平稳"
            else -> "状态 · 等待数据"
        }
    }

    private fun intOrNull(o: JSONObject, key: String): Int? =
        if (o.has(key) && !o.isNull(key)) o.optInt(key) else null

    private fun updateFooter() {
        val network = networkLabel()
        if (!prefs.configured()) {
            statusText.text = "$network · 未配置（滑到第2页点设置）"
            return
        }
        val time = if (prefs.lastSyncAt > 0) {
            SimpleDateFormat("HH:mm", Locale.US).format(Date(prefs.lastSyncAt))
        } else {
            ""
        }
        statusText.text = listOf(network, prefs.lastStatus, time)
            .filter { it.isNotBlank() }
            .joinToString(" · ")
            .ifBlank { "未同步" }
    }

    private fun networkLabel(): String {
        return try {
            val cm = getSystemService(ConnectivityManager::class.java)
            val network = cm.activeNetwork ?: return "离线"
            val caps = cm.getNetworkCapabilities(network) ?: return "离线"
            when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "eSIM"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                else -> "在线"
            }
        } catch (_: Exception) {
            "离线"
        }
    }

    private fun fetchQuota(force: Boolean = false) {
        if (busy || !prefs.configured()) return
        val now = System.currentTimeMillis()
        if (!force && now - lastQuotaFetch < 8000) return
        lastQuotaFetch = now
        SyncCoordinator.fetchQuotaOnly(this) {
            refreshCache()
        }
    }

    private fun doSync(measureHr: Boolean, measureBp: Boolean) {
        if (busy) return
        if (!prefs.configured()) {
            Toast.makeText(this, "请滑到第 2 页点“设置”填写 relay 和 token", Toast.LENGTH_LONG).show()
            startActivity(Intent(this, SettingsActivity::class.java))
            return
        }
        busy = true
        syncButton.isEnabled = false
        measureButton.isEnabled = false
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        statusText.text = when {
            measureBp -> "血压测量中…"
            measureHr -> "测量中…"
            else -> "同步中…"
        }
        SyncCoordinator.sync(this, measureHr, measureBp) { result ->
            runOnUiThread {
                busy = false
                syncButton.isEnabled = true
                measureButton.isEnabled = true
                refreshCache()
                statusText.text = result.msg.take(26)
                Toast.makeText(this, result.msg, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun vibrateGentle() {
        try {
            val v = getSystemService(android.os.Vibrator::class.java) ?: return
            if (!v.hasVibrator()) return
            v.vibrate(android.os.VibrationEffect.createWaveform(longArrayOf(0, 120, 100, 180), -1))
        } catch (_: Exception) {
        }
    }

    private fun dp(value: Int): Int = dp(this, value)
}
