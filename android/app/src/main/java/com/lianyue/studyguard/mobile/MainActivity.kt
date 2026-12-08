package com.lianyue.studyguard.mobile

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale

// StudyGuard 3.0 手机端：底部三标签（宿主 / 用量 / 设置）的随身系统面板
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private val notePrefs by lazy { getSharedPreferences("sg_mobile_notes", Context.MODE_PRIVATE) }

    // 底部标签与页面容器
    private lateinit var pageHost: ScrollView
    private lateinit var pageUsage: ScrollView
    private lateinit var pageSettings: ScrollView
    private lateinit var tabHost: TextView
    private lateinit var tabUsage: TextView
    private lateinit var tabSettings: TextView
    private var currentTab = 0

    // Tab 1: 宿主首页
    private lateinit var heroEyebrow: TextView
    private lateinit var heroRemain: TextView
    private lateinit var heroUnit: TextView
    private lateinit var heroBadge: TextView
    private lateinit var heroMeta: TextView
    private lateinit var heroUpdated: TextView
    private lateinit var heroBar: ProgressBar
    private lateinit var heroAlert: TextView
    private lateinit var questsContainer: LinearLayout
    private lateinit var attrsTitleText: TextView
    private lateinit var attrsContainer: LinearLayout
    private lateinit var quickStatusText: TextView
    private lateinit var notesContainer: LinearLayout

    // 手机端实时推进倒计时
    private data class PhoneActiveSession(val title: String, val startedAtMs: Long, val endAtMs: Long)
    private var activeSession: PhoneActiveSession? = null
    private var lastQuota: QuotaSnapshot? = null
    private val uiHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val tickRunnable = object : Runnable {
        override fun run() {
            if (activeSession != null) {
                renderHeroCard()
                uiHandler.postDelayed(this, 1000)
            }
        }
    }

    // Tab 2: 用量依据页
    private lateinit var usageSummaryText: TextView
    private lateinit var usageListContainer: LinearLayout

    // Tab 3: 设置与配对页
    private lateinit var server: EditText
    private lateinit var device: EditText
    private lateinit var token: EditText
    private lateinit var enabled: CheckBox
    private lateinit var permStatusText: TextView

    private val serif: Typeface = Typeface.create("serif", Typeface.NORMAL)
    private val serifBold: Typeface = Typeface.create("serif", Typeface.BOLD)
    private val mono: Typeface = Typeface.MONOSPACE

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = PaperDrawable(resources.displayMetrics.density)
            // Android 15/16 (API 35/36) 强制 Edge-to-Edge 系统栏避让
            setOnApplyWindowInsetsListener { v, insets ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                } else {
                    @Suppress("DEPRECATION")
                    v.setPadding(
                        insets.systemWindowInsetLeft,
                        insets.systemWindowInsetTop,
                        insets.systemWindowInsetRight,
                        insets.systemWindowInsetBottom
                    )
                }
                insets
            }
        }

        val contentHost = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }

        pageHost = buildHostTab()
        pageUsage = buildUsageTab()
        pageSettings = buildSettingsTab()

        contentHost.addView(pageHost)
        contentHost.addView(pageUsage)
        contentHost.addView(pageSettings)
        root.addView(contentHost)
        root.addView(buildBottomNav())

        setContentView(root)
        selectTab(0)
        handlePairIntent(intent)

        if (prefs.enabled && hasUsageAccess()) {
            CollectorService.start(this)
            Scheduler.schedule(this)
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent != null) {
            setIntent(intent)
            handlePairIntent(intent)
        }
    }

    private fun handlePairIntent(intent: Intent?) {
        val raw = intent?.dataString ?: return
        Thread {
            val paired = LanDirectClient.applyPairUri(this, raw)
            runOnUiThread {
                if (paired) {
                    Toast.makeText(this, "扫码配对成功，已连接局域网 PC", Toast.LENGTH_LONG).show()
                    if (hasUsageAccess()) {
                        CollectorService.start(this)
                        Scheduler.schedule(this)
                    }
                    refresh()
                    refreshQuota()
                } else {
                    Toast.makeText(this, "配对失败，请在 PC 重新生成二维码后再扫", Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }

    override fun onResume() {
        super.onResume()
        refresh()
        refreshQuota()
    }

    override fun onPause() {
        super.onPause()
        uiHandler.removeCallbacks(tickRunnable)
    }

    private fun d(v: Int): Int = dp(this, v)

    private fun buildBottomNav(): View {
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.parseColor("#FAF8F2"))
            setPadding(d(12), d(8), d(12), d(12))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        val wrap = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        wrap.addView(View(this).apply {
            setBackgroundColor(HAIR)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, d(1))
        })

        tabHost = navItem("◈  宿主") { selectTab(0) }
        tabUsage = navItem("▤  用量") { selectTab(1) }
        tabSettings = navItem("⚙  设置") { selectTab(2) }
        bar.addView(tabHost)
        bar.addView(tabUsage)
        bar.addView(tabSettings)
        wrap.addView(bar)
        return wrap
    }

    private fun navItem(title: String, onClick: () -> Unit): TextView = TextView(this).apply {
        text = title
        textSize = 13.5f
        typeface = serifBold
        gravity = Gravity.CENTER
        setPadding(0, d(10), 0, d(10))
        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = d(4)
            marginEnd = d(4)
        }
        setOnClickListener { onClick() }
    }

    private fun selectTab(idx: Int) {
        currentTab = idx
        pageHost.visibility = if (idx == 0) View.VISIBLE else View.GONE
        pageUsage.visibility = if (idx == 1) View.VISIBLE else View.GONE
        pageSettings.visibility = if (idx == 2) View.VISIBLE else View.GONE

        listOf(tabHost, tabUsage, tabSettings).forEachIndexed { i, tv ->
            val active = i == idx
            tv.setTextColor(if (active) PAPER else MUTED)
            tv.background = GradientDrawable().apply {
                cornerRadius = d(12).toFloat()
                setColor(if (active) INK else Color.TRANSPARENT)
            }
        }
    }

    // ==================== Tab 1: 宿主首页 ====================
    private fun buildHostTab(): ScrollView {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(18), d(22), d(18), d(24))
        }

        // 顶部标题栏
        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, d(14))
        }
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleCol.addView(TextView(this).apply {
            text = "StudyGuard 3.0"
            textSize = 24f
            typeface = serifBold
            setTextColor(INK)
        })
        titleCol.addView(TextView(this).apply {
            text = "个人成长系统 · 随身终端"
            textSize = 11.5f
            setTextColor(MUTED)
        })
        top.addView(titleCol)

        heroBadge = TextView(this).apply {
            text = "同步中"
            textSize = 11f
            typeface = mono
            setTextColor(INK)
            setPadding(d(10), d(5), d(10), d(5))
            background = pillDrawable(Color.WHITE, INK)
        }
        top.addView(heroBadge)
        col.addView(top)

        // 深色主视觉：共享娱乐预算卡
        val heroCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(20), d(18), d(20), d(18))
            background = GradientDrawable().apply {
                cornerRadius = d(18).toFloat()
                setColor(INK)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = d(14) }
        }
        heroEyebrow = TextView(this).apply {
            text = "SHARED ENTERTAINMENT BUDGET"
            textSize = 10f
            typeface = mono
            setTextColor(Color.parseColor("#A1A1AA"))
        }
        heroCard.addView(heroEyebrow)

        val numRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            setPadding(0, d(6), 0, d(6))
        }
        heroRemain = TextView(this).apply {
            text = "—"
            textSize = 52f
            typeface = serifBold
            setTextColor(Color.WHITE)
            includeFontPadding = false
        }
        numRow.addView(heroRemain)
        heroUnit = TextView(this).apply {
            text = "  分钟可用"
            textSize = 13f
            setTextColor(Color.parseColor("#D4D4D8"))
            setPadding(0, 0, 0, d(8))
        }
        numRow.addView(heroUnit)
        heroCard.addView(numRow)

        heroBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            progress = 0
            progressTintList = ColorStateList.valueOf(Color.WHITE)
            progressBackgroundTintList = ColorStateList.valueOf(Color.parseColor("#3F3F46"))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, d(6)
            ).apply { topMargin = d(4); bottomMargin = d(10) }
        }
        heroCard.addView(heroBar)

        heroMeta = TextView(this).apply {
            text = "等待电脑端同步共享预算"
            textSize = 12f
            setTextColor(Color.parseColor("#E4E4E7"))
        }
        heroCard.addView(heroMeta)

        heroUpdated = TextView(this).apply {
            text = ""
            textSize = 10.5f
            typeface = mono
            setTextColor(Color.parseColor("#A1A1AA"))
            setPadding(0, d(3), 0, d(12))
        }
        heroCard.addView(heroUpdated)

        // 跨端双向远控按钮栏（经 Relay /v1/command 直达电脑端 StudyGuard）
        val cmdRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = d(10)
            }
        }
        fun remoteBtn(label: String, action: String, marginEndDp: Int = 6): TextView = TextView(this).apply {
            text = label
            textSize = 11.5f
            typeface = serifBold
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setPadding(d(6), d(8), d(6), d(8))
            background = GradientDrawable().apply {
                cornerRadius = d(10).toFloat()
                setColor(Color.parseColor("#27272A"))
                setStroke(d(1), Color.parseColor("#3F3F46"))
            }
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = d(marginEndDp)
            }
            setOnClickListener {
                Toast.makeText(this@MainActivity, "正在发送指令：$label…", Toast.LENGTH_SHORT).show()
                Thread {
                    try {
                        val queued = JSONObject(RelayClient.sendCommand(prefs, action))
                        val commandId = queued.getString("id")
                        var status = "queued"
                        var result = JSONObject()
                        for (attempt in 0 until 15) {
                            Thread.sleep(1000)
                            val command = RelayClient.commandStatus(prefs, commandId)
                            status = command.optString("status", "queued")
                            result = command.optJSONObject("result") ?: JSONObject()
                            if (status == "completed" || status == "failed") break
                        }
                        runOnUiThread {
                            val message = when (status) {
                                "completed" -> "电脑已执行：$label"
                                "failed" -> "电脑执行失败：${result.optString("error", "请检查电脑状态")}"
                                "delivered" -> "电脑已接收，执行回执待返回：$label"
                                else -> "已排队，等待电脑接收与执行回执：$label"
                            }
                            Toast.makeText(this@MainActivity, message, Toast.LENGTH_LONG).show()
                        }
                    } catch (e: Exception) {
                        runOnUiThread {
                            Toast.makeText(this@MainActivity, "远控状态待确认：${e.message ?: "请检查网络"}", Toast.LENGTH_LONG).show()
                        }
                    }
                }.start()
            }
        }
        cmdRow.addView(remoteBtn("✓ 践行契约", "hit_protocol", 6))
        cmdRow.addView(remoteBtn("⏸ 暂停30分", "pause_30", 6))
        cmdRow.addView(remoteBtn("✦ 触发奇遇", "roll_encounter", 0))
        heroCard.addView(cmdRow)

        val syncBtn = Button(this).apply {
            text = "↻  立即同步预算与用量"
            isAllCaps = false
            textSize = 13.5f
            typeface = serifBold
            setTextColor(INK)
            background = GradientDrawable().apply {
                cornerRadius = d(12).toFloat()
                setColor(Color.WHITE)
            }
            stateListAnimator = null
            elevation = 0f
            setOnClickListener { syncNow() }
        }
        heroCard.addView(syncBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, d(42)
        ))

        val bleBtn = Button(this).apply {
            text = "📡  扫描蓝牙传感器接入电脑"
            isAllCaps = false
            textSize = 12.5f
            typeface = serifBold
            setTextColor(Color.parseColor("#E7E2D8"))
            background = GradientDrawable().apply {
                cornerRadius = d(12).toFloat()
                setColor(Color.parseColor("#2A2622"))
                setStroke(d(1), Color.parseColor("#443F39"))
            }
            stateListAnimator = null
            elevation = 0f
            setOnClickListener { openBleSensorDialog() }
        }
        heroCard.addView(bleBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, d(38)
        ).apply { topMargin = d(8) })
        col.addView(heroCard)

        // 异常/低余量警示条
        heroAlert = TextView(this).apply {
            text = ""
            textSize = 12.5f
            setTextColor(Color.parseColor("#9A3412"))
            setPadding(d(14), d(10), d(14), d(10))
            background = GradientDrawable().apply {
                cornerRadius = d(12).toFloat()
                setColor(Color.parseColor("#FFF7ED"))
                setStroke(d(1), Color.parseColor("#FDBA74"))
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = d(14) }
            visibility = View.GONE
        }
        col.addView(heroAlert)

        // 状态事件 & 日常支线卡片（同步自 PC 端 3.0 成长系统）
        val questCard = card(col)
        questCard.addView(TextView(this).apply {
            text = "状态事件 & 日常支线"
            textSize = 16f
            typeface = serifBold
            setTextColor(INK)
            setPadding(0, 0, 0, d(8))
        })
        questsContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        questsContainer.addView(TextView(this).apply {
            text = "等待电脑端同步今日状态事件与支线…"
            textSize = 12.5f
            setTextColor(MUTED)
        })
        questCard.addView(questsContainer)

        // 宿主成长属性卡片（同步自 PC 端 3.0 档案）
        val attrCard = card(col)
        attrsTitleText = TextView(this).apply {
            text = "宿主成长属性 · Lv.1"
            textSize = 15.5f
            typeface = serifBold
            setTextColor(INK)
            setPadding(0, 0, 0, d(8))
        }
        attrCard.addView(attrsTitleText)
        attrsContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        attrsContainer.addView(TextView(this).apply {
            text = "同步后将显示你的自定义成长属性与等级"
            textSize = 12.5f
            setTextColor(MUTED)
        })
        attrCard.addView(attrsContainer)

        // 随身成长留痕卡片（随时记录灵感/推进）
        val noteCard = card(col)
        val noteHead = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, d(8))
        }
        noteHead.addView(TextView(this).apply {
            text = "随身推进留痕"
            textSize = 16f
            typeface = serifBold
            setTextColor(INK)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        noteHead.addView(button("+ 记一条", primary = true) { openAddNoteDialog() })
        noteCard.addView(noteHead)

        notesContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        noteCard.addView(notesContainer)

        // 精简运行状态卡
        val stCard = card(col)
        stCard.addView(TextView(this).apply {
            text = "终端状态"
            textSize = 14f
            typeface = serifBold
            setTextColor(INK)
            setPadding(0, 0, 0, d(6))
        })
        quickStatusText = TextView(this).apply {
            textSize = 12.5f
            setTextColor(MUTED)
            setLineSpacing(d(3).toFloat(), 1f)
        }
        stCard.addView(quickStatusText)

        return ScrollView(this).apply { addView(col) }
    }

    // ==================== Tab 2: 用量依据页 ====================
    private fun buildUsageTab(): ScrollView {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(18), d(22), d(18), d(24))
        }
        col.addView(TextView(this).apply {
            text = "今日消费依据"
            textSize = 22f
            typeface = serifBold
            setTextColor(INK)
        })
        col.addView(TextView(this).apply {
            text = "仅统计前台时长与启动次数，按规则结算共享预算"
            textSize = 12f
            setTextColor(MUTED)
            setPadding(0, d(4), 0, d(14))
        })

        val sumCard = card(col)
        usageSummaryText = TextView(this).apply {
            text = "正在加载今日用量…"
            textSize = 14f
            typeface = serifBold
            setTextColor(INK)
        }
        sumCard.addView(usageSummaryText)

        val listCard = card(col)
        usageListContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        listCard.addView(usageListContainer)

        return ScrollView(this).apply { addView(col) }
    }

    // ==================== Tab 3: 设置与配对页 ====================
    private fun buildSettingsTab(): ScrollView {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(18), d(22), d(18), d(24))
        }
        col.addView(TextView(this).apply {
            text = "系统连接与权限"
            textSize = 22f
            typeface = serifBold
            setTextColor(INK)
            setPadding(0, 0, 0, d(14))
        })

        // 权限卡
        val permCard = card(col)
        permCard.addView(TextView(this).apply {
            text = "权限与后台采集"
            textSize = 15.5f
            typeface = serifBold
            setTextColor(INK)
            setPadding(0, 0, 0, d(6))
        })
        permStatusText = TextView(this).apply {
            textSize = 12.5f
            setTextColor(MUTED)
            setLineSpacing(d(3).toFloat(), 1f)
            setPadding(0, 0, 0, d(10))
        }
        permCard.addView(permStatusText)
        permCard.addView(buttonRow(
            button("使用情况权限") { openUsageSettings() },
            button("通知权限") { requestNotification() }
        ))
        permCard.addView(buttonRow(
            button("忽略电池优化") { openBattery() },
            button("启动采集", primary = true) { startCollector() }
        ))
        permCard.addView(buttonRow(
            button("停止采集") { stopCollector() }
        ))

        // 连接与配对卡
        val connCard = card(col)
        connCard.addView(TextView(this).apply {
            text = "云中转连接与配对"
            textSize = 15.5f
            typeface = serifBold
            setTextColor(INK)
            setPadding(0, 0, 0, d(6))
        })
        connCard.addView(buttonRow(
            button("📋 粘贴配对码一键配置", primary = true) { pastePairing() }
        ))
        connCard.addView(fieldLabel("Relay 地址"))
        server = input(prefs.serverUrl, "https://…", false)
        connCard.addView(server)
        connCard.addView(fieldLabel("设备名"))
        device = input(prefs.deviceId, "phone", false)
        connCard.addView(device)
        connCard.addView(fieldLabel("设备 Token"))
        token = input("", "留空不修改", true)
        connCard.addView(token)

        enabled = CheckBox(this).apply {
            text = "启用自动统计与同步"
            isChecked = prefs.enabled
            setTextColor(INK)
            textSize = 13.5f
            buttonTintList = ColorStateList.valueOf(INK)
            setPadding(0, d(10), 0, d(2))
        }
        connCard.addView(enabled)

        bind(server) { prefs.serverUrl = it.trim() }
        bind(device) { prefs.deviceId = it.trim() }
        bind(token) { if (it.isNotBlank()) prefs.token = it.trim() }
        enabled.setOnCheckedChangeListener { _, checked ->
            prefs.enabled = checked
            if (checked) Scheduler.schedule(this)
            else {
                Scheduler.cancel(this)
                CollectorService.stop(this)
            }
        }

        return ScrollView(this).apply { addView(col) }
    }

    private fun card(parent: LinearLayout): LinearLayout {
        val p = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = sketchBackground(this@MainActivity, PANEL)
            setPadding(d(16), d(14), d(16), d(14))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = d(14) }
        }
        parent.addView(p)
        return p
    }

    private fun pillDrawable(fill: Int, stroke: Int): GradientDrawable = GradientDrawable().apply {
        cornerRadius = d(999).toFloat()
        setColor(fill)
        setStroke(d(1), stroke)
    }

    private fun fieldLabel(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 11.5f
        setTextColor(MUTED)
        setPadding(0, d(10), 0, d(4))
    }

    private fun input(value: String, hint: String, password: Boolean): EditText = EditText(this).apply {
        setText(value)
        this.hint = hint
        textSize = 14f
        setTextColor(INK)
        setHintTextColor(DIM)
        typeface = serif
        background = sketchBackground(this@MainActivity, Color.argb(205, 255, 253, 246), 1.1f)
        setPadding(d(12), d(9), d(12), d(9))
        setSingleLine(true)
        if (password) inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
    }

    private fun button(text: String, primary: Boolean = false, onClick: () -> Unit): Button =
        Button(this).apply {
            this.text = text
            isAllCaps = false
            textSize = 12.5f
            typeface = serifBold
            setTextColor(if (primary) PAPER else INK)
            background = sketchBackground(this@MainActivity, if (primary) INK else Color.TRANSPARENT, 1.2f)
            stateListAnimator = null
            elevation = 0f
            setPadding(d(12), d(6), d(12), d(6))
            setOnClickListener { onClick() }
        }

    private fun buttonRow(vararg buttons: Button): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, d(7), 0, 0)
        }
        for ((i, b) in buttons.withIndex()) {
            val lp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            if (i > 0) lp.marginStart = d(8)
            b.layoutParams = lp
            row.addView(b)
        }
        return row
    }

    private fun bind(et: EditText, setter: (String) -> Unit) {
        et.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, st: Int, c: Int, a: Int) {}
            override fun onTextChanged(s: CharSequence?, st: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) { setter(s?.toString() ?: "") }
        })
    }

    // ==================== 随身留痕 ====================
    private fun openAddNoteDialog() {
        val et = EditText(this).apply {
            hint = "记一句刚完成的小推进、错题原因或灵感…"
            setPadding(d(14), d(12), d(14), d(12))
        }
        AlertDialog.Builder(this)
            .setTitle("记录随身推进")
            .setView(et)
            .setNegativeButton("取消", null)
            .setPositiveButton("保存") { _, _ ->
                val txt = et.text.toString().trim()
                if (txt.isNotBlank()) {
                    addNote(txt)
                    renderNotes()
                }
            }
            .show()
    }

    private fun loadNotes(): JSONArray {
        val raw = notePrefs.getString("items", "[]") ?: "[]"
        return try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
    }

    private fun addNote(text: String) {
        val arr = loadNotes()
        val next = JSONArray()
        next.put(JSONObject().apply {
            put("text", text)
            put("time", SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(Date()))
        })
        for (i in 0 until minOf(arr.length(), 15)) next.put(arr.get(i))
        notePrefs.edit().putString("items", next.toString()).apply()
    }

    private fun renderNotes() {
        notesContainer.removeAllViews()
        val arr = loadNotes()
        if (arr.length() == 0) {
            notesContainer.addView(TextView(this).apply {
                text = "还没有随身留痕。点右上角「+ 记一条」，把碎片学习或想法随手存下来。"
                textSize = 12.5f
                setTextColor(MUTED)
                setLineSpacing(d(3).toFloat(), 1f)
            })
            return
        }
        for (i in 0 until minOf(arr.length(), 5)) {
            val o = arr.optJSONObject(i) ?: continue
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(0, d(6), 0, d(6))
            }
            row.addView(TextView(this).apply {
                text = o.optString("text", "")
                textSize = 13.5f
                setTextColor(INK)
            })
            row.addView(TextView(this).apply {
                text = o.optString("time", "")
                textSize = 10.5f
                typeface = mono
                setTextColor(DIM)
            })
            notesContainer.addView(row)
        }
    }

    // ==================== 权限、配对与同步 ====================
    private fun pastePairing() {
        val cm = getSystemService(ClipboardManager::class.java)
        val raw = cm?.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()?.trim().orEmpty()
        if (raw.isBlank()) {
            Toast.makeText(this, "剪贴板为空，请先复制配对链接或 JSON", Toast.LENGTH_SHORT).show()
            return
        }
        var url = ""
        var dev = ""
        var tok = ""
        try {
            if (raw.startsWith("studyguard://")) {
                val u = Uri.parse(raw)
                url = u.getQueryParameter("url").orEmpty()
                dev = u.getQueryParameter("device").orEmpty()
                tok = u.getQueryParameter("token").orEmpty()
            } else if (raw.startsWith("{")) {
                val j = JSONObject(raw)
                url = j.optString("url", j.optString("relayBaseUrl", ""))
                dev = j.optString("device", j.optString("deviceId", ""))
                tok = j.optString("token", "")
            }
        } catch (_: Exception) {
        }
        if (url.isBlank() || tok.isBlank()) {
            Toast.makeText(this, "未识别为有效配对码", Toast.LENGTH_SHORT).show()
            return
        }
        val cleanUrl = url.trim()
        if (!cleanUrl.startsWith("https://", ignoreCase = true)) {
            Toast.makeText(this, "配对地址必须使用 https://", Toast.LENGTH_SHORT).show()
            return
        }
        prefs.serverUrl = cleanUrl
        if (dev.isNotBlank()) prefs.deviceId = dev.trim()
        prefs.token = tok.trim()
        prefs.enabled = true
        // 配对成功后立即清理剪贴板，防止明文 token 滞留被其他应用读取
        try {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
                cm?.clearPrimaryClip()
            } else {
                cm?.setPrimaryClip(android.content.ClipData.newPlainText("", ""))
            }
        } catch (_: Exception) {
        }
        server.setText(prefs.serverUrl)
        device.setText(prefs.deviceId)
        enabled.isChecked = true
        Scheduler.schedule(this)
        Toast.makeText(this, "配对成功，正在同步额度…", Toast.LENGTH_SHORT).show()
        refresh()
        refreshQuota()
        selectTab(0)
    }

    private fun hasUsageAccess(): Boolean =
        UsageCollector(this, prefs, UsageDb(this)).hasUsageAccess()

    private fun openUsageSettings() {
        startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
    }

    private fun requestNotification() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 100)
        }
    }

    private fun hasBlePermissions(): Boolean {
        return if (Build.VERSION.SDK_INT >= 31) {
            checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED &&
                checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
        } else {
            checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun openBleSensorDialog() {
        if (!hasBlePermissions()) {
            val perms = if (Build.VERSION.SDK_INT >= 31) {
                arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
            } else {
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
            }
            requestPermissions(perms, 201)
            Toast.makeText(this, "请授予蓝牙扫描权限后再次点击", Toast.LENGTH_SHORT).show()
            return
        }
        // 已从电脑端自动同步局域网地址与 Token：零输入直接开扫！
        if (prefs.pcLanUrl.isNotBlank() && prefs.pcToken.isNotBlank()) {
            startBleScanAndPick()
            return
        }
        openBleConfigDialog()
    }

    private fun openBleConfigDialog() {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(d(20), d(12), d(20), d(8))
        }
        val urlInput = EditText(this).apply {
            hint = "电脑局域网地址（如 http://192.168.0.100:39100）"
            setText(prefs.pcLanUrl)
            textSize = 13f
        }
        val tokenInput = EditText(this).apply {
            hint = "电脑端 agent.json Token"
            setText(prefs.pcToken)
            textSize = 13f
        }
        val bindKeyInput = EditText(this).apply {
            hint = "可选：32位 MiBeacon Bindkey（加密广播解码用）"
            setText(prefs.bleBindKey)
            textSize = 12.5f
        }
        box.addView(urlInput)
        box.addView(tokenInput)
        box.addView(bindKeyInput)

        android.app.AlertDialog.Builder(this)
            .setTitle("扫描附近蓝牙传感器接入电脑")
            .setView(box)
            .setPositiveButton("开始扫描 (7秒)") { _, _ ->
                prefs.pcLanUrl = urlInput.text.toString().trim()
                prefs.pcToken = tokenInput.text.toString().trim()
                prefs.bleBindKey = bindKeyInput.text.toString().trim()
                startBleScanAndPick()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun startBleScanAndPick() {
        Toast.makeText(this, "正在扫描附近蓝牙传感器（含领普/米家 FE95）…", Toast.LENGTH_LONG).show()
        BleSensorBridge.scanNearby(this, 7000L) { hits, err ->
            runOnUiThread {
                if (err != null) {
                    Toast.makeText(this, err, Toast.LENGTH_LONG).show()
                    return@runOnUiThread
                }
                if (hits.isEmpty()) {
                    Toast.makeText(this, "未发现附近蓝牙传感器，请靠近 ES3BB 重试", Toast.LENGTH_LONG).show()
                    return@runOnUiThread
                }
                val labels = hits.map { h ->
                    val tag = if (h.isMiBeacon) "[FE95] " else ""
                    "$tag${h.name}\n${h.mac} · ${h.rssi} dBm"
                }.toTypedArray()
                android.app.AlertDialog.Builder(this)
                    .setTitle("选择要接入电脑的传感器 (${hits.size})")
                    .setItems(labels) { _, which ->
                        val pick = hits[which]
                        prefs.pairedBleMac = pick.mac
                        prefs.pairedBleName = pick.name
                        Thread {
                            val (ok, msg) = BleSensorBridge.pushToPc(prefs, pick)
                            runOnUiThread {
                                Toast.makeText(this, if (ok) "✓ $msg" else "接入失败：$msg", Toast.LENGTH_LONG).show()
                            }
                        }.start()
                    }
                    .setNeutralButton("修改连接参数") { _, _ -> openBleConfigDialog() }
                    .setNegativeButton("关闭", null)
                    .show()
            }
        }
    }

    private fun openBattery() {
        val pm = getSystemService(PowerManager::class.java)
        if (pm.isIgnoringBatteryOptimizations(packageName)) {
            Toast.makeText(this, "已忽略电池优化", Toast.LENGTH_SHORT).show()
            return
        }
        try {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    private fun startCollector() {
        if (!hasUsageAccess()) {
            Toast.makeText(this, "先授予使用情况访问权限", Toast.LENGTH_LONG).show()
            openUsageSettings()
            return
        }
        requestNotification()
        prefs.enabled = true
        enabled.isChecked = true
        CollectorService.start(this)
        Scheduler.schedule(this)
        Toast.makeText(this, "已启动采集", Toast.LENGTH_SHORT).show()
        refresh()
        refreshQuota()
    }

    private fun stopCollector() {
        prefs.enabled = false
        enabled.isChecked = false
        CollectorService.stop(this)
        Scheduler.cancel(this)
        Toast.makeText(this, "已停止采集", Toast.LENGTH_SHORT).show()
        refresh()
    }

    private fun syncNow() {
        Toast.makeText(this, "正在同步…", Toast.LENGTH_SHORT).show()
        Thread {
            val r = SyncCoordinator.run(this)
            runOnUiThread {
                Toast.makeText(this, if (r.ok) "${r.msg}（${r.collectedSec / 60} 分）" else r.msg, Toast.LENGTH_LONG).show()
                refresh()
                refreshQuota()
            }
        }.start()
    }

    private fun refreshQuota() {
        if (!prefs.enabled || prefs.serverUrl.isBlank() || prefs.token.isBlank()) {
            heroRemain.text = "—"
            heroMeta.text = "未连接云中转（请到「设置」配对）"
            heroUpdated.text = ""
            heroBar.progress = 0
            heroBadge.text = "未连接"
            return
        }
        heroBadge.text = "同步中"
        Thread {
            val q = try { QuotaClient.fetch(prefs) } catch (_: Exception) { null }
            runOnUiThread {
                if (q == null) {
                    heroRemain.text = "—"
                    heroMeta.text = "额度暂不可用"
                    heroUpdated.text = ""
                    heroBar.progress = 0
                    heroBadge.text = "离线"
                } else {
                    showQuota(q)
                }
            }
        }.start()
    }

    private fun showQuota(q: QuotaSnapshot) {
        if (q.pcLanUrl.isNotBlank()) prefs.pcLanUrl = q.pcLanUrl
        if (q.pcToken.isNotBlank()) prefs.pcToken = q.pcToken
        lastQuota = q
        activeSession = if (q.activeSessionJson.isNotBlank()) {
            try {
                val o = JSONObject(q.activeSessionJson)
                val title = o.optString("title", "")
                val startMs = Instant.parse(o.optString("startedAt", "")).toEpochMilli()
                val endMs = Instant.parse(o.optString("endAt", "")).toEpochMilli()
                if (title.isNotBlank() && endMs > startMs) PhoneActiveSession(title, startMs, endMs) else null
            } catch (_: Exception) { null }
        } else null

        renderHeroCard()
        uiHandler.removeCallbacks(tickRunnable)
        if (activeSession != null) uiHandler.postDelayed(tickRunnable, 1000)

        val remain = Math.round(q.remainMin).toInt()
        heroUpdated.text = if (q.updatedAt.isBlank()) "" else {
            val local = try {
                Instant.parse(q.updatedAt).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))
            } catch (_: Exception) { q.updatedAt.take(16) }
            "同步于 $local"
        }
        if (!hasUsageAccess()) {
            heroAlert.text = "⚠ 未授予使用情况权限，当前仅查看额度，无法回传手机用量（能力已降级）"
            heroAlert.visibility = View.VISIBLE
        } else if (remain <= 15) {
            heroAlert.text = if (remain <= 0) "⚠ 娱乐预算已耗尽，建议回到电脑推进主线兑换额度" else "⚠ 娱乐余量仅剩 $remain 分钟，注意把握节奏"
            heroAlert.visibility = View.VISIBLE
        } else {
            heroAlert.visibility = View.GONE
        }
        renderQuests(q)
        renderAttributes(q)
    }

    private fun renderAttributes(q: QuotaSnapshot) {
        val hostLabel = q.hostName.ifBlank { "宿主" }
        val archStr = if (q.archetypeName.isNotBlank()) " · ${q.archetypeName}" else ""
        attrsTitleText.text = "$hostLabel · Lv.${q.hostLevel}$archStr · ◈ ${q.coins} 币"
        attrsContainer.removeAllViews()
        val attrs = try { JSONArray(q.attributesJson) } catch (_: Exception) { JSONArray() }
        if (attrs.length() == 0) {
            attrsContainer.addView(TextView(this).apply {
                text = "电脑端同步后将在此显示你的成长属性"
                textSize = 12.5f
                setTextColor(MUTED)
            })
            return
        }
        for (i in 0 until attrs.length()) {
            val a = attrs.optJSONObject(i) ?: continue
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(0, d(5), 0, d(6))
            }
            val head = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            head.addView(TextView(this).apply {
                text = "${a.optString("icon", "◆")} ${a.optString("name", "")}"
                textSize = 13f
                typeface = serifBold
                setTextColor(INK)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            })
            head.addView(TextView(this).apply {
                text = "Lv.${a.optInt("level", 1)} · ${a.optInt("pct", 0)}%"
                textSize = 11.5f
                typeface = mono
                setTextColor(MUTED)
            })
            row.addView(head)
            val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
                max = 100
                progress = a.optInt("pct", 0).coerceIn(0, 100)
                progressTintList = ColorStateList.valueOf(INK)
                progressBackgroundTintList = ColorStateList.valueOf(HAIR)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, d(5)
                ).apply { topMargin = d(4) }
            }
            row.addView(bar)
            attrsContainer.addView(row)
        }
    }

    private fun renderHeroCard() {
        val sess = activeSession
        val q = lastQuota
        if (sess != null) {
            val now = System.currentTimeMillis()
            val totalSec = ((sess.endAtMs - sess.startedAtMs) / 1000L).coerceAtLeast(1L)
            val diffSec = (sess.endAtMs - now) / 1000L
            heroEyebrow.text = "ACTIVE FOCUS SESSION · 正在推进主线"
            heroRemain.textSize = 46f
            if (diffSec >= 0L) {
                heroRemain.text = String.format(Locale.US, "%02d:%02d", diffSec / 60L, diffSec % 60L)
                heroUnit.text = "  剩余倒计时"
                heroBar.progress = ((diffSec.toDouble() / totalSec.toDouble()) * 1000).toInt().coerceIn(0, 1000)
            } else {
                val over = -diffSec
                heroRemain.text = String.format(Locale.US, "+%02d:%02d", over / 60L, over % 60L)
                heroUnit.text = "  已达标冲刺"
                heroBar.progress = 1000
            }
            val remainMinStr = q?.let { " · 娱乐余量 ${Math.round(it.remainMin)} 分" } ?: ""
            heroMeta.text = "${sess.title}$remainMinStr"
            heroBadge.text = "推进中"
            return
        }

        val readyPrefix = if (q != null && q.readinessScore >= 0) "精力 ${q.readinessScore} · " else ""
        val dopaSuffix = if (q != null && q.dopamineScore >= 0) " · 纯净 ${q.dopamineScore}%" else ""
        val rhythmHint = when {
            q?.relapseLevel == "critical" -> "⚠ 心魔风险 ${q.relapseHazard}% · 建议先生理叹息或践行契约"
            q?.ultradianAlert == true -> "⚡ 超日节律 · 连续专注近90分建议休10分"
            q != null && q.flowLabel.isNotBlank() -> "$readyPrefix${q.flowLabel} · 推荐 ${q.flowRecMin} 分$dopaSuffix"
            else -> "SHARED ENTERTAINMENT BUDGET"
        }
        heroEyebrow.text = rhythmHint
        heroRemain.textSize = 52f
        heroUnit.text = "  分钟可用"
        if (q != null) {
            val remain = Math.round(q.remainMin).toInt()
            val total = Math.round(q.totalMin).toInt()
            heroRemain.text = remain.toString()
            heroBar.progress = if (q.totalMin > 0) ((q.remainMin / q.totalMin) * 1000).toInt().coerceIn(0, 1000) else 0
            heroMeta.text = "手机已扣 ${q.usedMobileMin} 分 · 本月已用 ${q.usedMin} 分 · 共 $total 分"
            heroBadge.text = if (remain <= 0) "已耗尽" else if (remain <= 15) "余量偏低" else "已连接"
        }
    }

    private fun renderQuests(q: QuotaSnapshot) {
        questsContainer.removeAllViews()
        val events = try { JSONArray(q.eventsJson) } catch (_: Exception) { JSONArray() }
        val daily = try { JSONArray(q.dailyJson) } catch (_: Exception) { JSONArray() }
        if (events.length() == 0 && daily.length() == 0 && q.nextQuestTitle.isBlank()) {
            questsContainer.addView(TextView(this).apply {
                text = "电脑端同步后将在此显示今日状态事件与日常支线"
                textSize = 12.5f
                setTextColor(MUTED)
            })
            return
        }

        for (i in 0 until events.length()) {
            val e = events.optJSONObject(i) ?: continue
            val done = e.optString("status") == "done"
            val rewardMin = e.optInt("rewardMin", 0)
            addQuestRow(
                title = "⚡ ${e.optString("title", "")}",
                sub = e.optString("desc", "").ifBlank { "+$rewardMin 分" },
                badge = if (done) "已完成" else "+${rewardMin}分",
                done = done
            )
        }
        for (i in 0 until daily.length()) {
            val item = daily.optJSONObject(i) ?: continue
            val done = item.optString("status") == "done"
            val exp = item.optInt("rewardExp", 0)
            val min = item.optInt("rewardMin", 0)
            addQuestRow(
                title = item.optString("title", ""),
                sub = "+$exp EXP  |  +$min 分",
                badge = if (done) "已达成" else "待完成",
                done = done
            )
        }
    }

    private fun addQuestRow(title: String, sub: String, badge: String, done: Boolean) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, d(8), 0, d(8))
        }
        val left = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = d(8)
            }
        }
        left.addView(TextView(this).apply {
            text = title
            textSize = 13.5f
            typeface = serifBold
            setTextColor(if (done) MUTED else INK)
        })
        if (sub.isNotBlank()) {
            left.addView(TextView(this).apply {
                text = sub
                textSize = 11.5f
                setTextColor(MUTED)
                setPadding(0, d(2), 0, 0)
            })
        }
        row.addView(left)
        row.addView(TextView(this).apply {
            text = badge
            textSize = 11f
            typeface = mono
            setTextColor(if (done) Color.parseColor("#166534") else INK)
            setPadding(d(9), d(4), d(9), d(4))
            background = pillDrawable(
                if (done) Color.parseColor("#F0FDF4") else Color.WHITE,
                if (done) Color.parseColor("#86EFAC") else INK
            )
        })
        questsContainer.addView(row)
        questsContainer.addView(View(this).apply {
            setBackgroundColor(HAIR)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, d(1))
        })
    }

    private fun refresh() {
        val access = hasUsageAccess()
        val syncAt = if (prefs.lastSyncAt > 0)
            SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(Date(prefs.lastSyncAt))
        else "从未"
        val statusSummary = buildString {
            append("使用情况权限：").append(if (access) "已允许" else "未允许（能力降级）")
            append("\n自动同步：").append(if (prefs.enabled) "已开启" else "已暂停")
            append(" · 最近同步 ").append(syncAt)
            if (prefs.lastStatus.isNotBlank()) append("\n最近结果：").append(prefs.lastStatus)
        }
        quickStatusText.text = statusSummary
        permStatusText.text = statusSummary

        renderNotes()

        val rows = try { SyncCoordinator.todayRows(this) } catch (_: Exception) { emptyList() }
        val totalSec = rows.sumOf { it.seconds }
        val launches = rows.sumOf { it.launches }
        usageSummaryText.text = "今日前台 ${fmtSec(totalSec)} · 启动 $launches 次 · ${rows.size} 个应用"

        usageListContainer.removeAllViews()
        if (rows.isEmpty()) {
            usageListContainer.addView(TextView(this).apply {
                text = "还没有今日前台用量记录"
                textSize = 13f
                setTextColor(MUTED)
            })
            return
        }
        val maxSec = rows.maxOf { it.seconds }.coerceAtLeast(1L)
        for (r in rows.take(12)) {
            val item = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(0, d(8), 0, d(8))
            }
            val head = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            head.addView(TextView(this).apply {
                text = r.label
                textSize = 13.5f
                typeface = serifBold
                setTextColor(INK)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            })
            head.addView(TextView(this).apply {
                text = "${fmtSec(r.seconds)} · ${r.launches} 次"
                textSize = 12f
                typeface = mono
                setTextColor(MUTED)
            })
            item.addView(head)

            val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
                max = 1000
                progress = ((r.seconds.toDouble() / maxSec.toDouble()) * 1000).toInt().coerceIn(20, 1000)
                progressTintList = ColorStateList.valueOf(INK)
                progressBackgroundTintList = ColorStateList.valueOf(HAIR)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, d(5)
                ).apply { topMargin = d(5) }
            }
            item.addView(bar)
            usageListContainer.addView(item)
        }
    }

    private fun fmtSec(sec: Long): String {
        val s = sec.coerceAtLeast(0)
        if (s < 60) return "$s 秒"
        val m = s / 60
        val rest = s % 60
        return if (rest == 0L) "$m 分" else "$m 分 $rest 秒"
    }
}
