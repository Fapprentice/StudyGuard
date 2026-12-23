package com.lianyue.studyguard.watch

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

class SettingsActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var lanUrl: EditText
    private lateinit var lanToken: EditText
    private lateinit var relay: EditText
    private lateinit var device: EditText
    private lateinit var token: EditText
    private lateinit var enabled: CheckBox
    private lateinit var autoSync: CheckBox
    private lateinit var status: TextView
    private lateinit var content: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        setContentView(buildUi())
    }

    private fun buildUi(): View {
        val scroll = ScrollView(this).apply { background = auroraSky() }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(26), dp(22), dp(26), dp(24))
        }
        content = root
        scroll.addView(root)

        root.addView(TextView(this).apply {
            text = "SETTINGS"
            textSize = 11f
            typeface = mono()
            letterSpacing = 0.18f
            setTextColor(INK)
        })
        root.addView(TextView(this).apply {
            text = "手表健康同步"
            textSize = 8f
            typeface = mono()
            setTextColor(MUTED)
            setPadding(0, dp(2), 0, dp(8))
        })

        lanUrl = input("局域网 PC 地址（推荐）", prefs.lanUrl, false)
        lanToken = input("局域网 Token（留空不修改）", "", true)
        relay = input("Relay（可选）", prefs.relayUrl, false)
        device = input("设备名", prefs.deviceId, false)
        token = input("设备 Token（留空不修改）", "", true)

        enabled = check("启用同步", prefs.enabled)
        autoSync = check("自动同步（15 分钟）", prefs.autoSync)

        val buttons = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, dp(4))
        }
        val save = button("保存", true) {
            prefs.lanUrl = lanUrl.text.toString()
            if (lanToken.text.isNotBlank()) prefs.lanToken = lanToken.text.toString()
            prefs.relayUrl = relay.text.toString()
            prefs.deviceId = device.text.toString()
            if (token.text.isNotBlank()) prefs.token = token.text.toString()
            prefs.enabled = enabled.isChecked
            prefs.autoSync = autoSync.isChecked
            Scheduler.schedule(this)
            Toast.makeText(this, prefs.scheduleError.ifBlank { "已保存" }, Toast.LENGTH_LONG).show()
            finish()
        }
        val test = button("测试额度", false) { testQuota() }
        buttons.addView(save, LinearLayout.LayoutParams(0, dp(28), 1f).apply { marginEnd = dp(4) })
        buttons.addView(test, LinearLayout.LayoutParams(0, dp(28), 1f).apply { marginStart = dp(4) })
        root.addView(buttons)

        status = TextView(this).apply {
            text = ""
            textSize = 8f
            typeface = mono()
            setTextColor(MUTED)
            gravity = Gravity.CENTER
            setPadding(0, dp(3), 0, dp(3))
        }
        root.addView(status)

        root.addView(TextView(this).apply {
            text = "返回"
            textSize = 8.5f
            typeface = mono()
            setTextColor(DIM)
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, 0)
            setOnClickListener { finish() }
        })

        return scroll
    }

    private fun input(label: String, value: String, password: Boolean): EditText {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        box.addView(TextView(this).apply {
            text = label
            textSize = 7.5f
            typeface = mono()
            setTextColor(MUTED)
            setPadding(dp(2), dp(5), 0, dp(2))
        })
        val et = EditText(this).apply {
            setText(value)
            textSize = 10f
            typeface = mono()
            setTextColor(INK)
            setHintTextColor(DIM)
            setSingleLine(true)
            setPadding(dp(8), dp(5), dp(8), dp(5))
            background = pill(this@SettingsActivity, PANEL, HAIR, 1f)
            if (password) {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            }
        }
        box.addView(et, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ))
        content.addView(box)
        return et
    }

    private fun check(text: String, checked: Boolean): CheckBox =
        CheckBox(this).apply {
            this.text = text
            this.isChecked = checked
            textSize = 9f
            typeface = mono()
            setTextColor(INK)
            buttonTintList = android.content.res.ColorStateList.valueOf(INK)
            setPadding(0, dp(3), 0, 0)
            content.addView(this)
        }

    private fun button(text: String, primary: Boolean, onClick: () -> Unit): Button =
        Button(this).apply {
            this.text = text
            isAllCaps = false
            textSize = 9f
            typeface = mono()
            minHeight = 0
            minWidth = 0
            setPadding(0, 0, 0, 0)
            setTextColor(if (primary) BG else INK)
            background = pill(
                this@SettingsActivity,
                if (primary) INK else Color.TRANSPARENT,
                if (primary) INK else HAIR,
                1f
            )
            enablePressFeedback()
            elevation = 0f
            setOnClickListener { onClick() }
        }

    private fun testQuota() {
        prefs.lanUrl = lanUrl.text.toString()
        if (lanToken.text.isNotBlank()) prefs.lanToken = lanToken.text.toString()
        prefs.relayUrl = relay.text.toString()
        prefs.deviceId = device.text.toString()
        if (token.text.isNotBlank()) prefs.token = token.text.toString()
        status.text = "读取中…"
        SyncCoordinator.fetchQuotaOnly(this) { r ->
            status.text = r.msg
        }
    }

    private fun dp(value: Int): Int = dp(this, value)
}
