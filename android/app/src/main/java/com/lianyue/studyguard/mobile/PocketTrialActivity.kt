package com.lianyue.studyguard.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.graphics.Typeface
import android.os.Bundle
import android.text.InputFilter
import android.text.InputType
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.*
import java.text.DateFormat
import java.util.Date

/** No collectors, notifications, pairing, network clients, intents for files, or background callbacks. */
class PocketTrialActivity : Activity() {
    private lateinit var box: LinearLayout
    private var slot: Int? = null
    private var pairBook: String? = null
    private var receiptLabel:TextView?=null
    private var receiptId:String?=null
    override fun onResume(){super.onResume();refreshReceipt()}
    private fun refreshReceipt(){val label=receiptLabel?:return;val id=receiptId?:return;val lines=mutableListOf<String>()
        for(direct in listOf(false,true)){
            val rs=try{HandoffSafe(this,direct).snapshot().getJSONObject("offers")}catch(e:Exception){lines+="续接记录不能核对。本机作品没有被上传或覆盖。";continue}
            for(k in rs.keys()){val r=rs.getJSONObject(k);if(r.optString("attemptId")!=id||!r.has("originSlot")||!r.optBoolean("consent")||r.optString("state") !in setOf("pending","offered","accepted")||r.optLong("expiresAt")<=System.currentTimeMillis())continue
                val src=if(direct)"附近电脑" else "授权云续接";val incoming=r.optJSONObject("incoming");val first=incoming?.has("first-sealed")==true
                lines+=src+"："+if(r.optBoolean("firstConflict"))"两端已分别保留首次作答，独立性未核查。" else if(first)"对端已作答，原件不在手机。" else if(r.optString("state")=="accepted")"两端已同意，不代表对端已完成。" else "等待对端确认。"
                val p=incoming?.optJSONObject("rubric")?.optJSONObject("payload")
                if(r.optBoolean("allowRubric")&&p!=null)lines+="对端报告（本机未评阅原件）："+p.getString("rubricVersion")+"，条件描述／论据／解释 "+p.getJSONArray("marks")+"；帮助 "+p.getString("conditions")+"。"
                else if(first&&!r.optBoolean("allowRubric"))lines+="未授权回传量尺；请在原件所在设备复盘。"
            }
        };label.text=lines.joinToString("\n");label.visibility=if(lines.isEmpty())android.view.View.GONE else android.view.View.VISIBLE
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        window.statusBarColor = UiTokens.SAGE
        slot = savedInstanceState?.getInt("slot", -1)?.takeIf { it in 0..3 }
        if(savedInstanceState==null && intent.hasExtra("resumeOrdinary")){val i=intent.getIntExtra("resumeOrdinary",-1);if(i in 0..3&&PocketStore(this,i).read()?.id==intent.getStringExtra("resumeId"))slot=i}
        pairBook = intent.getStringExtra("pairBook")
        if (pairBook != null) slot = intent.getIntExtra("slot",-1).takeIf { it in 0..3 }
        show()
    }
    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putInt("slot", slot ?: -1)  // no private answers in system state
    }
    private fun openCurrentHandoff(i:Int,s:PocketTrial.S,direct:Boolean){startActivity(android.content.Intent(this,PrivateHandoffActivity::class.java).putExtra("originSlot",i).putExtra("originId",s.id).putExtra("originRev",s.rev).putExtra("lanDirect",direct))}
    private fun peerSealed(s:PocketTrial.S,stage:String):Boolean{
        if(pairBook!=null)return false
        for(direct in listOf(false,true)){val offers=try{HandoffSafe(this,direct).snapshot().getJSONObject("offers")}catch(e:Exception){Toast.makeText(this,"续接记录不可验证。本机练习仍可保存；不会据此认定跨端独立性。",Toast.LENGTH_LONG).show();continue};for(k in offers.keys()){val r=offers.getJSONObject(k)
            if(r.optString("attemptId")==s.id&&r.has("originSlot")&&r.optString("state")=="accepted"&&r.getLong("expiresAt")>System.currentTimeMillis()&&r.optJSONObject("descriptor")?.optString("stage")==stage&&r.optJSONObject("incoming")?.has("first-sealed")==true){
                android.app.AlertDialog.Builder(this).setMessage("另一端已冻结了本阶段首答，本机不会再记作独立首答。请在作品所在设备复盘，或先撤回续接后将本机练习独立保留。").setPositiveButton("知道了",null).show();return true}
        }};return false
    }
    private fun layout(title: String) {
        receiptLabel=null;receiptId=null
        val sc = ScrollView(this)
        box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(this@PocketTrialActivity, 18)
            setPadding(pad, pad, pad, pad)
        }
        sc.setBackgroundResource(R.drawable.sg_sky); sc.addView(box); setContentView(sc)
        text("STUDYGUARD   /   本机工作台", 12); text(title, 24)
    }
    private fun text(str:String, size:Int = 15) = TextView(this).also {
        it.text = str; it.textSize = size.toFloat(); it.setTextColor(UiTokens.INK)
        if(size >= 18) it.setTypeface(null, Typeface.BOLD)
        it.setPadding(0,dp(this,4),0,dp(this,6)); box.addView(it)
    }
    private fun action(str: String, f: ()->Unit) = Button(this).also {
        it.text = str; it.isAllCaps=false; it.setOnClickListener { f() }; box.addView(it)
    }
    private fun input(h: String, current:String = "") = EditText(this).also {
        it.hint=h; it.setText(current); it.isSingleLine=false; it.minLines=2; it.maxLines=6
        it.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        it.imeOptions = it.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        it.importantForAutofill = android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        it.filters=arrayOf(InputFilter.LengthFilter(1200)); it.isSaveEnabled=false; box.addView(it)
    }
    private fun choices(names:List<String>, selected:Int=0): ()->Int {
        val row=RadioGroup(this)
        names.forEachIndexed { i, n -> val btn=RadioButton(this); btn.id=android.view.View.generateViewId()
            btn.text=n; row.addView(btn); if(i==selected) row.check(btn.id) }
        box.addView(row); return { (0 until row.childCount).first { row.getChildAt(it).id == row.checkedRadioButtonId } }
    }
    private fun confirm(message: String, button:String, run:()->Unit) {
        AlertDialog.Builder(this).setMessage(message).setNegativeButton("取消", null).setPositiveButton(button){_,_->run()}.show()
    }
    private fun commit(store: PocketSessionRepository, prev: PocketTrial.S?, op:()->PocketTrial.S?): Boolean {
        try { store.write(prev, op()); show(); return true } catch(e: Exception) {
            AlertDialog.Builder(this).setTitle("没有确认保存").setMessage("可能是记录已变更或存储不可用。不会把这次操作算作成功。")
                .setPositiveButton("重载"){_,_->show()}.show()
            return false
        }
    }
    private fun unreadable(i:Int, store:PocketStore) {
        text("记录 ${i+1} 无法读取。不会当成新记录，也不会自动覆盖。")
        action("重试读取") { show() }
        action("删除这份损坏记录") {
            confirm("只删除本机第 ${i+1} 份挑战记录，不能恢复。","确认删除"){
                try { store.discardUnreadable(); slot=null; show() } catch(e:Exception){ Toast.makeText(this,"未确认删除，请稍后重试。",Toast.LENGTH_SHORT).show() }
            }
        }
    }
    private fun show() {
        val i = slot
        if(i == null) {
            layout("本机挑战")
            text("不需要工牌、账号、联网或 AI。你的答案只在本机，可留空，可随时停。普通清单与挑战都不会增加分数。")
            var firstEmpty:Int? = null
            for(j in 0..3) {
                val store=PocketStore(this,j)
                val s=try {store.read()} catch(e:Exception){unreadable(j,store);continue}
                if(s==null){if(firstEmpty==null)firstEmpty=j;continue}
                val phase=when(s.phase){PocketTrial.Phase.PRACTICE->"实践";PocketTrial.Phase.WAIT->"待复测";PocketTrial.Phase.REFLECT->"复盘";PocketTrial.Phase.CLOSED->"已收尾"}
                action("记录 ${j+1}  ·  ${s.set}  ·  $phase") {slot=j;show()}
            }
            if(firstEmpty!=null)action("选择方向，开始一次") {slot=firstEmpty;show()} else text("四个位置已使用。先打开旧记录查看，有需要时自行删除，不会替你覆盖。")
            action("可选：四次配对试用（本地比较）"){startActivity(android.content.Intent(this,PocketComparisonActivity::class.java))}
            action("返回学习") {finish()};return
        }
        val parent = pairBook
        val store: PocketSessionRepository = if(parent==null) PocketStore(this,i) else PocketBookStore(this).session(parent,i)
        layout("记录 ${i+1}  /  本机")
        val s=try{store.read()} catch(e:Exception){if (store is PocketStore) unreadable(i,store) else text("该比较记录不可访问，请返回比较页重新载入。"); action("返回"){if(parent!=null)finish() else {slot=null;show()}};return}
        if(s==null){
            text("选一个想试的方向。首答提交前不显示参考；如果做过这道题，复测时标注「已见」。")
            val set=choices(listOf("把经验写成规则 · 甲","把经验写成规则 · 乙","提出可推翻的实验 · 甲","提出可推翻的实验 · 乙"))
            val mode=choices(listOf("普通清单（自行实践）","挑战模式（可请求提示）"))
            text("完成第一次实践后，隔多久换场景再试？")
            val days=choices(listOf("2 天","3 天","7 天"))
            action("按这个方向开始") {commit(store,null){PocketTrial.start(PocketTrial.bank[set()].id,PocketTrial.Mode.values()[mode()],listOf(2,3,7)[days()],System.currentTimeMillis())}}
            action("暂不尝试，回到记录") {slot=null;show()};return
        }
        var visible: PocketTrial.S = s
        val q=PocketTrial.question(s)
        if(parent==null && PocketTrial.bank.any{it.id==s.set}){
            receiptId=s.id;receiptLabel=text("",14);refreshReceipt()
            val at=HandoffOrdinary.source(i,s,System.currentTimeMillis())
            if(HandoffOrdinary.supported(at.descriptor))action("将当前挑战续接到我的电脑"){android.app.AlertDialog.Builder(this)
                .setTitle("仅本次续接 · 选择通道").setMessage("本机未保存的草稿、作品和参考答案不会发送。你还需在两端确认。")
                .setNeutralButton("取消",null).setNegativeButton("附近电脑"){_,_->openCurrentHandoff(i,s,true)}.setPositiveButton("专用云续接"){_,_->openCurrentHandoff(i,s,false)}.show()}
        }
        text(if(s.mode==PocketTrial.Mode.CHALLENGE) "挑战 · 可选提示" else "普通清单 · 自行实践",12)
        when(s.phase){
            PocketTrial.Phase.PRACTICE -> {
                text("第一步 · 做一次",19);text(q.practice)
                if(s.mode==PocketTrial.Mode.CHALLENGE)text("建议：先写一个能动手的小步骤，再试一个反例。")
                val t=input("可选：写下自己的实践记录。可留空")
                action("完成实践，预约复测") {if(!peerSealed(s,"practice"))commit(store,s){PocketTrial.practice(s,t.text.toString(),System.currentTimeMillis())}}
            }
            PocketTrial.Phase.WAIT -> {
                val due=s.due!!
                text("换个场景再试",19)
                if(System.currentTimeMillis()<due) {
                    text("还未到复测时间："+DateFormat.getDateTimeInstance().format(Date(due))+"。无需等待页面，不会推送提醒。")
                    action("检查是否到期"){show()}
                } else {
                    text(q.transfer)
                    if(s.mode==PocketTrial.Mode.CHALLENGE) {
                        val hintLabel = text(if (s.usedHint) "已请求提示："+q.prompt else "").apply {
                            visibility = if (s.usedHint) android.view.View.VISIBLE else android.view.View.GONE
                        }
                        if (!s.usedHint) {
                            lateinit var hintButton: Button
                            hintButton = action("看一条提示（此题会记为有帮助）") {
                                try {
                                    val next = PocketTrial.hint(visible, System.currentTimeMillis())
                                    store.write(visible, next)
                                    visible = next
                                    hintLabel.text = "已请求提示："+q.prompt
                                    hintLabel.visibility = android.view.View.VISIBLE
                                    hintButton.visibility = android.view.View.GONE
                                } catch (e: Exception) {
                                    Toast.makeText(this, "未能确认记录提示，内容尚未显示。草稿仍保留。", Toast.LENGTH_LONG).show()
                                }
                            }
                        }
                    }
                    val t=input("可选：先写自己的判断和解释；不愿保存可留空")
                    val h=choices(listOf("帮助条件未知／不想填写","自述未用提示或外援，且没见过本题","有提示、示例或其他帮助","已见过这道题或相同示例"))
                    action(if(parent==null)"封存首答，再看参考" else "封存首次作答（没有提示答案）") {
                        if(peerSealed(s,"followup"))return@action
                        val answer=t.text.toString();val help=PocketTrial.Help.values()[h()]
                        confirm("本地保存后首答不能改写；可以另写更正或彻底删除。","封存"){commit(store,visible){PocketTrial.submit(visible,answer,help,System.currentTimeMillis())}}
                    }
                }
            }
            PocketTrial.Phase.REFLECT, PocketTrial.Phase.CLOSED -> {
                text(if(s.phase==PocketTrial.Phase.CLOSED)"已收尾 · 不会继续提醒" else "复盘 · 不给能力打分",19)
                text(PocketTrial.label(s))
                if(s.answer!=null)text("首次作答（已封存）："+s.answer)
                if(s.phase==PocketTrial.Phase.REFLECT && parent==null)text("参考思路（不是评分）："+q.reference)
                if(s.practice!=null)text("实践自述："+s.practice)
                if(s.correction.isNotEmpty())text("你的补充："+s.correction)
                val t=input("可补充、更正或清空备注；不会改写首答",s.correction)
                action("保存补充"){commit(store,s){PocketTrial.correct(s,t.text.toString())}}
                if(s.phase==PocketTrial.Phase.REFLECT && parent!=null){ action("保存本场并返回比较页"){if(commit(store,visible){PocketTrial.close(visible,"filed")})finish()} } else if(s.phase==PocketTrial.Phase.REFLECT){
                    action("愿意再试，保存这次选择"){commit(store,visible){PocketTrial.close(visible,"continue")}}
                    action("下次换个方向"){commit(store,visible){PocketTrial.close(visible,"change")}}
                } else text("你的选择："+when(s.choice){"continue"->"愿意再试";"change"->"换方向";else->"停止"})
            }
        }
        if(s.phase!=PocketTrial.Phase.CLOSED)action("停止这次尝试") {
            confirm("停止后可查看和删除。不会解释为失败。","停止"){commit(store,visible){PocketTrial.close(visible,"stop")}}
        }
        if(parent!=null){action("返回本轮（保留已保存部分）"){finish()};return}
        action("回到记录（保留已保存部分）"){slot=null;show()}
        action("彻底删除这份本机记录"){confirm("同时删除首答、备注和本地选择，不能恢复。","删除"){commit(store,visible){null}}}
    }
}