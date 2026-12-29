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

// StudyGuard 4.0 手表端：四页可滑动圆屏卡片（极光光脑页 / 额度页 / 下一步页 / 宿主状态页）
internal fun watchTimerActive(start: Long, end: Long, now: Long): Boolean =
    start > 0 && start <= now && now < end

class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var orbView: AuroraOrbView
    private lateinit var ring: QuotaRingView
    private lateinit var flipper: ViewFlipper
    private lateinit var dotsText: TextView
    private lateinit var gestureDetector: GestureDetector

    // Page 0: 极光光脑主面（纯实时 3D 光球 + 底部状态胶囊）
    private lateinit var orbPrimaryText: TextView
    private lateinit var orbSubText: TextView

    // Page 1: 额度页（推进中自动切换为同款圆环倒计时）
    private lateinit var remainText: TextView
    private lateinit var unitText: TextView
    private lateinit var monthText: TextView
    private lateinit var statusText: TextView
    private lateinit var syncButton: Button

    // 实时推进倒计时状态
    private data class ActiveSession(
        val title: String,
        val startedAtMs: Long,
        val endAtMs: Long,
    )
    private var activeSession: ActiveSession? = null
    private var vibratedEndAtMs = 0L
    private var cachedQuotaRemain = 0.0
    private var cachedQuotaTotal = 0.0
    private var cachedQuotaUsed = 0
    private var cachedQuotaMonth = ""
    private var cachedUltradianAlert = false
    private var cachedRelapseCritical = false
    private var hasCachedQuota = false

    private val tickRunnable = object : Runnable {
        override fun run() {
            if (activeSession != null) {
                renderPrimaryDisplay()
                if (activeSession != null) handler.postDelayed(this, 1000)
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
                    val count = flipper.childCount
                    if (dx < 0) showPage((flipper.displayedChild + 1) % count)
                    else showPage((flipper.displayedChild + count - 1) % count)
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
        if (::orbView.isInitialized && flipper.displayedChild == 0) {
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> {
                    val w = window.decorView.width.coerceAtLeast(1)
                    orbView.setPointerTilt((ev.x / w) - 0.5f)
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> orbView.setPointerTilt(0f)
            }
        }
        gestureDetector.onTouchEvent(ev)
        return super.dispatchTouchEvent(ev)
    }

    override fun onResume() {
        super.onResume()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (::orbView.isInitialized) orbView.setRunning(true)
        if (::prefs.isInitialized) {
            refreshCache()
            updateFooter()
            handler.removeCallbacks(pollRunnable)
            handler.postDelayed(pollRunnable, 3000)
        }
    }

    override fun onPause() {
        super.onPause()
        if (::orbView.isInitialized) orbView.setRunning(false)
        handler.removeCallbacks(tickRunnable)
        handler.removeCallbacks(pollRunnable)
    }

    private fun applyIntentConfig() {
        // 仅允许 Debug 构建通过 adb Intent 覆写配置，防止 Release 下第三方应用劫持 relay/token
        val isDebuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (!isDebuggable) return
        var changed = false
        intent.getStringExtra("relay")?.takeIf { it.startsWith("https://") }?.let { prefs.relayUrl = it; changed = true }
        intent.getStringExtra("lanUrl")?.takeIf { it.startsWith("http://") || it.startsWith("https://") }?.let { prefs.lanUrl = it; changed = true }
        intent.getStringExtra("lanToken")?.let { prefs.lanToken = it; changed = true }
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
        val root = FrameLayout(this).apply { background = auroraSky() }
        orbView = AuroraOrbView(this)
        root.addView(orbView, FrameLayout.LayoutParams(dp(186), dp(186)).apply {
            gravity = Gravity.CENTER
            bottomMargin = dp(8)
        })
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

        dotsText = label("●  ○  ○  ○", 9f, MUTED, mono()).apply {
            setPadding(dp(12), dp(4), dp(12), dp(6))
            setOnClickListener { showPage((flipper.displayedChild + 1) % flipper.childCount) }
        }
        shell.addView(dotsText)

        flipper = ViewFlipper(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        flipper.addView(buildOrbPage())
        flipper.addView(buildQuotaPage())
        flipper.addView(buildNextPage())
        flipper.addView(buildVitalPage())
        shell.addView(flipper)

        return root
    }

    // 第 0 页：极光光脑主面（纯净 3D 实时光球 + 底部状态胶囊，点击光球脉动并同步）
    private fun buildOrbPage(): View {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val tapSpacer = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(150), dp(116))
            setOnClickListener {
                orbView.triggerPulse()
                if (!busy && prefs.configured()) fetchQuota(force = true)
            }
        }
        box.addView(tapSpacer)

        val badge = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            background = pill(this@MainActivity, Color.argb(196, 252, 253, 255), HAIR, 1f)
            setPadding(dp(14), dp(5), dp(14), dp(6))
            setOnClickListener { showPage(1) }
        }
        orbPrimaryText = label("自由 — 分", 13.5f, INK, serifBold())
        orbSubText = label("待命 · 点光脑刷新", 8.5f, MUTED, mono()).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(0, dp(2), 0, 0)
        }
        badge.addView(orbPrimaryText)
        badge.addView(orbSubText)
        box.addView(badge, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ))
        return box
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

        vitalTimeText = label("暂无记录", 8f, MUTED, mono()).apply {
            setPadding(0, 0, 0, dp(8))
        }
        box.addView(vitalTimeText)

        measureButton = actionButton("立即测量", primary = false) { doSync(true, false) }
        box.addView(measureButton, LinearLayout.LayoutParams(dp(136), dp(40)))
        return box
    }

    private fun showPage(index: Int) {
        val previous = flipper.displayedChild
        flipper.displayedChild = index
        if (previous != index && android.animation.ValueAnimator.areAnimatorsEnabled()) {
            flipper.currentView.apply {
                animate().cancel()
                alpha = 0.58f
                translationX = if ((previous + 1) % flipper.childCount == index) dp(9).toFloat() else -dp(9).toFloat()
                animate().alpha(1f).translationX(0f).setDuration(180L).start()
            }
        }
        dotsText.text = when (index) {
            0 -> "●  ○  ○  ○"
            1 -> "○  ●  ○  ○"
            2 -> "○  ○  ●  ○"
            else -> "○  ○  ○  ●"
        }
        val heroOrb = index == 0
        val targetAlpha = if (heroOrb) 1f else 0.24f
        val targetScale = if (heroOrb) 1f else 0.86f
        val targetTy = if (heroOrb) 0f else dp(8).toFloat()
        if (android.animation.ValueAnimator.areAnimatorsEnabled()) {
            orbView.animate().cancel()
            orbView.animate()
                .alpha(targetAlpha)
                .scaleX(targetScale)
                .scaleY(targetScale)
                .translationY(targetTy)
                .setDuration(240L)
                .start()
        } else {
            orbView.alpha = targetAlpha
            orbView.scaleX = targetScale
            orbView.scaleY = targetScale
            orbView.translationY = targetTy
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
            enablePressFeedback()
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
        } catch (e: org.json.JSONException) {
            android.util.Log.w("SGWatch", "Invalid quota cache", e)
        }
        try {
            if (prefs.lastHealthJson.isNotBlank()) {
                val root = JSONObject(prefs.lastHealthJson)
                applyHealth(root.getJSONObject("metrics"), root.optJSONObject("metricTimes"))
                hasHealth = true
            }
        } catch (e: org.json.JSONException) {
            android.util.Log.w("SGWatch", "Invalid health cache", e)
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
            vitalTimeText.text = "暂无记录"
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
            if (watchTimerActive(startMs, endMs, System.currentTimeMillis())) {
                ActiveSession(sessObj.optString("title", ""), startMs, endMs)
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
        val flowRecMin = q.optInt("flowRecMin", 25)
        val nextTitle = q.optString("nextQuestTitle", "")
        if (nextTitle.isNotBlank()) {
            list.add(0, WatchQuestItem(
                kindLabel = if (activeSession != null) "◈ 正在推进" else "◈ 建议接续",
                title = nextTitle,
                sub = if (activeSession != null) "进度由电脑确认" else "建议 $flowRecMin 分钟"
            ))
        }
        val flowLabel = q.optString("flowLabel", "")
        val ultradianAlert = q.optBoolean("ultradianAlert", false)
        val goldenSlot = q.optString("goldenSlotLabel", "")
        val readinessScore = q.optInt("readinessScore", -1)
        val readinessLabel = q.optString("readinessLabel", "")
        val coins = q.optInt("coins", 0)
        val dopamineScore = q.optInt("dopamineScore", -1)
        val relapseHazard = q.optInt("relapseHazard", -1)
        val relapseLevel = q.optString("relapseLevel", "")
        cachedUltradianAlert = ultradianAlert
        cachedRelapseCritical = relapseLevel == "critical"
        updateOrbDisplay()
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
        if (questItems.firstOrNull()?.title != list.firstOrNull()?.title) questIndex = 0
        questItems = list
        if (questIndex >= questItems.size) questIndex = 0
        renderWatchQuest()
    }

    private fun parseIsoMs(iso: String): Long {
        if (iso.isBlank()) return 0L
        return try {
            java.time.Instant.parse(iso).toEpochMilli()
        } catch (e: java.time.DateTimeException) {
            android.util.Log.w("SGWatch", "Invalid timer timestamp", e)
            0L
        }
    }

    private fun renderPrimaryDisplay() {
        val sess = activeSession
        if (sess != null) {
            val now = System.currentTimeMillis()
            val totalSec = ((sess.endAtMs - sess.startedAtMs) / 1000L).coerceAtLeast(1L)
            val diffSec = (sess.endAtMs - now + 999L) / 1000L
            remainText.textSize = 38f
            if (watchTimerActive(sess.startedAtMs, sess.endAtMs, now)) {
                val m = diffSec / 60L
                val s = diffSec % 60L
                remainText.text = String.format(Locale.US, "%02d:%02d", m, s)
                unitText.text = "推进倒计时"
                ring.setValues(diffSec.toDouble(), totalSec.toDouble())
            } else {
                activeSession = null
                if (now - sess.endAtMs in 0L..3000L && vibratedEndAtMs != sess.endAtMs) {
                    vibratedEndAtMs = sess.endAtMs
                    vibrateGentle()
                }
                remainText.text = "00:00"
                unitText.text = "计时结束 · 待电脑确认"
                ring.setValues(0.0, 1.0)
            }
            monthText.text = sess.title
            syncButton.text = "刷新状态"
            updateOrbDisplay()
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
        updateOrbDisplay()
    }

    private fun updateOrbDisplay() {
        if (!::orbView.isInitialized) return
        val sess = activeSession
        val mode = resolveWatchOrbMode(
            syncing = busy,
            alert = cachedRelapseCritical,
            rest = cachedUltradianAlert,
            focusing = sess != null,
        )
        orbView.setMode(mode)
        if (sess != null) {
            val now = System.currentTimeMillis()
            val diffSec = ((sess.endAtMs - now + 999L) / 1000L).coerceAtLeast(0L)
            orbPrimaryText.text = String.format(Locale.US, "专注 %02d:%02d", diffSec / 60L, diffSec % 60L)
            orbSubText.text = sess.title.ifBlank { mode.label }
        } else if (hasCachedQuota && cachedQuotaTotal > 0.0) {
            orbPrimaryText.text = "自由 ${Math.round(cachedQuotaRemain)} 分"
            orbSubText.text = "${mode.label} · 点光脑刷新"
        } else {
            orbPrimaryText.text = "StudyGuard"
            orbSubText.text = "${mode.label} · 等待同步"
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

    private fun applyHealth(m: JSONObject?, times: JSONObject?) {
        if (m == null) return
        val hr = intOrNull(m, "hr")
        val spo2 = intOrNull(m, "spo2")
        val stress = intOrNull(m, "stress")
        val sleep = m.optJSONObject("sleep")
        val sleepHours = if (sleep != null && sleep.has("hours") && sleep.optDouble("hours") >= 0.1) {
            sleep.optDouble("hours")
        } else null

        val visible = buildSet {
            if (hr != null && hr > 0) add("hr")
            if (stress != null && stress > 0) add("stress")
            if (spo2 != null && spo2 > 0) add("spo2")
            if (sleepHours != null) add("sleep")
        }
        val status = WatchDisplayTime.status(visible, visible.associateWith { times?.opt(it) }, System.currentTimeMillis())
        val hrStr = status.show("hr", hr?.takeIf { it > 0 }?.toString())
        val sleepStr = status.show("sleep", sleepHours?.let { String.format(Locale.US, "%.1fh", it) })
        val stressStr = status.show("stress", stress?.takeIf { it > 0 }?.toString())
        val spo2Str = status.show("spo2", spo2?.takeIf { it > 0 }?.let { "$it%" })

        vitalPrimaryText.text = "心率 $hrStr  ·  睡眠 $sleepStr"
        vitalSecondaryText.text = "压力 $stressStr  ·  血氧 $spo2Str"
        vitalTimeText.text = status.legend
        // Cached or untimed observations cannot describe the wearer's current state.
        vitalStateText.text = if (visible.isEmpty()) "状态 · 等待数据" else "手表记录 · 非实时"
    }

    private fun intOrNull(o: JSONObject, key: String): Int? =
        if (o.has(key) && !o.isNull(key)) o.optInt(key) else null

    private fun updateFooter() {
        val network = networkLabel()
        if (!prefs.configured()) {
            statusText.text = "$network · 未配置（滑到第3页点设置）"
            return
        }
        val time = if (prefs.lastUploadAt > 0) {
            "上传 " + SimpleDateFormat("MM-dd HH:mm", Locale.US).format(Date(prefs.lastUploadAt))
        } else {
            ""
        }
        statusText.text = listOf(prefs.scheduleError, network, prefs.lastStatus, time)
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
            Toast.makeText(this, "请滑到第 3 页点“设置”填写 relay 和 token", Toast.LENGTH_LONG).show()
            startActivity(Intent(this, SettingsActivity::class.java))
            return
        }
        busy = true
        updateOrbDisplay()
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
                updateOrbDisplay()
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
        } catch (e: SecurityException) {
            android.util.Log.w("SGWatch", "Vibration denied", e)
        }
    }

    private fun dp(value: Int): Int = dp(this, value)
}
