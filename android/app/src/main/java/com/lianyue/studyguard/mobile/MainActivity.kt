package com.lianyue.studyguard.mobile

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.SharedPreferences
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.text.InputType
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

// StudyGuard Mobile 5.0 · 彻底重构版（HyperOS 4.0 超级岛 × 娱乐/生活/学习三环 × Warm Editorial 极简交互）
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private val uiHandler = Handler(Looper.getMainLooper())

    // 页面与导航（5.4 四栏导航：今日 / 学习 / 洞察 / 我的）
    private var currentTab = 0
    private lateinit var pageToday: ScrollView
    private lateinit var pageStudy: ScrollView
    private lateinit var pageInsights: ScrollView
    private lateinit var pageSystem: ScrollView
    private val navTabs = mutableListOf<TextView>()

    // Tab 1: 今日（Hero + 专注/休息 + 随身四宫格 + 离线队列）
    private lateinit var topStatusPill: TextView
    private lateinit var heroEyebrow: TextView
    private lateinit var heroPrimaryVal: TextView
    private lateinit var heroUnit: TextView
    private lateinit var heroSubMeta: TextView
    private lateinit var heroProgress: ProgressBar
    private lateinit var heroAlertBanner: TextView
    private lateinit var sessionBarIdle: LinearLayout
    private lateinit var sessionBarRunning: LinearLayout
    private lateinit var sessionRunningLabel: TextView
    private lateinit var voiceCardTitle: TextView
    private lateinit var voiceCardSub: TextView
    private lateinit var studyCardTitle: TextView
    private lateinit var studyCardSub: TextView
    private lateinit var taskHandoffCard: LinearLayout
    private lateinit var taskHandoffTitle: TextView
    private lateinit var taskHandoffMeta: TextView
    private lateinit var outboxBanner: LinearLayout
    private lateinit var outboxText: TextView

    // Tab 1: 学习（碎片复习 + 4 档模式 + 卡片列表）
    private lateinit var studyHeaderMeta: TextView
    private lateinit var studyCardListBox: LinearLayout

    // Tab 2: 洞察（生理节奏建议 + 超级岛 + Health Connect 体征 + 今日应用用量）
    private lateinit var paceAdviceTitle: TextView
    private lateinit var paceAdviceBody: TextView
    private lateinit var islandStatusText: TextView
    private lateinit var healthSummaryText: TextView
    private lateinit var healthAuthBtn: Button
    private lateinit var usageSummaryText: TextView
    private lateinit var usageListBox: LinearLayout

    // Tab 3: 连接（权限体检 + PC 局域网/Tailscale + 高级折叠 Relay/BLE）
    private lateinit var permListBox: LinearLayout
    private lateinit var lanInput: EditText
    private lateinit var lanMetaText: TextView
    private lateinit var advancedSection: LinearLayout
    private lateinit var advancedToggleBtn: TextView
    private lateinit var relayUrlInput: EditText
    private lateinit var relayDeviceInput: EditText
    private lateinit var relayTokenInput: EditText
    private lateinit var bleStatusText: TextView

    // 状态
    private var latestRemainMin: Int = -1
    private var latestUpdatedText: String = ""
    private var latestSourceLabel: String = "待同步"
    private var latestStudyPack: StudyPackSnapshot? = null
    private var voiceRecorder: MediaRecorder? = null
    private var voiceFile: File? = null
    private var voiceRecording: Boolean = false
    private var voiceStartMs: Long = 0L
    private var onDeviceRecognizer: SpeechRecognizer? = null

    private val sessionChanges = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == "end_ms") renderHeroAndSession()
    }

    private val autoRefreshRunnable = object : Runnable {
        override fun run() {
            refreshAll(showToast = false, silent = true)
            uiHandler.postDelayed(this, 8000L)
        }
    }

    private val tickRunnable = object : Runnable {
        override fun run() {
            val active = LocalSessionStore.current(this@MainActivity)
            if (active != null) {
                LocalSessionStore.syncIsland(this@MainActivity, active)
                renderHeroAndSession()
            }
            if (voiceRecording && voiceStartMs > 0L) {
                val sec = ((System.currentTimeMillis() - voiceStartMs) / 1000L).coerceAtLeast(1L)
                voiceCardTitle.text = "● 录音中 ${sec}s"
                voiceCardSub.text = "再次点击结束并发送"
            }
            if (active != null || voiceRecording) {
                uiHandler.postDelayed(this, 1000L)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        HyperIslandHub.ensureChannels(this)

        window.statusBarColor = UiTokens.BG
        window.navigationBarColor = UiTokens.SURFACE
        if (Build.VERSION.SDK_INT >= 23) {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.sg_sky)
            setOnApplyWindowInsetsListener { v, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val bars = insets.getInsets(WindowInsets.Type.systemBars())
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                } else {
                    @Suppress("DEPRECATION")
                    v.setPadding(
                        insets.systemWindowInsetLeft,
                        insets.systemWindowInsetTop,
                        insets.systemWindowInsetRight,
                        insets.systemWindowInsetBottom,
                    )
                }
                insets
            }
        }

        val contentHost = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        pageToday = buildTodayTab()
        pageStudy = buildStudyTab()
        pageInsights = buildInsightsTab()
        pageSystem = buildSystemTab()
        contentHost.addView(pageToday)
        contentHost.addView(pageStudy)
        contentHost.addView(pageInsights)
        contentHost.addView(pageSystem)

        root.addView(contentHost)
        root.addView(buildBottomNav())
        setContentView(root)
        selectTab(0)

        handleIncomingIntent(intent)
        if (prefs.enabled && hasUsageAccess()) {
            CollectorService.start(this)
            Scheduler.schedule(this)
        }
    }

    override fun onStart() {
        super.onStart()
        getSharedPreferences(LocalSessionStore.PREF_NAME, MODE_PRIVATE).registerOnSharedPreferenceChangeListener(sessionChanges)
    }

    override fun onStop() {
        super.onStop()
        getSharedPreferences(LocalSessionStore.PREF_NAME, MODE_PRIVATE).unregisterOnSharedPreferenceChangeListener(sessionChanges)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent != null) {
            setIntent(intent)
            handleIncomingIntent(intent)
        }
    }

    override fun onResume() {
        super.onResume()
        LanDiscovery.start(this) { newUrl ->
            runOnUiThread {
                lanInput.setText(newUrl)
                lanMetaText.text = "mDNS 已自动发现 PC：$newUrl"
                refreshAll()
            }
        }
        refreshAll()
        uiHandler.removeCallbacks(autoRefreshRunnable)
        uiHandler.postDelayed(autoRefreshRunnable, 8000L)
        Thread {
            val flushed = LanDirectClient.flushPendingOutbox(this)
            HealthConnectBridge.syncIfPermitted(this)
            if (flushed > 0) {
                runOnUiThread {
                    HyperIslandHub.showCaptureReceipt(this, "离线队列已同步", "已自动补传 $flushed 条记录到 PC")
                    refreshOutboxBanner()
                }
            }
        }.start()
    }

    override fun onPause() {
        super.onPause()
        uiHandler.removeCallbacks(tickRunnable)
        uiHandler.removeCallbacks(autoRefreshRunnable)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_PICK_IMAGE && resultCode == RESULT_OK) {
            val uri = data?.data ?: return
            uploadImageUri(uri, "手机相册摘录")
        }
    }

    private fun d(v: Int): Int = dp(this, v)

    // ==================== Intent 入口路由 ====================
    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        if (intent.action == Intent.ACTION_SEND && intent.type?.startsWith("image/") == true) {
            val uri = if (Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (uri != null) {
                val hint = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim() ?: "手机分享截图"
                uploadImageUri(uri, hint)
            }
            return
        }
        if (intent.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val shared = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim() ?: ""
            val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim() ?: ""
            if (shared.isNotBlank()) {
                val combined = if (subject.isNotBlank()) "【$subject】$shared" else shared
                toast("端侧整理中并同步至 PC…")
                Thread {
                    val structured = OnDeviceBrain.structureNote(this, combined)
                    if (structured.kind == CaptureKind.KNOWLEDGE && structured.reviewQuestion.isNotBlank()) {
                        UsageDb(this).upsertSingleStudyCard(
                            StudyCard(
                                artifactId = "local_${System.currentTimeMillis()}",
                                title = structured.title,
                                prompt = structured.reviewQuestion,
                                notePreview = structured.bullets.joinToString("；").take(180),
                                modeHint = "2m",
                                stabilityDays = 1.0,
                                isDelayedCheck = false,
                            )
                        )
                    }
                    val (ok, msg) = LanDirectClient.sendMobileVoiceNote(this, text = structured.markdown)
                    runOnUiThread {
                        val badge = "【${structured.kind.label} · ${structured.direction}】${structured.title}"
                        HyperIslandHub.showCaptureReceipt(this, if (ok) "已整理并入库" else "已端侧整理（待回连同步）", badge)
                        toast(if (ok) "$badge · $msg" else "$badge（已离线保存）")
                        latestStudyPack = LanDirectClient.cachedStudyPack(this)
                        renderStudyPackCard()
                        refreshOutboxBanner()
                    }
                }.start()
            }
            return
        }
        if (intent.getBooleanExtra(EXTRA_START_VOICE, false)) {
            intent.removeExtra(EXTRA_START_VOICE)
            selectTab(0)
            toggleVoiceCapture()
            return
        }
        if (intent.getBooleanExtra(JitaiGuard.EXTRA_OPEN_FEYNMAN, false)) {
            intent.removeExtra(JitaiGuard.EXTRA_OPEN_FEYNMAN)
            selectTab(0)
            openFeynmanDialog()
            return
        }
        if (intent.getBooleanExtra(JitaiGuard.EXTRA_OPEN_STUDY, false)) {
            intent.removeExtra(JitaiGuard.EXTRA_OPEN_STUDY)
            selectTab(0)
            openFragmentedStudyHub()
            return
        }
        if (intent.getBooleanExtra(JitaiGuard.EXTRA_OPEN_BLOCKER, false)) {
            intent.removeExtra(JitaiGuard.EXTRA_OPEN_BLOCKER)
            selectTab(0)
            openTaskBlockerDialog()
            return
        }
        val rawUri = intent.dataString ?: return
        if (rawUri.startsWith("studyguard://pair")) {
            applyPairCode(rawUri)
        }
    }

    // ==================== 底部胶囊导航 ====================
    private fun buildBottomNav(): View {
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(UiTokens.SURFACE)
            setPadding(d(16), d(10), d(16), d(12))
            elevation = d(6).toFloat()
        }
        val labels = listOf("今日", "学习", "洞察", "我的")
        navTabs.clear()
        labels.forEachIndexed { idx, label ->
            val tab = TextView(this).apply {
                text = label
                textSize = 14f
                typeface = UiTokens.SANS_BOLD
                gravity = Gravity.CENTER
                setPadding(d(12), d(10), d(12), d(10))
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginStart = d(4)
                    marginEnd = d(4)
                }
                setOnClickListener {
                    it.tapHaptic()
                    selectTab(idx)
                }
            }
            navTabs += tab
            wrap.addView(tab)
        }
        return wrap
    }

    private fun selectTab(index: Int) {
        currentTab = index
        pageToday.visibility = if (index == 0) View.VISIBLE else View.GONE
        pageStudy.visibility = if (index == 1) View.VISIBLE else View.GONE
        pageInsights.visibility = if (index == 2) View.VISIBLE else View.GONE
        pageSystem.visibility = if (index == 3) View.VISIBLE else View.GONE
        when (index) {
            0 -> pageToday.animateTabEnter()
            1 -> pageStudy.animateTabEnter()
            2 -> pageInsights.animateTabEnter()
            3 -> pageSystem.animateTabEnter()
        }
        navTabs.forEachIndexed { i, tv ->
            val active = i == index
            tv.setTextColor(if (active) UiTokens.ON_DARK else UiTokens.MUTED)
            tv.background = roundedSurface(
                this,
                fill = if (active) UiTokens.INK else Color.TRANSPARENT,
                radiusDp = 24,
                ripple = true,
            )
        }
        if (index == 1) refreshStudyTab()
        if (index == 2) refreshInsightsTab()
        if (index == 3) refreshSystemTab()
    }

    // ==================== Tab 1：今日（核心主屏） ====================
    private fun buildTodayTab(): ScrollView {
        val scroll = ScrollView(this)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(18), d(18), d(18), d(24))
        }

        // 顶栏
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(16)
            }
        }
        val brandCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        brandCol.addView(TextView(this).apply {
            text = "StudyGuard"
            textSize = 24f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.INK)
        })
        brandCol.addView(TextView(this).apply {
            text = "5.0 · 随身成长伙伴"
            textSize = 12f
            setTextColor(UiTokens.MUTED)
        })
        header.addView(brandCol)

        topStatusPill = TextView(this).apply {
            text = "● 同步中"
            textSize = 12f
            typeface = UiTokens.SANS_MED
            setTextColor(UiTokens.INK)
            setPadding(d(12), d(6), d(12), d(6))
            background = roundedSurface(this@MainActivity, UiTokens.SURFACE, 20, UiTokens.BORDER, 1f, ripple = true)
            setOnClickListener {
                it.tapHaptic()
                refreshAll(showToast = true)
            }
        }
        header.addView(topStatusPill)
        col.addView(header)
        col.addView(auroraMark(138))

        // Explicit choice, never auto-start an experiment, a timer or data sharing.
        val lastEntry=getSharedPreferences("sg_daily_entry_local",MODE_PRIVATE)
        val choices=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL}
        fun openEntry(route:String){lastEntry.edit().putString("last",route).apply()
            startActivity(Intent(this,if(route=="tasks")SharedTaskActivity::class.java else PocketTrialActivity::class.java))}
        listOf("继续我的事" to null,"试一个方向" to "growth","只管待办" to "tasks").forEach{(caption,route)->
            choices.addView(Button(this).apply{text=caption;textSize=13f;isAllCaps=false;setOnClickListener{
                if(route!=null)openEntry(route) else {val last=lastEntry.getString("last",null)
                    if(last!=null)openEntry(last) else android.app.AlertDialog.Builder(this@MainActivity).setTitle("选择今天的入口")
                        .setItems(arrayOf("本机挑战","只管待办")){_,i->openEntry(if(i==0)"growth" else "tasks")}.show()
                }
            }},LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,1f))
        };col.addView(choices)
        // Hero 黑曜石主卡
        val hero = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(22), d(20), d(22), d(20))
            background = roundedSurface(this@MainActivity, UiTokens.INK, 24)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(14)
            }
        }
        heroEyebrow = TextView(this).apply {
            text = "SHARED FREE TIME"
            textSize = 11f
            typeface = UiTokens.MONO
            setTextColor(UiTokens.ON_DARK_MUTED)
        }
        hero.addView(heroEyebrow)

        val numRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            setPadding(0, d(6), 0, d(4))
        }
        heroPrimaryVal = TextView(this).apply {
            text = "—"
            textSize = 46f
            typeface = UiTokens.MONO
            setTextColor(UiTokens.ON_DARK)
        }
        heroUnit = TextView(this).apply {
            text = " 分钟"
            textSize = 16f
            setTextColor(UiTokens.ON_DARK_MUTED)
            setPadding(d(4), 0, 0, d(8))
        }
        numRow.addView(heroPrimaryVal)
        numRow.addView(heroUnit)
        hero.addView(numRow)

        heroSubMeta = TextView(this).apply {
            text = "正在连接 PC / 云账本…"
            textSize = 12.5f
            setTextColor(UiTokens.ON_DARK_MUTED)
        }
        hero.addView(heroSubMeta)

        heroProgress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            progressTintList = ColorStateList.valueOf(Color.parseColor("#4ADE80"))
            progressBackgroundTintList = ColorStateList.valueOf(UiTokens.INK_SOFT)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, d(6)).apply {
                topMargin = d(12)
            }
        }
        hero.addView(heroProgress)

        heroAlertBanner = TextView(this).apply {
            visibility = View.GONE
            textSize = 12f
            setTextColor(Color.parseColor("#FDE68A"))
            setPadding(d(12), d(8), d(12), d(8))
            background = roundedSurface(this@MainActivity, Color.parseColor("#2B2418"), 12)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = d(12)
            }
        }
        hero.addView(heroAlertBanner)
        col.addView(hero)

        // 专注 & 休息上岛控制条（空闲态）
        sessionBarIdle = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(14)
            }
        }
        sessionBarIdle.addView(makeChipBtn("▶ 专注 25 分", UiTokens.SAGE, UiTokens.ON_DARK) { startLocalSession("focus", "深度专注", 25) })
        sessionBarIdle.addView(makeChipBtn("▶ 专注 45 分", UiTokens.SURFACE, UiTokens.INK, UiTokens.BORDER) { startLocalSession("focus", "长时心流", 45) })
        sessionBarIdle.addView(makeChipBtn("☕ 休 5 分", UiTokens.AMBER_SOFT, UiTokens.AMBER, null, isLast = true) { startLocalSession("break", "安心休息", 5) })
        col.addView(sessionBarIdle)

        // 专注 & 休息进行中控制条（上岛中）
        sessionBarRunning = LinearLayout(this).apply {
            visibility = View.GONE
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(d(16), d(12), d(12), d(12))
            background = roundedSurface(this@MainActivity, UiTokens.SAGE_SOFT, 16)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(14)
            }
        }
        sessionRunningLabel = TextView(this).apply {
            text = "超级岛实时计时中"
            textSize = 13.5f
            typeface = UiTokens.SANS_MED
            setTextColor(UiTokens.SAGE)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val stopSessBtn = TextView(this).apply {
            text = "⏹ 结束"
            textSize = 13f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.ON_DARK)
            setPadding(d(14), d(8), d(14), d(8))
            background = roundedSurface(this@MainActivity, UiTokens.INK, 14, ripple = true)
            setOnClickListener {
                it.tapHaptic()
                LocalSessionStore.clear(this@MainActivity)
                HyperIslandHub.dismissIsland(this@MainActivity)
                renderHeroAndSession()
                toast("已结束当前计时并收起超级岛")
            }
        }
        sessionBarRunning.addView(sessionRunningLabel)
        sessionBarRunning.addView(stopSessBtn)
        col.addView(sessionBarRunning)

        // 5.1 跨端任务接续卡（展示电脑当前项目 / 下一步微行动 + 手机接续专注 / 随时记疑问）
        taskHandoffCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(16), d(14), d(16), d(14))
            background = roundedSurface(this@MainActivity, UiTokens.SURFACE, 18, UiTokens.BORDER)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(14)
            }
        }
        taskHandoffCard.addView(TextView(this).apply {
            text = "跨端接续 · 接下来最值得做"
            textSize = 11.5f
            typeface = UiTokens.SANS_MED
            setTextColor(UiTokens.MUTED)
        })
        taskHandoffTitle = TextView(this).apply {
            text = "等待同步电脑端学习任务…"
            textSize = 15.5f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.INK)
            setPadding(0, d(4), 0, d(4))
        }
        taskHandoffMeta = TextView(this).apply {
            text = "连回 PC 后自动同步当前项目与待复习卡片"
            textSize = 12.5f
            setTextColor(UiTokens.MUTED)
            setPadding(0, 0, 0, d(10))
        }
        val handoffActions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        handoffActions.addView(makeChipBtn("🚀 接续 10 分", UiTokens.INK, UiTokens.ON_DARK) { startMicroTaskFromHandoff() })
        handoffActions.addView(makeChipBtn("❓ 记疑问给电脑", UiTokens.SURFACE, UiTokens.INK, UiTokens.BORDER, isLast = true) { openTaskBlockerDialog() })
        taskHandoffCard.addView(taskHandoffTitle)
        taskHandoffCard.addView(taskHandoffMeta)
        taskHandoffCard.addView(handoffActions)
        col.addView(taskHandoffCard)

        // 随身三环 2x2 行动网格
        col.addView(sectionLabel("随身三环 · 零摩擦入口"))
        val gridRow1 = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(10)
            }
        }
        val (voiceCard, vTitle, vSub) = makeActionTile("🎙 随身语音", "离线转写 · 识生活事件", UiTokens.SURFACE) { toggleVoiceCapture() }
        voiceCardTitle = vTitle
        voiceCardSub = vSub
        val (feynmanCard, sTitle, sSub) = makeActionTile("🧠 碎片学习", "FSRS 离线复习 · 费曼", UiTokens.SURFACE, isEnd = true) { openSuggestedStudy() }
        feynmanCard.setOnLongClickListener { openFragmentedStudyHub(); true }
        studyCardTitle = sTitle
        studyCardSub = sSub
        gridRow1.addView(voiceCard)
        gridRow1.addView(feynmanCard)
        col.addView(gridRow1)

        val gridRow2 = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(14)
            }
        }
        val (photoCard, _, _) = makeActionTile("📷 拍图入库", "截图/书页 → Obsidian", UiTokens.SURFACE) { pickImageForVisionNote() }
        val (lifeCard, _, _) = makeActionTile("✨ 生活状态", "感冒/出差/DDL 保护", UiTokens.SURFACE, isEnd = true) { openLifeContextDialog() }
        gridRow2.addView(photoCard)
        gridRow2.addView(lifeCard)
        col.addView(gridRow2)

        // 离线待同步横幅（默认隐藏，有未同步项时浮现）
        outboxBanner = LinearLayout(this).apply {
            visibility = View.GONE
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(d(16), d(12), d(14), d(12))
            background = roundedSurface(this@MainActivity, UiTokens.AMBER_SOFT, 16)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(10)
            }
        }
        outboxText = TextView(this).apply {
            textSize = 13f
            setTextColor(UiTokens.AMBER)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val flushBtn = TextView(this).apply {
            text = "立即同步"
            textSize = 12.5f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.ON_DARK)
            setPadding(d(12), d(6), d(12), d(6))
            background = roundedSurface(this@MainActivity, UiTokens.AMBER, 12, ripple = true)
            setOnClickListener {
                it.tapHaptic()
                Thread {
                    val n = LanDirectClient.flushPendingOutbox(this@MainActivity)
                    runOnUiThread {
                        toast(if (n > 0) "已补传 $n 条离线记录到 PC" else "暂未连上 PC，继续保留在离线队列")
                        refreshOutboxBanner()
                    }
                }.start()
            }
        }
        outboxBanner.addView(outboxText)
        outboxBanner.addView(flushBtn)
        col.addView(outboxBanner)

        scroll.addView(col)
        return scroll
    }

    // ==================== Tab 2：学习（碎片化 FSRS + 日常费曼 + 盲区 + 微任务） ====================
    private fun buildStudyTab(): ScrollView {
        val scroll = ScrollView(this)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(18), d(18), d(18), d(24))
        }
        col.addView(pageTitle("随身学习", "FSRS 离线复习 · 日常费曼 · 跨端接续"))

        col.addView(Button(this).apply { text = "我的任务 · 手机/电脑共享 · 工牌"; setOnClickListener { startActivity(Intent(this@MainActivity, SharedTaskActivity::class.java)) } })
        col.addView(Button(this).apply { text = "本机挑战 · 试一次，再换个场景"; setOnClickListener { startActivity(Intent(this@MainActivity, PocketTrialActivity::class.java)) } })

        studyHeaderMeta = TextView(this).apply {
            text = "正在加载今日复习包…"
            textSize = 13f
            setTextColor(UiTokens.MUTED)
            setPadding(0, 0, 0, d(12))
        }
        col.addView(studyHeaderMeta)

        val modeRow1 = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(10)
            }
        }
        val (m30, _, _) = makeActionTile("⚡ 30 秒速记", "FSRS 卡片评分", UiTokens.SURFACE) {
            val cards = (latestStudyPack ?: LanDirectClient.cachedStudyPack(this)).dueCards
            if (cards.isEmpty()) toast("今日 FSRS 卡片已全部巩固") else openFsrsCardDialog(cards, 0, "fsrs")
        }
        val (m2, _, _) = makeActionTile("🗣 2 分钟费曼", "日常口述 · 不限额度", UiTokens.SURFACE, isEnd = true) {
            val target = (latestStudyPack ?: LanDirectClient.cachedStudyPack(this)).dueCards.firstOrNull()
            if (target == null) openFeynmanDialog() else openDailyFeynmanDialog(target)
        }
        modeRow1.addView(m30)
        modeRow1.addView(m2)
        col.addView(modeRow1)

        val modeRow2 = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(14)
            }
        }
        val (m5, _, _) = makeActionTile("🎯 5 分钟盲区", "延迟复查 / 薄弱点", UiTokens.SURFACE) {
            val cards = (latestStudyPack ?: LanDirectClient.cachedStudyPack(this)).dueCards
            val blind = cards.filter { it.modeHint == "5m" || it.isDelayedCheck }
            val list = if (blind.isNotEmpty()) blind else cards
            if (list.isEmpty()) toast("当前暂无知识盲区") else openFsrsCardDialog(list, 0, "blindspot")
        }
        val (m10, _, _) = makeActionTile("🚀 10 分钟微任务", "接续电脑端下一步", UiTokens.SURFACE, isEnd = true) {
            startMicroTaskFromHandoff()
        }
        modeRow2.addView(m5)
        modeRow2.addView(m10)
        col.addView(modeRow2)

        val listCard = makeCard()
        listCard.addView(cardHeading("📚 今日待巩固知识点（离线可用）"))
        studyCardListBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, d(8), 0, 0)
        }
        listCard.addView(studyCardListBox)
        col.addView(listCard)

        scroll.addView(col)
        return scroll
    }

    private fun refreshStudyTab() {
        val pack = latestStudyPack ?: LanDirectClient.cachedStudyPack(this)
        latestStudyPack = pack
        studyHeaderMeta.text = if (pack.dueCards.isEmpty()) {
            "🎉 今日待复习知识点已全部清零 · 可随时分享新文章生成离线卡片"
        } else {
            "今日共 ${pack.dueCards.size} 项待巩固 · 预计 ${pack.estimatedMin} 分钟（${if (pack.offlineCached) "离线缓存" else "已同步 PC"}）"
        }
        studyCardListBox.removeAllViews()
        if (pack.dueCards.isEmpty()) {
            studyCardListBox.addView(TextView(this).apply {
                text = "暂无待复习卡片。连回 PC 或分享学习资料后会自动生成复习包。"
                textSize = 13f
                setTextColor(UiTokens.MUTED)
            })
            return
        }
        pack.dueCards.forEachIndexed { idx, card ->
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(d(12), d(10), d(12), d(10))
                background = roundedSurface(this@MainActivity, UiTokens.BG, 14, UiTokens.BORDER, ripple = true)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = d(8)
                }
                setOnClickListener {
                    it.tapHaptic()
                    openFsrsCardDialog(pack.dueCards, idx, "fsrs")
                }
            }
            val tag = if (card.isDelayedCheck) "延迟复查" else "稳定度 ${String.format("%.1f", card.stabilityDays)} 天"
            row.addView(TextView(this).apply {
                text = "${card.title}  ·  $tag"
                textSize = 14f
                typeface = UiTokens.SANS_BOLD
                setTextColor(UiTokens.INK)
            })
            row.addView(TextView(this).apply {
                text = card.prompt
                textSize = 12.5f
                setTextColor(UiTokens.MUTED)
                maxLines = 2
                setPadding(0, d(4), 0, 0)
            })
            studyCardListBox.addView(row)
        }
    }

    // ==================== Tab 3：洞察（生理节奏 + 超级岛 + 体征 + 用量） ====================
    private fun buildInsightsTab(): ScrollView {
        val scroll = ScrollView(this)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(18), d(18), d(18), d(24))
        }
        col.addView(pageTitle("洞察与体征", "生理学习节奏 · 端侧 AI · 今日用量"))

        // 卡片 0：5.4 生理状态驱动的学习节奏建议 + 主观疲劳校正
        val paceCard = makeCard()
        paceCard.addView(cardHeading("🌿 生理节奏与疲劳校正"))
        paceAdviceTitle = TextView(this).apply {
            text = "标准节律模式 · 推荐专注 25 分钟"
            textSize = 14.5f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.SAGE)
            setPadding(0, d(6), 0, d(4))
        }
        paceAdviceBody = TextView(this).apply {
            text = "正在结合睡眠、体征与你的主观状态生成建议…"
            textSize = 13f
            setTextColor(UiTokens.MUTED)
            setPadding(0, 0, 0, d(10))
        }
        paceCard.addView(paceAdviceTitle)
        paceCard.addView(paceAdviceBody)
        val fatigueRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        fatigueRow.addView(makeChipBtn("⚡ 充沛", UiTokens.SAGE_SOFT, UiTokens.SAGE) { submitSubjectiveFatigue(1) })
        fatigueRow.addView(makeChipBtn("🙂 一般", UiTokens.SURFACE_SOFT, UiTokens.INK) { submitSubjectiveFatigue(3) })
        fatigueRow.addView(makeChipBtn("😮‍💨 偏累", UiTokens.AMBER_SOFT, UiTokens.AMBER, isLast = true) { submitSubjectiveFatigue(4) })
        paceCard.addView(fatigueRow)
        col.addView(paceCard)

        // 卡片 1：HyperOS 4.0 超级岛中枢
        val islandCard = makeCard()
        islandCard.addView(cardHeading("🏝 HyperOS 4.0 超级岛 / 实时通知"))
        islandStatusText = TextView(this).apply {
            textSize = 13f
            setTextColor(UiTokens.MUTED)
            setPadding(0, d(6), 0, d(12))
        }
        islandCard.addView(islandStatusText)
        val islandRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        islandRow.addView(makeChipBtn("🏝 测试消耗提醒", UiTokens.INK, UiTokens.ON_DARK) {
            HyperIslandHub.showBudgetPulseIsland(this, if (latestRemainMin >= 0) latestRemainMin else 107, "演示娱乐应用", 15)
            toast("已发送余额消耗超级岛，15 秒后将自动收起")
        })
        islandRow.addView(makeChipBtn("⚙️ 超级岛权限", UiTokens.SURFACE_SOFT, UiTokens.INK, isLast = true) {
            HyperIslandHub.openPromotedNotificationSettings(this)
        })
        islandCard.addView(islandRow)
        col.addView(islandCard)

        // 卡片 2：Health Connect 体征快照
        val healthCard = makeCard()
        healthCard.addView(cardHeading("❤️ 体征与 Health Connect"))
        healthSummaryText = TextView(this).apply {
            text = "正在检查系统 Health Connect…"
            textSize = 13.5f
            setTextColor(UiTokens.INK)
            setPadding(0, d(6), 0, d(10))
        }
        healthCard.addView(healthSummaryText)
        healthAuthBtn = Button(this).apply {
            text = "一键授权 Health Connect（心率 / 睡眠 / 步数）"
            isAllCaps = false
            textSize = 13f
            typeface = UiTokens.SANS_MED
            setTextColor(UiTokens.ON_DARK)
            background = roundedSurface(this@MainActivity, UiTokens.SAGE, 14, ripple = true)
            setOnClickListener {
                it.tapHaptic()
                HealthConnectBridge.openPermissionsSettings(this@MainActivity)
            }
        }
        healthCard.addView(healthAuthBtn)
        col.addView(healthCard)

        // 卡片 3：今日手机应用消费榜
        val usageCard = makeCard()
        usageCard.addView(cardHeading("📱 今日手机应用足迹"))
        usageSummaryText = TextView(this).apply {
            text = "统计中…"
            textSize = 12.5f
            setTextColor(UiTokens.MUTED)
            setPadding(0, d(4), 0, d(12))
        }
        usageCard.addView(usageSummaryText)
        usageListBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        usageCard.addView(usageListBox)
        col.addView(usageCard)

        scroll.addView(col)
        return scroll
    }

    // ==================== Tab 3：连接（权限体检 + PC 直连 + 高级折叠） ====================
    private lateinit var resetInsightPanel: () -> Unit

    private fun buildSystemTab(): ScrollView {
        val scroll = ScrollView(this)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(18), d(18), d(18), d(24))
        }
        col.addView(pageTitle("连接与系统", "零维护局域网 / Tailscale · 一键权限体检"))
        val analysis = PhoneInsights.settings(this)
        val insightSwitches = mutableListOf<android.widget.CheckBox>()
        col.addView(sectionLabel("电脑本地 AI · 每小时加密发送所选摘要"))
        col.addView(TextView(this).apply {
            text = "仅发给配对电脑，默认保留最新一份。独立于原有用量和健康同步。"
        })
        val info = TextView(this)
        fun refreshInsightStatus() {
            info.text = if (analysis.contains("key")) analysis.getString("status", "已配对，请选择采集项") else "请先用新版桌面二维码配对"
        }
        refreshInsightStatus()
        resetInsightPanel = {
            insightSwitches.forEach { it.isChecked = false }
            refreshInsightStatus()
        }
        col.addView(info)
        for ((key, label) in listOf("usage" to "今日应用时长、启动、前 12 包名、逐时切换与解锁亮屏次数",
            "device" to "电量、充电、省电、亮屏、计费网络与专注状态", "health" to "已授权的近 24 小时步数、睡眠与心率",
            "archive" to "允许电脑归档所选摘要（不含包名）：采样 30 天、每日统计 365 天、周月报告长期保留，可在电脑清除")) {
            col.addView(android.widget.CheckBox(this).apply {
                text = label
                insightSwitches.add(this)
                isChecked = analysis.getBoolean(key, false)
                setOnCheckedChangeListener { button, checked ->
                    if (checked && !analysis.contains("key")) {
                        button.isChecked = false
                        toast("请先扫描新版桌面配对码")
                    } else analysis.edit().putBoolean(key, checked).remove("next").apply()
                }
            })
        }
        col.addView(android.widget.Button(this).apply {
            text = "立即发送所选摘要"
            setOnClickListener {
                Thread {
                    val status = PhoneInsights.sync(applicationContext, manual = true)
                    runOnUiThread { info.text = status }
                }.start()
            }
        })

        // 卡片 1：核心权限体检
        val permCard = makeCard()
        permCard.addView(cardHeading("🛡️ 核心权限体检"))
        permListBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, d(8), 0, 0)
        }
        permCard.addView(permListBox)
        col.addView(permCard)

        // 卡片 2：PC 局域网 / Tailscale 直连
        val lanCard = makeCard()
        lanCard.addView(cardHeading("🔗 PC 局域网 / Tailscale 直连"))
        lanMetaText = TextView(this).apply {
            text = "支持同 Wi-Fi（mDNS 自动发现）或 Tailscale 100.x.x.x / *.ts.net"
            textSize = 12f
            setTextColor(UiTokens.MUTED)
            setPadding(0, d(4), 0, d(10))
        }
        lanCard.addView(lanMetaText)
        lanInput = makeEditText("http://192.168.x.x:39100 或 http://100.x.x.x:39100", prefs.pcLanUrl)
        lanCard.addView(lanInput)

        val lanBtnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = d(10)
            }
        }
        lanBtnRow.addView(makeChipBtn("保存地址", UiTokens.INK, UiTokens.ON_DARK) {
            val v = lanInput.text.toString().trim().trimEnd('/')
            prefs.pcLanUrl = v
            prefs.enabled = true
            toast("已保存 PC 地址")
            refreshAll()
        })
        lanBtnRow.addView(makeChipBtn("粘贴配对码", UiTokens.SURFACE_SOFT, UiTokens.INK) { promptPairUriDialog() })
        lanBtnRow.addView(makeChipBtn("立即同步", UiTokens.SAGE_SOFT, UiTokens.SAGE, isLast = true) { triggerManualSync() })
        lanCard.addView(lanBtnRow)
        lanCard.addView(android.widget.CheckBox(this).apply {
            text = "与电脑共享学习提醒额度"
            isChecked = SharedLearningTips.enabled(context)
            setOnClickListener {
                if (!SharedLearningTips.setEnabled(context, isChecked)) {
                    isChecked = false
                    toast("请先用局域网 IPv4 地址与电脑配对")
                }
            }
        })
        lanCard.addView(TextView(this).apply {
            text = "默认关闭。开启后，普通学习提醒需电脑放行；电脑离线、未开启共享或配对变化时暂停。仅传请求编号和通知接收状态，不传正文。更换配对后请重新开关。"
            textSize = 12f
            setTextColor(UiTokens.MUTED)
        })
        col.addView(lanCard)

        // 卡片 3：高级折叠区（云 Relay & BLE 手表传感器）
        val advCard = makeCard()
        advancedToggleBtn = TextView(this).apply {
            text = "⚙️ 高级设置：云 Relay 中转 & BLE 传感器  ▾"
            textSize = 14f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.INK)
            setPadding(0, d(2), 0, d(2))
            setOnClickListener {
                it.tapHaptic()
                val show = advancedSection.visibility != View.VISIBLE
                advancedSection.visibility = if (show) View.VISIBLE else View.GONE
                text = if (show) "⚙️ 高级设置：云 Relay 中转 & BLE 传感器  ▴" else "⚙️ 高级设置：云 Relay 中转 & BLE 传感器  ▾"
            }
        }
        advCard.addView(advancedToggleBtn)

        advancedSection = LinearLayout(this).apply {
            visibility = View.GONE
            orientation = LinearLayout.VERTICAL
            setPadding(0, d(12), 0, 0)
        }
        relayUrlInput = makeEditText("Relay 地址（如 https://lianyue.fun/studyguard）", prefs.serverUrl)
        relayDeviceInput = makeEditText("设备名（如 xiaomi-15）", prefs.deviceId)
        relayTokenInput = makeEditText("Relay Token", prefs.token, isPassword = true)
        advancedSection.addView(relayUrlInput)
        advancedSection.addView(spacer(8))
        advancedSection.addView(relayDeviceInput)
        advancedSection.addView(spacer(8))
        advancedSection.addView(relayTokenInput)
        advancedSection.addView(spacer(10))

        val relayRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        relayRow.addView(makeChipBtn("保存 Relay 配置", UiTokens.INK, UiTokens.ON_DARK) {
            prefs.serverUrl = relayUrlInput.text.toString().trim().trimEnd('/')
            prefs.deviceId = relayDeviceInput.text.toString().trim()
            prefs.token = relayTokenInput.text.toString().trim()
            prefs.enabled = true
            if (hasUsageAccess()) {
                CollectorService.start(this)
                Scheduler.schedule(this)
            }
            toast("已保存 Relay 配置")
            refreshAll()
        })
        relayRow.addView(makeChipBtn("扫描 BLE 传感器", UiTokens.SURFACE_SOFT, UiTokens.INK, isLast = true) { scanBleSensors() })
        advancedSection.addView(relayRow)

        bleStatusText = TextView(this).apply {
            textSize = 12f
            setTextColor(UiTokens.MUTED)
            setPadding(0, d(10), 0, 0)
        }
        advancedSection.addView(bleStatusText)
        advCard.addView(advancedSection)
        col.addView(advCard)

        scroll.addView(col)
        return scroll
    }

    // ==================== 业务交互：专注/休息上岛、语音、费曼、拍图、生活事件 ====================
    private fun startLocalSession(kind: String, label: String, minutes: Int) {
        LocalSessionStore.start(this, kind, label, minutes)
        renderStudyPackCard()
        renderHeroAndSession()
        uiHandler.removeCallbacks(tickRunnable)
        uiHandler.postDelayed(tickRunnable, 1000L)
        toast("已开启「$label（${minutes}分钟）」并推送上超级岛")
    }

    private fun renderHeroAndSession() {
        val active = LocalSessionStore.current(this)
        if (active != null) {
            val remainSec = ((active.endMs - System.currentTimeMillis()) / 1000L).coerceAtLeast(0L)
            val totalSec = ((active.endMs - active.startMs) / 1000L).coerceAtLeast(60L)
            val pct = (((totalSec - remainSec) * 100L) / totalSec).toInt().coerceIn(0, 100)
            heroEyebrow.text = if (active.kind == "focus") "FOCUS FLOW · 超级岛实时中" else "REST BREAK · 安心休息中"
            heroPrimaryVal.text = String.format("%02d:%02d", remainSec / 60, remainSec % 60)
            heroUnit.text = ""
            heroSubMeta.text = "${active.label} · 共享自由时间 ${if (latestRemainMin >= 0) "$latestRemainMin 分钟" else "同步中"}"
            heroProgress.animateProgressTo(pct)
            heroProgress.progressTintList = ColorStateList.valueOf(
                if (active.kind == "focus") Color.parseColor("#4ADE80") else Color.parseColor("#FBBF24")
            )
            sessionBarIdle.visibility = View.GONE
            sessionBarRunning.visibility = View.VISIBLE
            sessionRunningLabel.text = "${active.label} · 剩余 ${remainSec / 60} 分 ${remainSec % 60} 秒"
            return
        }

        sessionBarIdle.visibility = View.VISIBLE
        sessionBarRunning.visibility = View.GONE
        heroEyebrow.text = "SHARED FREE TIME · $latestSourceLabel"
        heroPrimaryVal.text = if (latestRemainMin >= 0) latestRemainMin.toString() else "—"
        heroUnit.text = if (latestRemainMin >= 0) " 分钟" else ""
        heroSubMeta.text = if (latestUpdatedText.isNotBlank()) latestUpdatedText else "点击右上角状态胶囊刷新账本"
        val pct = if (latestRemainMin >= 0) ((latestRemainMin.coerceAtMost(200) * 100) / 200) else 0
        heroProgress.animateProgressTo(pct)
        heroProgress.progressTintList = ColorStateList.valueOf(
            if (latestRemainMin in 0..15) Color.parseColor("#FB923C") else Color.parseColor("#4ADE80")
        )

        if (!hasUsageAccess()) {
            heroAlertBanner.text = "⚠ 尚未授予「使用情况访问权限」，请切到「连接」一键开启"
            heroAlertBanner.visibility = View.VISIBLE
        } else if (latestRemainMin in 0..15) {
            heroAlertBanner.text = if (latestRemainMin <= 0) "⚠ 自由时间已归零，点下方「费曼解锁」可换 +10 分钟" else "⚠ 自由时间仅剩 $latestRemainMin 分钟，注意把握节奏"
            heroAlertBanner.visibility = View.VISIBLE
        } else {
            heroAlertBanner.visibility = View.GONE
        }
    }

    private fun refreshAll(showToast: Boolean = false, silent: Boolean = false) {
        if (!silent) topStatusPill.text = "● 同步中"
        renderHeroAndSession()
        refreshOutboxBanner()
        Thread {
            val policy = LanDirectClient.fetchPolicy(this)
            val studyPack = LanDirectClient.fetchStudyPack(this)
            val relayQuota = if (prefs.serverUrl.isNotBlank() && prefs.token.isBlank().not()) {
                try { QuotaClient.fetch(prefs) } catch (_: Exception) { null }
            } else null
            val estimate = LanDirectClient.quotaEstimate(this)

            val remain = when {
                estimate.estimatedRemainMin != null && estimate.pendingBatches > 0 ->
                    Math.round(estimate.estimatedRemainMin).toInt()
                policy != null -> Math.round(policy.remainMin).toInt()
                relayQuota != null -> Math.round(relayQuota.remainMin).toInt()
                estimate.confirmedRemainMin != null -> Math.round(estimate.confirmedRemainMin).toInt()
                else -> -1
            }
            val source = when {
                policy != null && estimate.pendingBatches > 0 -> "本地估算（待确认 ${estimate.pendingBatches} 批）"
                policy != null -> "局域网直连"
                relayQuota != null -> "云中转同步"
                estimate.confirmedRemainMin != null -> "本地估算（离线缓存）"
                else -> "离线模式"
            }
            if (relayQuota != null) {
                if (relayQuota.pcLanUrl.isNotBlank() && prefs.pcLanUrl.isBlank()) prefs.pcLanUrl = relayQuota.pcLanUrl
                if (relayQuota.pcToken.isNotBlank() && prefs.pcToken.isBlank()) prefs.pcToken = relayQuota.pcToken
            }
            if (remain >= 0) QuotaWidgetProvider.updateAll(this, remain)

            runOnUiThread {
                latestRemainMin = remain
                latestSourceLabel = source
                latestStudyPack = studyPack
                renderStudyPackCard()
                val syncTimeFmt = if (prefs.lastSyncAt > 0L) {
                    Instant.ofEpochMilli(prefs.lastSyncAt).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("HH:mm"))
                } else {
                    Instant.now().atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("HH:mm"))
                }
                val errTail = prefs.lastSyncError.trim().takeIf { it.isNotBlank() }?.let { " · 失败：$it" } ?: ""
                latestUpdatedText = when {
                    estimate.confirmedRemainMin != null && estimate.pendingBatches > 0 ->
                        "PC 确认 ${Math.round(estimate.confirmedRemainMin)} 分 / 本地估算 $remain 分 · 上次同步 $syncTimeFmt$errTail"
                    remain >= 0 -> "已通过 $source 同步 · $syncTimeFmt$errTail"
                    errTail.isNotBlank() -> "未连上 PC$errTail"
                    else -> "未连上 PC（可在「连接」页配对）"
                }
                topStatusPill.text = if (remain >= 0) "● $source" else "○ 离线"
                topStatusPill.setTextColor(if (remain >= 0 && estimate.pendingBatches == 0) UiTokens.SAGE else UiTokens.MUTED)
                renderHeroAndSession()
                refreshOutboxBanner()
                if (currentTab == 1) refreshStudyTab()
                if (currentTab == 2) refreshInsightsTab()
                if (currentTab == 3) refreshSystemTab()
                if (showToast) toast(if (remain >= 0) "账本已刷新（剩余 $remain 分钟）" else "暂未连上 PC")
            }
        }.start()
    }

    private fun refreshOutboxBanner() {
        val db = UsageDb(this)
        val actionCount = try { db.countPendingActions() } catch (_: Exception) { 0 }
        val usageCount = try { db.pendingLanUsageCount() } catch (_: Exception) { 0 }
        val total = actionCount + usageCount
        if (total > 0) {
            outboxBanner.visibility = View.VISIBLE
            val parts = mutableListOf<String>()
            if (usageCount > 0) parts += "${usageCount} 批用量"
            if (actionCount > 0) parts += "${actionCount} 条操作"
            val errHint = prefs.lastSyncError.trim().takeIf { it.isNotBlank() }?.let { "（$it）" } ?: ""
            outboxText.text = "📦 待补传：${parts.joinToString(" + ")}$errHint"
        } else {
            outboxBanner.visibility = View.GONE
        }
    }

    private fun submitSubjectiveFatigue(level: Int) {
        HealthAdvisor.setFatigue(this, level)
        toast("已记录今日主观状态：${HealthAdvisor.fatigueText(level)}")
        refreshInsightsTab()
        Thread {
            LanDirectClient.pushHealthSnapshot(this, subjectiveFatigue = level)
        }.start()
    }

    private fun refreshInsightsTab() {
        val initAdvice = HealthAdvisor.computeAdvice(this, null, null, null)
        paceAdviceTitle.text = "${initAdvice.intensityLabel} · 建议专注 ${initAdvice.recommendedFocusMin} 分钟（主观：${initAdvice.fatigueLabel}）"
        paceAdviceBody.text = initAdvice.message

        val promoted = HyperIslandHub.canPostPromoted(this)
        val caps = OnDeviceBrain.probeCapabilities(this)
        islandStatusText.text = buildString {
            append(if (HyperIslandHub.isHyperOs()) "已识别小米 HyperOS（Android ${Build.VERSION.RELEASE} / API ${Build.VERSION.SDK_INT}）\n" else "Android ${Build.VERSION.RELEASE}（API ${Build.VERSION.SDK_INT}）\n")
            append(if (promoted) "✓ 系统实时通知 / 超级岛权限已就绪\n" else "⚠ 系统实时通知权限未开启，请点右侧按钮授权\n")
            append(caps.summaryText())
        }

        val hcPerm = HealthConnectBridge.hasAnyPermission(this)
        healthAuthBtn.visibility = if (hcPerm) View.GONE else View.VISIBLE
        if (!hcPerm) {
            healthSummaryText.text = "尚未授权读取心率、睡眠与步数。授权后将自动融合至 PC 精力准备度模型。"
        } else {
            healthSummaryText.text = "正在读取最近 24 小时体征…"
            Thread {
                val snap = HealthConnectBridge.readRecentSnapshot(this)
                val advice = HealthAdvisor.computeAdvice(this, snap?.sleepHours, snap?.heartRate, snap?.steps)
                runOnUiThread {
                    paceAdviceTitle.text = "${advice.intensityLabel} · 建议专注 ${advice.recommendedFocusMin} 分钟（主观：${advice.fatigueLabel}）"
                    paceAdviceBody.text = advice.message
                    if (snap == null || (snap.heartRate == null && snap.sleepHours == null && snap.steps == null)) {
                        healthSummaryText.text = "✓ 已授权 Health Connect（近 24 小时暂无新记录）"
                    } else {
                        val parts = mutableListOf<String>()
                        snap.heartRate?.let { parts += "心率 ${it.toInt()} bpm" }
                        snap.sleepHours?.let { parts += String.format("睡眠 %.1f h", it) }
                        snap.steps?.let { parts += "步数 ${it}" }
                        healthSummaryText.text = "✓ " + parts.joinToString("  ·  ")
                    }
                }
            }.start()
        }

        val rows = try { SyncCoordinator.todayRows(this) } catch (_: Exception) { emptyList() }
        val sorted = rows.sortedByDescending { it.seconds }
        val totalSec = sorted.sumOf { it.seconds }
        usageSummaryText.text = "今日累计前台使用 ${fmtSec(totalSec)} · 共 ${sorted.size} 个应用"
        usageListBox.removeAllViews()
        if (sorted.isEmpty()) {
            usageListBox.addView(TextView(this).apply {
                text = if (hasUsageAccess()) "今日暂无前台用量记录" else "尚未授予使用情况访问权限"
                textSize = 13f
                setTextColor(UiTokens.MUTED)
            })
            return
        }
        val maxSec = sorted.first().seconds.coerceAtLeast(1L)
        for (r in sorted.take(12)) {
            val rowBox = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(0, d(6), 0, d(6))
            }
            val topLine = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            topLine.addView(TextView(this).apply {
                text = r.label.ifBlank { r.pkg.substringAfterLast('.') }
                textSize = 13.5f
                typeface = UiTokens.SANS_MED
                setTextColor(UiTokens.INK)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            })
            topLine.addView(TextView(this).apply {
                text = fmtSec(r.seconds)
                textSize = 12.5f
                typeface = UiTokens.MONO
                setTextColor(UiTokens.MUTED)
            })
            val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
                max = 1000
                progress = ((r.seconds * 1000L) / maxSec).toInt().coerceIn(25, 1000)
                progressTintList = ColorStateList.valueOf(UiTokens.INK)
                progressBackgroundTintList = ColorStateList.valueOf(UiTokens.SURFACE_SOFT)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, d(5)).apply { topMargin = d(5) }
            }
            rowBox.addView(topLine)
            rowBox.addView(bar)
            usageListBox.addView(rowBox)
        }
    }

    private fun refreshSystemTab() {
        lanInput.setText(prefs.pcLanUrl)
        relayUrlInput.setText(prefs.serverUrl)
        relayDeviceInput.setText(prefs.deviceId)
        relayTokenInput.setText(prefs.token)
        bleStatusText.text = if (prefs.pairedBleMac.isNotBlank()) "已配对 BLE：${prefs.pairedBleName}（${prefs.pairedBleMac}）" else "尚未配对蓝牙传感器"

        permListBox.removeAllViews()
        val pm = getSystemService(PowerManager::class.java)
        val dozeOk = pm != null && pm.isIgnoringBatteryOptimizations(packageName)
        val notifOk = Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        val promotedOk = HyperIslandHub.canPostPromoted(this)
        val micOk = Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val hcOk = HealthConnectBridge.hasAnyPermission(this)

        addPermRow("使用情况访问（统计应用时长）", hasUsageAccess()) {
            startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
        }
        addPermRow("后台无限制保活（防杀后台）", dozeOk) {
            try {
                startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            } catch (_: Exception) {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
        }
        addPermRow("通知与 HyperOS 超级岛权限", notifOk && promotedOk) {
            if (!notifOk && Build.VERSION.SDK_INT >= 33) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4101)
            } else {
                HyperIslandHub.openPromotedNotificationSettings(this)
            }
        }
        addPermRow("麦克风权限（随身语音副脑）", micOk) {
            if (Build.VERSION.SDK_INT >= 23) requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 4102)
        }
        addPermRow("Health Connect（睡眠 / 心率 / 步数）", hcOk) {
            HealthConnectBridge.openPermissionsSettings(this)
        }
        val lanPermOk = LocalNetworkGate.hasAccess(this)
        addPermRow(LocalNetworkGate.statusSummary(this), lanPermOk) {
            if (!LocalNetworkGate.requestIfNeeded(this)) {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
                startActivity(intent)
            }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == LocalNetworkGate.REQ_CODE_LOCAL_NETWORK) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (granted) {
                prefs.lastSyncError = ""
                LanDiscovery.start(this)
                Thread {
                    LanDirectClient.flushLanUsageOutbox(this)
                    LanDirectClient.flushPendingOutbox(this)
                    runOnUiThread { refreshAll(showToast = true) }
                }.start()
            } else {
                prefs.lastSyncError = "局域网权限被拒绝，已保持离线队列模式"
                refreshOutboxBanner()
                refreshSystemTab()
            }
        }
    }

    private fun addPermRow(label: String, granted: Boolean, onClick: () -> Unit) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, d(8), 0, d(8))
            setOnClickListener {
                it.tapHaptic()
                onClick()
            }
        }
        row.addView(TextView(this).apply {
            text = label
            textSize = 13.5f
            setTextColor(UiTokens.INK)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        row.addView(TextView(this).apply {
            text = if (granted) "✓ 已就绪" else "去开启"
            textSize = 12f
            typeface = UiTokens.SANS_BOLD
            setTextColor(if (granted) UiTokens.SAGE else UiTokens.DANGER)
            setPadding(d(10), d(4), d(10), d(4))
            background = roundedSurface(
                this@MainActivity,
                fill = if (granted) UiTokens.SAGE_SOFT else UiTokens.DANGER_SOFT,
                radiusDp = 12,
            )
        })
        permListBox.addView(row)
    }

    private fun toggleVoiceCapture() {
        if (onDeviceRecognizer != null && voiceRecording) {
            onDeviceRecognizer?.stopListening()
            voiceRecording = false
            voiceStartMs = 0L
            voiceCardTitle.text = "🎙 随身语音"
            voiceCardSub.text = "离线转写 · 识生活事件"
            return
        }
        if (voiceRecording) {
            voiceRecording = false
            voiceStartMs = 0L
            voiceCardTitle.text = "⏳ 转写上传中…"
            voiceCardSub.text = "正在发给 PC 副脑"
            val file = voiceFile
            try { voiceRecorder?.stop() } catch (_: Exception) {} finally {
                try { voiceRecorder?.release() } catch (_: Exception) {}
                voiceRecorder = null
            }
            if (file == null || !file.exists() || file.length() <= 0L) {
                voiceCardTitle.text = "🎙 随身语音"
                voiceCardSub.text = "离线转写 · 识生活事件"
                toast("未录到有效语音")
                return
            }
            Thread {
                val b64 = try { Base64.encodeToString(file.readBytes(), Base64.NO_WRAP) } catch (_: Exception) { "" }
                file.delete()
                val (ok, msg) = LanDirectClient.sendMobileVoiceNote(this, audioBase64 = b64, mimeType = "audio/mp4")
                runOnUiThread {
                    voiceCardTitle.text = "🎙 随身语音"
                    voiceCardSub.text = "离线转写 · 识生活事件"
                    if (ok) HyperIslandHub.showCaptureReceipt(this, "语音已转写入库", msg)
                    toast(if (ok) "已转写：$msg" else msg)
                    refreshOutboxBanner()
                }
            }.start()
            return
        }
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 4102)
            return
        }
        if (prefs.pcLanUrl.isBlank() && startOnDeviceVoiceFallback()) return
        try {
            val outFile = File(cacheDir, "sg_voice_${System.currentTimeMillis()}.m4a")
            val rec = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else @Suppress("DEPRECATION") MediaRecorder()
            rec.setAudioSource(MediaRecorder.AudioSource.MIC)
            rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            rec.setAudioSamplingRate(16000)
            rec.setOutputFile(outFile.absolutePath)
            rec.prepare()
            rec.start()
            voiceRecorder = rec
            voiceFile = outFile
            voiceRecording = true
            voiceStartMs = System.currentTimeMillis()
            voiceCardTitle.text = "● 录音中 1s"
            voiceCardSub.text = "再次点击结束并发送"
            uiHandler.removeCallbacks(tickRunnable)
            uiHandler.postDelayed(tickRunnable, 1000L)
        } catch (e: Exception) {
            toast("无法启动录音：${e.message}")
        }
    }

    private fun startOnDeviceVoiceFallback(): Boolean {
        if (Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(this)) return false
        return try {
            onDeviceRecognizer?.destroy()
            val sr = SpeechRecognizer.createOnDeviceSpeechRecognizer(this)
            onDeviceRecognizer = sr
            sr.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    voiceRecording = true
                    voiceCardTitle.text = "● 端侧聆听中…"
                    voiceCardSub.text = "离线语音转文字"
                }
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    voiceRecording = false
                    voiceCardTitle.text = "🎙 随身语音"
                    voiceCardSub.text = "离线转写 · 识生活事件"
                }
                override fun onError(error: Int) {
                    voiceRecording = false
                    voiceCardTitle.text = "🎙 随身语音"
                    voiceCardSub.text = "离线转写 · 识生活事件"
                    toast("端侧离线语音未听清（code $error）")
                }
                override fun onResults(results: Bundle?) {
                    voiceRecording = false
                    voiceCardTitle.text = "🎙 随身语音"
                    voiceCardSub.text = "离线转写 · 识生活事件"
                    val spoken = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim() ?: ""
                    if (spoken.isNotBlank()) {
                        Thread {
                            val (ok, msg) = LanDirectClient.sendMobileVoiceNote(this@MainActivity, text = spoken)
                            runOnUiThread {
                                toast(if (ok) "端侧已入库：$msg" else msg)
                                refreshOutboxBanner()
                            }
                        }.start()
                    }
                }
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            }
            sr.startListening(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun openSuggestedStudy() {
        val pack = latestStudyPack ?: LanDirectClient.cachedStudyPack(this)
        when (pack.suggestion(LocalSessionStore.current(this) != null)) {
            StudyAction.WEAK -> openFsrsCardDialog(pack.blindspots, 0, mode = "blindspot")
            StudyAction.REVIEW -> openFsrsCardDialog(pack.dueCards, 0, mode = "fsrs")
            StudyAction.RESUME -> startMicroTaskFromHandoff()
            StudyAction.ONGOING, StudyAction.CHOOSE -> openFragmentedStudyHub()
        }
    }

    private fun renderStudyPackCard() {
        val pack = latestStudyPack ?: LanDirectClient.cachedStudyPack(this)
        latestStudyPack = pack
        val due = pack.dueCards.size
        val action = pack.suggestion(LocalSessionStore.current(this) != null)
        studyCardTitle.text = action.label
        val count = if (action == StudyAction.WEAK) pack.blindspots.size else due
        studyCardSub.text = (if (count > 0) "$count 项 · " else "") + "长按选模式"

        val task = pack.activeTask
        if (task != null && (task.title.isNotBlank() || task.nextConcreteStep.isNotBlank())) {
            val statusTag = when {
                pack.offlineCached -> "离线缓存 · "
                task.pcFocusRunning -> "● 电脑专注中 · "
                else -> ""
            }
            taskHandoffTitle.text = "$statusTag${task.nextConcreteStep.ifBlank { task.title }}"
            val metaParts = mutableListOf<String>()
            if (task.title.isNotBlank() && task.title != task.nextConcreteStep) metaParts += "项目：${task.title}"
            if (task.milestoneProgress.isNotBlank()) metaParts += "里程碑 ${task.milestoneProgress}"
            if (task.currentBlocker.isNotBlank()) metaParts += "当前卡点：${task.currentBlocker}"
            taskHandoffMeta.text = metaParts.joinToString(" · ").ifBlank {
                if (pack.offlineCached) "已加载本地离线任务缓存" else "已与电脑端实时接续"
            }
        } else {
            taskHandoffTitle.text = if (due > 0) "先花 ${pack.estimatedMin} 分钟巩固 $due 个知识点" else "开启一轮 10 分钟随身微任务"
            taskHandoffMeta.text = if (pack.offlineCached) "离线可用 · 连回 PC 后自动同步最新学习计划" else "电脑端暂无活跃项目，可随时记录学习疑问"
        }
    }

    private fun startMicroTaskFromHandoff() {
        val task = (latestStudyPack ?: LanDirectClient.cachedStudyPack(this)).activeTask
        if (LocalSessionStore.current(this) != null) return toast("已有计时，保留当前进度")
        if (task?.pcFocusRunning == true) return toast("电脑计时尚未到期，已保留原计时")
        val title = task?.nextConcreteStep?.ifBlank { task.title }?.ifBlank { "10 分钟微任务" } ?: "10 分钟微任务"
        startLocalSession("focus", title, 10)
        Thread {
            LanDirectClient.sendTaskHandoff(
                this,
                action = "sync_focus",
                text = title,
                projectId = task?.projectId ?: "",
                title = title,
                durationMin = 10,
                enqueueOnFail = false,
            )
        }.start()
    }

    private fun openTaskBlockerDialog() {
        val task = (latestStudyPack ?: LanDirectClient.cachedStudyPack(this)).activeTask
        val input = EditText(this).apply {
            hint = "记下路上想到的疑问或卡点，回到电脑自动进入待解决列表"
            minLines = 2
            gravity = Gravity.TOP or Gravity.START
        }
        AlertDialog.Builder(this)
            .setTitle("❓ 记录学习疑问给电脑")
            .setView(input)
            .setPositiveButton("同步到电脑") { _, _ ->
                val text = input.text.toString().trim()
                if (text.isBlank()) {
                    toast("请先输入疑问内容")
                    return@setPositiveButton
                }
                Thread {
                    val (ok, msg) = LanDirectClient.sendTaskHandoff(
                        this,
                        action = "report_blocker",
                        text = text,
                        projectId = task?.projectId ?: "",
                    )
                    runOnUiThread {
                        toast(msg)
                        refreshOutboxBanner()
                        if (ok) refreshAll(silent = true)
                    }
                }.start()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun openFragmentedStudyHub() {
        val pack = latestStudyPack ?: LanDirectClient.cachedStudyPack(this)
        val cards = pack.dueCards
        val blindspots = pack.blindspots
        val items = arrayOf(
            "⚡ 30 秒速记（FSRS 待复习 ${cards.size} 项 · 离线可用）",
            "🗣 2 分钟费曼口述（日常巩固 · 不限额度）",
            "🎯 5 分钟知识盲区（薄弱点 / 延迟复查 ${blindspots.size} 项）",
            "🚀 10 分钟微任务（接续 PC 当前项目）",
            "🔓 费曼解锁娱乐额度（通关 +10 分钟）",
        )
        AlertDialog.Builder(this)
            .setTitle("🧠 碎片化学习终端")
            .setItems(items) { _, which ->
                when (which) {
                    0 -> {
                        if (cards.isEmpty()) toast("今日 FSRS 卡片已全部复习完成！")
                        else openFsrsCardDialog(cards, 0, mode = "fsrs")
                    }
                    1 -> {
                        val target = cards.firstOrNull()
                        if (target == null) openFeynmanDialog()
                        else openDailyFeynmanDialog(target)
                    }
                    2 -> {
                        val list = if (blindspots.isNotEmpty()) blindspots else cards
                        if (list.isEmpty()) toast("当前没有待解决的知识盲区")
                        else openFsrsCardDialog(list, 0, mode = "blindspot")
                    }
                    3 -> startMicroTaskFromHandoff()
                    4 -> openFeynmanDialog()
                }
            }
            .show()
    }

    private fun openFsrsCardDialog(cards: List<StudyCard>, index: Int, mode: String) {
        if (index >= cards.size) {
            toast("🎉 本轮 ${cards.size} 张卡片已全部巩固完成！")
            renderStudyPackCard()
            refreshOutboxBanner()
            return
        }
        val card = cards[index]
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(20), d(14), d(20), d(8))
        }
        val badge = if (card.isDelayedCheck) "【延迟复查】" else "【稳定度 ${String.format("%.1f", card.stabilityDays)} 天】"
        box.addView(TextView(this).apply {
            text = "$badge (${index + 1}/${cards.size})"
            textSize = 12f
            setTextColor(UiTokens.MUTED)
        })
        box.addView(TextView(this).apply {
            text = card.prompt.ifBlank { "请回忆「${card.title}」的核心机制：" }
            textSize = 15f
            setTextColor(UiTokens.INK)
            setPadding(0, d(8), 0, d(10))
        })
        if (card.notePreview.isNotBlank()) {
            val hintView = TextView(this).apply {
                text = "参考笔记：${card.notePreview}"
                textSize = 13f
                setTextColor(UiTokens.SAGE)
                visibility = View.GONE
                setPadding(0, d(6), 0, d(6))
            }
            val revealBtn = TextView(this).apply {
                text = "👁 点击查看提示要点"
                textSize = 12.5f
                typeface = UiTokens.SANS_MED
                setTextColor(UiTokens.AMBER)
                setOnClickListener {
                    hintView.visibility = View.VISIBLE
                    it.visibility = View.GONE
                }
            }
            box.addView(revealBtn)
            box.addView(hintView)
        }

        fun submitRating(rating: Int) {
            Thread {
                val (_, msg) = LanDirectClient.submitStudyReview(this, card.artifactId, mode = mode, rating = rating)
                runOnUiThread {
                    toast(msg)
                    latestStudyPack = LanDirectClient.cachedStudyPack(this)
                    renderStudyPackCard()
                    refreshOutboxBanner()
                    openFsrsCardDialog(cards, index + 1, mode)
                }
            }.start()
        }

        AlertDialog.Builder(this)
            .setTitle("🧠 ${card.title}")
            .setView(box)
            .setPositiveButton("很熟悉") { _, _ -> submitRating(4) }
            .setNeutralButton("有印象") { _, _ -> submitRating(3) }
            .setNegativeButton("忘记了") { _, _ -> submitRating(1) }
            .show()
    }

    private fun openDailyFeynmanDialog(card: StudyCard) {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(20), d(14), d(20), d(6))
        }
        box.addView(TextView(this).apply {
            text = card.prompt.ifBlank { "请用 2 分钟大白话向新手讲清「${card.title}」：" }
            textSize = 14.5f
            setTextColor(UiTokens.INK)
            setPadding(0, 0, 0, d(10))
        })
        val input = EditText(this).apply {
            hint = "日常费曼口述/文字复述（离线也可提交，回连自动评分与更新 FSRS）"
            minLines = 3
            gravity = Gravity.TOP or Gravity.START
        }
        box.addView(input)

        AlertDialog.Builder(this)
            .setTitle("🗣 日常费曼 · ${card.title}")
            .setView(box)
            .setPositiveButton("提交复述") { _, _ ->
                val ans = input.text.toString().trim()
                if (ans.length < 4) {
                    toast("请至少输入 4 个字")
                    return@setPositiveButton
                }
                Thread {
                    val (_, msg) = LanDirectClient.submitStudyReview(
                        this,
                        artifactId = card.artifactId,
                        mode = "feynman",
                        rating = 3,
                        answer = ans,
                    )
                    runOnUiThread {
                        toast(msg)
                        latestStudyPack = LanDirectClient.cachedStudyPack(this)
                        renderStudyPackCard()
                        refreshOutboxBanner()
                    }
                }.start()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun openFeynmanDialog() {
        toast("正在拉取费曼复习题…")
        Thread {
            val data = LanDirectClient.fetchFeynmanCandidate(this)
            runOnUiThread {
                if (data == null || !data.optBoolean("ok", false)) {
                    toast("暂无题目，请先在「连接」页配对 PC")
                    return@runOnUiThread
                }
                val candidate = data.optJSONObject("candidate") ?: data
                val artifactId = candidate.optString("id", candidate.optString("artifactId", ""))
                val title = candidate.optString("questTitle", candidate.optString("title", "碎片费曼复习"))
                val question = data.optString("question", candidate.optString("quizQuestion", "请用大白话复述你最近学到的核心概念："))

                val box = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(d(20), d(14), d(20), d(6))
                }
                box.addView(TextView(this).apply {
                    text = question
                    textSize = 14.5f
                    setTextColor(UiTokens.INK)
                    setPadding(0, 0, 0, d(10))
                })
                val input = EditText(this).apply {
                    hint = "用大白话写出核心理解（通过即 +10 分钟自由时间）"
                    minLines = 3
                    gravity = Gravity.TOP or Gravity.START
                }
                box.addView(input)

                AlertDialog.Builder(this)
                    .setTitle("🔓 $title")
                    .setView(box)
                    .setPositiveButton("提交验收") { _, _ ->
                        val ans = input.text.toString().trim()
                        if (ans.length < 4) {
                            toast("请至少写 4 个字再提交")
                            return@setPositiveButton
                        }
                        Thread {
                            val (passed, feedback) = LanDirectClient.submitFeynmanUnlock(this, artifactId, question, ans)
                            runOnUiThread {
                                toast(feedback)
                                refreshOutboxBanner()
                                if (passed) refreshAll()
                            }
                        }.start()
                    }
                    .setNegativeButton("取消", null)
                    .show()
            }
        }.start()
    }

    private fun openLifeContextDialog() {
        val presets = arrayOf(
            "🤒 身体不适 / 感冒（开启 3 天温柔保护）",
            "🚄 出差 / 外出奔波（开启 3 天温柔保护）",
            "🔥 冲刺 DDL（提高心流聚焦保护）",
            "✏️ 自定义生活状态或灵感随记…",
        )
        AlertDialog.Builder(this)
            .setTitle("✨ 告诉副脑你最近的生活状态")
            .setItems(presets) { _, which ->
                when (which) {
                    0 -> sendQuickTextNote("这周身体有点不舒服感冒了，请开启温柔保护")
                    1 -> sendQuickTextNote("这几天出差在外，请开启温柔保护")
                    2 -> sendQuickTextNote("这周正在冲刺重要 DDL，减少打扰保持专注")
                    3 -> {
                        val input = EditText(this).apply { hint = "输入状态或灵感，自动同步 PC 副脑" }
                        AlertDialog.Builder(this)
                            .setTitle("自定义随身记忆")
                            .setView(input)
                            .setPositiveButton("发送") { _, _ ->
                                val t = input.text.toString().trim()
                                if (t.isNotBlank()) sendQuickTextNote(t)
                            }
                            .setNegativeButton("取消", null)
                            .show()
                    }
                }
            }
            .show()
    }

    private fun sendQuickTextNote(text: String) {
        toast("端侧智能整理并同步中…")
        Thread {
            val structured = OnDeviceBrain.structureNote(this, text)
            if (structured.kind == CaptureKind.KNOWLEDGE && structured.reviewQuestion.isNotBlank()) {
                UsageDb(this).upsertSingleStudyCard(
                    StudyCard(
                        artifactId = "local_${System.currentTimeMillis()}",
                        title = structured.title,
                        prompt = structured.reviewQuestion,
                        notePreview = structured.bullets.joinToString("；").take(180),
                        modeHint = "2m",
                        stabilityDays = 1.0,
                        isDelayedCheck = false,
                    )
                )
            }
            val (ok, msg) = LanDirectClient.sendMobileVoiceNote(this, text = structured.markdown)
            runOnUiThread {
                val badge = "【${structured.kind.label} · ${structured.direction}】${structured.title}"
                HyperIslandHub.showCaptureReceipt(this, if (ok) "已整理并同步 PC" else "已端侧整理（离线队列）", badge)
                toast(if (ok) "$badge · $msg" else "$badge（$msg）")
                latestStudyPack = LanDirectClient.cachedStudyPack(this)
                renderStudyPackCard()
                refreshOutboxBanner()
            }
        }.start()
    }

    private fun pickImageForVisionNote() {
        val pick = Intent(Intent.ACTION_GET_CONTENT).apply {
            type = "image/*"
            addCategory(Intent.CATEGORY_OPENABLE)
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(Intent.createChooser(pick, "选择书页或截图入库 Obsidian"), REQ_PICK_IMAGE)
        } catch (e: Exception) {
            toast("无法打开图库：${e.message}")
        }
    }

    private fun uploadImageUri(uri: Uri, hint: String) {
        toast("正在压缩并发送图片至 PC 多模态提炼…")
        Thread {
            val dataUrl = encodeSharedImageToDataUrl(uri)
            val ok = if (dataUrl.isNotBlank()) LanDirectClient.uploadVisionNote(this, dataUrl, hint) else false
            runOnUiThread {
                if (ok) HyperIslandHub.showCaptureReceipt(this, "图片已提炼入库 Obsidian", hint)
                toast(if (ok) "图片已发送至 PC 多模态入库 Obsidian" else "当前离线，图片已暂存队列待回连同步")
                refreshOutboxBanner()
            }
        }.start()
    }

    private fun promptPairUriDialog() {
        val input = EditText(this).apply { hint = "粘贴 studyguard://pair?... 配对码" }
        AlertDialog.Builder(this)
            .setTitle("粘贴局域网配对码")
            .setView(input)
            .setPositiveButton("配对") { _, _ ->
                val raw = input.text.toString().trim()
                if (raw.isNotBlank()) applyPairCode(raw)
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun applyPairCode(rawUri: String) {
        Thread {
            val paired = LanDirectClient.applyPairUri(this, rawUri)
            runOnUiThread {
                if (paired) {
                    resetInsightPanel()
                    toast("配对成功，已连接 PC")
                    if (hasUsageAccess()) {
                        CollectorService.start(this)
                        Scheduler.schedule(this)
                    }
                    refreshAll()
                } else {
                    toast("配对失败或配对码已过期，请在 PC 重新生成")
                }
            }
        }.start()
    }

    private fun triggerManualSync() {
        toast("正在同步用量与离线队列…")
        Thread {
            val r = SyncCoordinator.run(this)
            val flushed = LanDirectClient.flushPendingOutbox(this)
            HealthConnectBridge.syncIfPermitted(this)
            runOnUiThread {
                val extra = if (flushed > 0) " · 补传 $flushed 条队列" else ""
                toast((if (r.ok) "${r.msg}（${r.collectedSec / 60} 分）" else r.msg) + extra)
                refreshAll()
            }
        }.start()
    }

    private fun scanBleSensors() {
        toast("正在扫描附近蓝牙健康/环境传感器（7 秒）…")
        BleSensorBridge.scanNearby(this, 7000L) { hits, err ->
            runOnUiThread {
                if (!err.isNullOrBlank()) {
                    toast("BLE 扫描失败：$err")
                    return@runOnUiThread
                }
                if (hits.isEmpty()) {
                    toast("未扫描到支持的蓝牙传感器")
                    return@runOnUiThread
                }
                val labels = hits.map { "${it.name} (${it.mac}) ${it.rssi}dBm" }.toTypedArray()
                AlertDialog.Builder(this)
                    .setTitle("选择要同步的 BLE 设备")
                    .setItems(labels) { _, idx ->
                        val pick = hits[idx]
                        prefs.pairedBleMac = pick.mac
                        prefs.pairedBleName = pick.name
                        Thread {
                            val (ok, msg) = BleSensorBridge.pushToPc(prefs, pick)
                            runOnUiThread {
                                toast(if (ok) "BLE 已推送：$msg" else "推送失败：$msg")
                                refreshSystemTab()
                            }
                        }.start()
                    }
                    .show()
            }
        }
    }

    private fun encodeSharedImageToDataUrl(uri: Uri): String {
        return try {
            val rawBitmap = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) } ?: return ""
            val maxEdge = 1600
            val scale = minOf(1f, maxEdge.toFloat() / maxOf(rawBitmap.width, rawBitmap.height).toFloat())
            val bmp = if (scale < 0.99f) {
                Bitmap.createScaledBitmap(
                    rawBitmap,
                    (rawBitmap.width * scale).toInt().coerceAtLeast(1),
                    (rawBitmap.height * scale).toInt().coerceAtLeast(1),
                    true,
                )
            } else rawBitmap
            val baos = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 82, baos)
            if (bmp !== rawBitmap) bmp.recycle()
            rawBitmap.recycle()
            "data:image/jpeg;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
        } catch (_: Exception) {
            ""
        }
    }

    private fun hasUsageAccess(): Boolean = UsageCollector(this, prefs, UsageDb(this)).hasUsageAccess()

    // ==================== 轻量 UI 构造助手 ====================
    private fun auroraMark(size: Int) = AuroraMark(this).apply {
        layoutParams = LinearLayout.LayoutParams(d(size), d(size)).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            bottomMargin = d(14)
        }
    }

    private fun pageTitle(title: String, sub: String): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = d(16)
        }
        addView(auroraMark(92))
        addView(TextView(this@MainActivity).apply {
            text = title
            textSize = 24f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.INK)
        })
        addView(TextView(this@MainActivity).apply {
            text = sub
            textSize = 12.5f
            setTextColor(UiTokens.MUTED)
            setPadding(0, d(2), 0, 0)
        })
    }

    private fun sectionLabel(text: String): View = TextView(this).apply {
        this.text = text
        textSize = 12f
        typeface = UiTokens.SANS_BOLD
        setTextColor(UiTokens.MUTED)
        setPadding(d(4), d(2), 0, d(8))
    }

    private fun makeCard(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(d(18), d(16), d(18), d(16))
        background = roundedSurface(this@MainActivity, UiTokens.SURFACE, 20, UiTokens.BORDER, 1f)
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = d(14)
        }
    }

    private fun cardHeading(text: String): View = TextView(this).apply {
        this.text = text
        textSize = 15f
        typeface = UiTokens.SANS_BOLD
        setTextColor(UiTokens.INK)
    }

    private fun makeChipBtn(
        label: String,
        fill: Int,
        textColor: Int,
        stroke: Int? = null,
        isLast: Boolean = false,
        onClick: () -> Unit,
    ): TextView = TextView(this).apply {
        text = label
        textSize = 13f
        typeface = UiTokens.SANS_BOLD
        gravity = Gravity.CENTER
        setTextColor(textColor)
        setPadding(d(10), d(11), d(10), d(11))
        background = roundedSurface(this@MainActivity, fill, 16, stroke, 1f, ripple = true)
        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            if (!isLast) marginEnd = d(8)
        }
        setOnClickListener {
            it.tapHaptic()
            onClick()
        }
    }

    private fun makeActionTile(
        title: String,
        sub: String,
        fill: Int,
        isEnd: Boolean = false,
        onClick: () -> Unit,
    ): Triple<LinearLayout, TextView, TextView> {
        val tView = TextView(this).apply {
            text = title
            textSize = 15f
            typeface = UiTokens.SANS_BOLD
            setTextColor(UiTokens.INK)
        }
        val sView = TextView(this).apply {
            text = sub
            textSize = 12f
            setTextColor(UiTokens.MUTED)
            setPadding(0, d(4), 0, 0)
        }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(16), d(16), d(16), d(16))
            background = roundedSurface(this@MainActivity, fill, 20, UiTokens.BORDER, 1f, ripple = true)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                if (!isEnd) marginEnd = d(10)
            }
            addView(tView)
            addView(sView)
            setOnClickListener {
                it.tapHaptic()
                onClick()
            }
        }
        return Triple(box, tView, sView)
    }

    private fun makeEditText(hintStr: String, initial: String, isPassword: Boolean = false): EditText = EditText(this).apply {
        hint = hintStr
        setText(initial)
        textSize = 13.5f
        setTextColor(UiTokens.INK)
        setHintTextColor(UiTokens.MUTED)
        setPadding(d(14), d(11), d(14), d(11))
        background = roundedSurface(this@MainActivity, UiTokens.BG, 14, UiTokens.BORDER, 1f)
        if (isPassword) inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
    }

    private fun spacer(dpHeight: Int): View = View(this).apply {
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, d(dpHeight))
    }

    private fun fmtSec(sec: Long): String {
        val s = sec.coerceAtLeast(0L)
        if (s < 60L) return "${s} 秒"
        val m = s / 60L
        val h = m / 60L
        val rm = m % 60L
        return if (h > 0L) "${h} 小时 ${rm} 分" else "${m} 分钟"
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }

    companion object {
        const val EXTRA_START_VOICE = "extra_start_voice"
        private const val REQ_PICK_IMAGE = 4201
    }
}
