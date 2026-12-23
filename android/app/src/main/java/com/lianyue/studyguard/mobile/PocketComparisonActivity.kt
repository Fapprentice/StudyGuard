package com.lianyue.studyguard.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.text.InputFilter
import android.view.WindowManager
import android.widget.*

/** Opt-in only, no recruitment, cloud, badge, AI, permissions or notification entry points. */
class PocketComparisonActivity : Activity() {
    private lateinit var view:LinearLayout
    private lateinit var store:PocketBookStore
    private var reviewMode=false
    private var reviewing:String?=null
    private var reportIndex:Int?=null
    override fun onCreate(savedInstanceState:Bundle?){super.onCreate(savedInstanceState);window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);store=PocketBookStore(this);reviewMode=savedInstanceState?.getBoolean("review", false)?:false;reviewing=savedInstanceState?.getString("reviewing")}
    override fun onSaveInstanceState(out:Bundle){super.onSaveInstanceState(out);out.putBoolean("review",reviewMode);out.putString("reviewing",reviewing)}
    override fun onResume(){super.onResume();draw()}
    private fun heading(s:String){ val sc=ScrollView(this);view=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;val p=dp(this@PocketComparisonActivity,18);setPadding(p,p,p,p)}
        sc.setBackgroundResource(R.drawable.sg_sky);sc.addView(view);setContentView(sc);txt(s,22)}
    private fun txt(s:String,size:Int=15){view.addView(TextView(this).apply{text=s;textSize=size.toFloat();setTextColor(UiTokens.INK);setPadding(0,dp(this@PocketComparisonActivity,4),0,dp(this@PocketComparisonActivity,6))})}
    private fun btn(s:String, f:()->Unit){view.addView(Button(this).apply{text=s;isAllCaps=false;setOnClickListener{f()}})}
    private fun radio(names:List<String>,selected:Int=0):()->Int{
        val g=RadioGroup(this);for((i,n)in names.withIndex()){val b=RadioButton(this);b.id=android.view.View.generateViewId();b.text=n;g.addView(b);if(i==selected)g.check(b.id)};view.addView(g)
        return{(0 until g.childCount).first{g.getChildAt(it).id==g.checkedRadioButtonId}}
    }
    private fun edit(h:String,limit:Int)=EditText(this).also{
        it.hint=h;it.filters=arrayOf(InputFilter.LengthFilter(limit));it.isSaveEnabled=false
        it.imeOptions=it.imeOptions or android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        it.importantForAutofill=android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS;view.addView(it)
    }
    private fun ask(s:String,run:()->Unit){AlertDialog.Builder(this).setMessage(s).setNegativeButton("取消",null).setPositiveButton("确认"){_,_->run()}.show()}
    private fun save(b:PocketComparison.B?,next:()->PocketComparison.B?,ok:()->Unit={}){
        try{store.write(b,next());ok();draw()}catch(e:Exception){AlertDialog.Builder(this).setMessage("未确认保存，可能是记录有变化。不会作为成功。").setPositiveButton("重新读取"){_,_->draw()}.show()}
    }
    private fun draw(){
        val b=try{store.read()}catch(e:Exception){
            heading("本机比较记录不可读");txt("不会自动覆盖。");btn("重试"){draw()};btn("删除损坏记录"){ask("清除这一轮，不影响其他本机记录。"){try{store.discardUnreadable();draw()}catch(ex:Exception){Toast.makeText(this,"删除未确认",Toast.LENGTH_SHORT).show()}}};return
        }
        if(b==null){
            heading("四场小实验");txt("只在本机；可随时退出或删除。两对合成材料，每对随机交替普通清单与挑战模式。先做原题，隔约定天数独立试未见题。不是能力测评；看过题、需提示或不愿交作品都会标为不可比较。")
            txt("本轮只验证一个窄方向：把经验写成能被反例检验的判断。两种题族是不同情境，不是两种能力分。试点题不在自由练习中；若参加过比较或在其他地方见过相同题，每场都要如实标为已见。删除后不会暗中保留参试标记。")
            txt("每场最高投入（分钟）");val mins=radio(listOf("10","15","20"),1)
            txt("实践后间隔");val days=radio(listOf("2 天（四场约 8 天）","3 天（约 12 天）","7 天（约 28 天）"),1)
            txt("两种方式使用同样资料");val aids=radio(listOf("仅纸笔","仅纸笔和离线参考（须标注）"))
            txt("时间约定：到期后 12 小时内封存复测首答，同一对题的超期时差不超过 6 小时。迟答仍可保留，时差过大则不可比较。请按真实时间，不调整手机时钟。")
            txt("三项固定判据：①有可执行的分支；②辨认反例或替代解释；③据此限缩结论或提出区分检查。必须有首答、无提示并满足①及另1项才算该题通过。结果和偏好分开。")
            btn("同意这次本机比较，冻结条件"){save(null,{PocketComparison.start(listOf(10,15,20)[mins()],listOf(2,3,7)[days()],listOf("仅纸笔","仅纸笔和离线参考（须标注）")[aids()],System.currentTimeMillis())})}
            btn("不参加，返回"){finish()};return
        }
        if(b.ended){
            heading("个人比较 · 仅在本机");val s=PocketComparison.result(b);txt(s.text,18)
            txt("已邀请本轮 4 场 · 有首答 ${b.rows.count{it.answer!=null}}/4 · 可判首答 ${s.graded}/4 · 条件可比 ${s.comparable}/2 对。本轮不是人群因果证据。")
            for(i in 0..3){val g=b.grades[i];val row=b.rows[i]
                txt("第 ${i+1} 场 · ${if(row.mode==PocketTrial.Mode.CHECKLIST)"普通" else "挑战"} · ${g?.mask?.countOneBits()?.toString()?.plus("/3") ?: "不可判"} · ${g?.reason ?: "未授权或无外部评阅"}")
            }
            erase(b);btn("返回"){finish()};return
        }
        if(reviewMode){blind(b);return}
        val reporting=reportIndex
        if(reporting!=null){
            heading("第 ${reporting+1} 场 · 条件记录")
            txt("未记录可以留空，绝不按零。是否按事先约定使用资料、时间和相近环境？")
            val prev=b.reports[reporting]
            val same=radio(listOf("未知／不想填","相同","条件改变或不可比"),when(prev?.comparable){null->0;true->1;false->2})
            val time=edit("可选 · 复测实际分钟数 1–240",3);time.inputType=android.text.InputType.TYPE_CLASS_NUMBER;time.setText(prev?.minutes?.toString()?:"")
            val burden=radio(listOf("打扰感未知","0 无","1 轻微","2 明显","3 强烈"),(prev?.burden?:-1)+1)
            btn("保存本次条件"){val raw=time.text.toString().trim();val m=raw.toIntOrNull()
                if(raw.isNotEmpty()&&(m==null || m !in 1..240)) Toast.makeText(this,"分钟数须为 1–240 或留空",Toast.LENGTH_SHORT).show()
                else save(b,{PocketComparison.report(b,reporting,PocketComparison.Report(listOf(null,true,false)[same()],m,(burden()-1).takeIf{it>=0}))},{reportIndex=null})}
            btn("返回，不更改"){reportIndex=null;draw()};return
        }
        heading("四场配对试用");if(b.rows.any{r->PocketTrial.bank.any{it.id==r.set}})txt("旧版题库与自由练习相同。为保持原题，本轮记录仍可用，但不会用于盲测比较。");txt("冻结：每场 ${b.minutes} 分钟内 · 延迟 ${b.days} 天 · ${b.allowed}。只在本机记录。")
        val idx=PocketComparison.editableIndex(b)
        for(i in 0..3){
            val s=b.rows[i]
            if(i==idx){btn("第 ${i+1} 场 · 进入${if(s.mode==PocketTrial.Mode.CHECKLIST)"普通清单" else "挑战"}"){startActivity(Intent(this,PocketTrialActivity::class.java).putExtra("pairBook",b.id).putExtra("slot",i))}}
            else if(s.phase==PocketTrial.Phase.CLOSED){if(b.grades.all{it==null})btn("第 ${i+1} 场 · ${if(b.reports[i]==null)"填写/略过条件" else "查看条件"}"){reportIndex=i;draw()} else txt("第 ${i+1} 场 · 已封存")}
            else txt("第 ${i+1} 场 · 尚未开始")
        }
        if(idx==-1) {
            if(b.reports.all{it!=null} && b.grades.any{it==null})btn("允许另一人只在本机盲评首答"){
                ask("仅当你愿意时，将设备交给没看过分组和任何提示的评阅者。只显示匿名题目和本机首答，不联网、不传文件。无人符合可略过。"){reviewMode=true;reviewing=null;draw()}}
            txt("你是否愿意自己再试？无盲评也可收尾，结果为未知。");val w=radio(listOf("暂不表态","愿意","不愿意"))
            btn("封存并查看本轮结果"){ask("查看结果后不再补填本轮评阅，以免事后选分。"){save(b,{PocketComparison.finish(b,listOf(null,true,false)[w()])})}}
        }
        erase(b);btn("暂时离开"){finish()}
    }
    private fun erase(b:PocketComparison.B){
        btn("停止并彻底删除这一轮"){ask("删除本轮四场首答、评阅和比较条件，不能恢复。不会删除普通记录，不会记作失败。"){save(b,{null},{reportIndex=null;reviewMode=false})}}
    }
    private fun blind(b:PocketComparison.B){
        heading("匿名本机评阅");txt("只看首次答案；不知道使用了哪种方式。知道分组、见过后答、不完整或无法判定时，请选不可评，不计失败。")
        val code=reviewing
        if(code==null){
            for(c in b.codes.sorted()) {val i=b.codes.indexOf(c);if(b.grades[i]==null)btn("材料 · "+c){reviewing=c;draw()} else txt(c+" · 已封存")}
            btn("结束盲评，交回设备"){reviewMode=false;reviewing=null;draw()};return
        }
        val i=b.codes.indexOf(code);val row=b.rows[i];txt(code+" · "+PocketTrial.question(row).transfer);txt("首答："+(row.answer?:"（无可审材料）"))
        val blind=radio(listOf("未授权／知晓分组／无法判","本人未看过分组，且此首答可逐项评阅"))
        val checks=listOf("① 有可执行判断分支","② 有合理反例或替代解释","③ 有区分检查或相应限缩结论").map{CheckBox(this).apply{text=it;view.addView(this)}}
        val reason=edit("写下判据依据或不可判原因（不写姓名）",400)
        btn("封存这份评阅"){val graded=blind()==1
            if(reason.text.isBlank() || (graded && row.answer==null))Toast.makeText(this,"请写原因，无首答不能给分。",Toast.LENGTH_SHORT).show()
            else {val mask=if(graded)checks.mapIndexed{j,c->if(c.isChecked)1 shl j else 0}.sum() else null
                save(b,{PocketComparison.review(b,i,PocketComparison.Review(graded,mask,reason.text.toString().trim()))},{reviewing=null})}}
        btn("暂不评这份"){reviewing=null;draw()}
    }
}