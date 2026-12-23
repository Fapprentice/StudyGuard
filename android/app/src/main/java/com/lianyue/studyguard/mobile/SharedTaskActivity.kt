package com.lianyue.studyguard.mobile

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.content.Intent
import android.text.InputType
import android.view.inputmethod.EditorInfo
import android.widget.*
import java.time.*
import java.util.concurrent.Executors
import org.json.JSONObject

class SharedTaskActivity:Activity(){
    private lateinit var book:SharedTaskBook
    private lateinit var vault:SharedTaskKey
    private lateinit var col:LinearLayout
    private var info="仅本机保存；不会从使用量、学习作品或工牌自动导入。"
    private val exec=Executors.newSingleThreadExecutor()
    private var running=false
    private fun dp(n:Int)=(n*resources.displayMetrics.density).toInt()
    override fun onCreate(s:Bundle?){super.onCreate(s);window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);title="我的任务";book=SharedTaskBook.open(this);vault=SharedTaskKey(this);draw()}
    override fun onDestroy(){exec.shutdown();super.onDestroy()}
    private fun txt(s:String,n:Int=16)=TextView(this).apply{text=s;textSize=n.toFloat();setTextColor(0xff18362f.toInt());setPadding(0,dp(3),0,dp(3))}
    private fun btn(s:String,f:()->Unit)=Button(this).apply{text=s;isAllCaps=false;setOnClickListener{guard(f)}}
    private fun guard(f:()->Unit){try{f()}catch(e:Exception){info=explain(e);Toast.makeText(this,info,Toast.LENGTH_LONG).show()}}
    private fun explain(e:Exception):String=when(e.message){
        "badge_full"->"已选六张；请明确撤下一张再选。"
        "bad_short_title"->"工牌短标题只支持 1–16 个基本汉字或英文可打印字符。"
        "bad_badge_due"->"工牌截止日期仅支持 2020–2099 年；请改期或先撤下卡片。"
        "row_changed"->"此任务已更新。请关闭编辑框，按最新内容重新编辑。"
        "invalid_title"->"请填写 1–160 个可见字符。"
        "repeat_needs_due"->"周期任务需要设置第一次截止时间。"
        "not_local","share_open_only"->"请从未完成、本机保存的任务开始共享。"
        "identity_changed","scope_identity_changed","epoch_changed"->"账号、设备或授权代次不同。未发出任务内容；不能用新身份重发旧队列。"
        "scope_off","no_credential"->"请先单独配置共享任务授权。原服务凭据不会用于这里。"
        "withdraw_pending"->"本机已停止，须先确认远端撤权。"
        "need_https_origin"->"地址必须是 HTTPS 服务根地址，不能含用户名、路径或参数。"
        "need_task_token"->"请输入运营端为本设备签发的任务专用凭据，不要使用使用量/健康令牌。"
        else->when(e){is TaskReply->if(e.status==404||e.status==503)"服务未开启共享任务或尚未升级；资料仍在本机。" else "服务未确认（${e.status} · ${e.code}）；待处理操作保留。"
            is java.time.DateTimeException->"截止时间请用 2027-01-10T18:00 这样的本地日期时间。"
            else->"本次未完成，数据未被当作已同步。请核对连接、权限或存储后重试。"}
    }
    private fun bg(f:()->String){if(running)return;running=true;info="正在确认，只以服务端回执为准…";draw()
        exec.execute {val result=try{f()}catch(e:Exception){explain(e)};runOnUiThread{if(!isDestroyed){running=false;info=result;draw()}}}}
    private fun confirm(title:String,body:String,yes:()->Unit){AlertDialog.Builder(this).setTitle(title).setMessage(body).setNegativeButton("取消",null).setPositiveButton("确认"){_,_->guard(yes)}.show()}
    private fun draw(){
        val sc=ScrollView(this);col=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(16),dp(16),dp(16),dp(24))};sc.addView(col);setContentView(sc)
        val b=try{book.snapshot()}catch(e:Exception){col.addView(txt("本机任务记录无法读取。没有覆盖，也未同步。"));return}
        val mode=b.getString("mode");col.addView(txt("我的任务",25));col.addView(txt(info,14));col.addView(btn("＋ 新建任务"){form(null)})
        val sync=btn(if(mode=="stopping")"重试远端撤权" else "立即同步"){bg{val eng=SharedTaskSync(book,SharedTaskHttps(vault.read()));val count=eng.sync();if(book.snapshot().getString("mode")=="off"){vault.clear();"本机和服务端已停用此设备的共享权限。"}else "本次已核对服务端，收到 $count 项变更。此状态不表示工牌已收到。"}}
        sync.isEnabled=mode!="off"&&!running;col.addView(sync)
        if(mode=="off"){val setup=btn("单独授权云任务"){setup()};setup.isEnabled=!running;col.addView(setup)}
        if(mode=="off"&&b.has("pin"))col.addView(btn("更换云任务账号或设备"){confirm("解除旧身份绑定","旧队列不会发往新账号；保留本机隔离副本，不会自动共享。"){vault.clear();book.forgetIdentity();draw()}})
        if(mode=="on")col.addView(btn("停止此设备的云授权"){confirm("停止云共享","立即在本机阻止发送；远端导入的受控任务会从本机移除，自己创建的内容保留为隔离副本。其他离线设备尚未擦除。可稍后联网处理远端撤权。"){book.stop();info="本机已停；须联网完成远端撤权。";draw()}})
        col.addView(btn("任务迁移 · 导入和导出"){startActivity(Intent(this,TaskTransferActivity::class.java))})
        col.addView(btn("跨端续学 · 单次独立授权"){startActivity(Intent(this,PrivateHandoffActivity::class.java))})
        col.addView(btn("AI Passport 设备中心"){if(android.os.Build.VERSION.SDK_INT<29){info="此设备中心需要 Android 10 或以上。";draw()}else startActivity(Intent().setClassName(this,"cn.folotoy.passport.studio.MainActivity"))})
        val notices=b.optJSONObject("badge")?.optJSONArray("feedback");if(notices!=null&&notices.length()>0){val last=notices.getJSONObject(notices.length()-1);col.addView(txt("工牌回传未采纳："+last.getString("reason")+"（操作 "+last.getInt("op")+"）。已保留记录，未当作完成。",14))}
        val rows=b.getJSONObject("rows");val list=rows.keys().asSequence().map{rows.getJSONObject(it)}.sortedBy{it.getJSONObject("local").getBoolean("done")}.toList()
        if(list.isEmpty())col.addView(txt("还没有任务。新建后默认仅在手机上。",15))
        for(r in list){val id=r.getString("id");val f=r.getJSONObject("local");val m=r.getString("mode")
            val group=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(8),dp(8),dp(8),dp(8))}
            val status=when(m){"local"->if(r.optBoolean("retired"))"旧授权的本机留存 · 不再共享" else "仅本机";"revoking"->"本机已撤下共享，远端待处理";"old-scope"->"旧授权已封锁";"conflict"->"两端修改冲突";"deleting"->"删除待确认";else->if(r.getLong("rev")==0L||r.has("op")||!SharedTaskBook.equalFields(f,r.getJSONObject("base")))"本机已存 · 待同步" else if(b.optLong("peerCursor")>=r.getLong("rev"))"云已收 · 对端已取（非已读）" else "云已收 · 对端未知"}
            val type=when(f.getString("kind")){"main"->"主线";"side"->"支线";else->"无分类"}
            val due=if(f.isNull("due"))"无截止" else Instant.ofEpochMilli(f.getLong("due")).atZone(ZoneId.systemDefault()).toLocalDateTime().toString()
            group.addView(txt((if(f.getBoolean("done"))"☑ " else "□ ")+f.getString("title"),18));group.addView(txt("$type · $due · $status",13))
            if(m=="conflict"){val remote=r.getJSONObject("conflict");group.addView(txt("本机："+describe(f)+"\n云端："+describe(remote),14))
                group.addView(btn("采用本机版本"){book.resolve(id,false);draw()});group.addView(btn("采用云端版本"){book.resolve(id,true);draw()})}
            else if(m in listOf("local","share")){group.addView(btn(if(f.getBoolean("done"))"恢复未完成" else "完成本期"){book.edit(id,JSONObject(f.toString()).put("done",!f.getBoolean("done")),f);draw()})
                group.addView(btn("编辑"){form(r)})
                group.addView(btn(if(r.has("badgeTitle"))"投卡设置 · "+r.getString("badgeTitle") else "显示到工牌"){val short=EditText(this).apply{hint="工牌短标题 · 最多16字";setSingleLine(true);setText(if(r.has("badgeTitle"))r.getString("badgeTitle") else f.getString("title"))};AlertDialog.Builder(this).setTitle("选择工牌卡片（与云授权无关）").setMessage("仅在加密同步时发送短标题、类型、截止和状态。满六张时先撤下其他卡片。").setView(short).setNegativeButton("取消",null).setNeutralButton("撤下"){_,_->guard{book.project(id,null);draw()}}.setPositiveButton("选这张"){_,_->guard{book.project(id,short.text.toString());draw()}}.show()})
                if(m=="local"&&mode=="on"&&!r.has("retired"))group.addView(btn("共享这条任务"){confirm("允许这条任务跨端共享？","将发送标题、类型、截止、状态和周期；周期含后续各期。不发送作品、健康或附件。"){book.share(id);draw()}})
                if(m=="share")group.addView(btn("撤回此任务的共享"){confirm("停止共享","仅提交标识申请撤回云端任务；自己创建的保留独立副本，其他设备导入的受控副本将清理。离线工牌需要下次同步才能撤卡。"){book.withdraw(id);draw()}})
                group.addView(btn("删除"){confirm("删除任务","本机任务立即删除。共享任务删除在服务端确认后生效。"){book.erase(id);draw()}})}
            col.addView(group)
        }
    }
    private fun describe(f:JSONObject)=listOf(f.getString("title"),f.getString("kind"),if(f.isNull("due"))"无截止" else Instant.ofEpochMilli(f.getLong("due")).atZone(ZoneId.systemDefault()).toLocalDateTime().toString(),f.optJSONObject("recurrence")?.optString("frequency")?:"不重复",if(f.getBoolean("done"))"已完成" else "未完成").joinToString(" · ")
    private fun input(c:LinearLayout,h:String,v:String="")=EditText(this).apply{hint=h;setSingleLine(true);setText(v);c.addView(this)}
    private fun options(c:LinearLayout,labels:List<String>,index:Int)=Spinner(this).apply{adapter=ArrayAdapter(this@SharedTaskActivity,android.R.layout.simple_spinner_dropdown_item,labels);setSelection(index.coerceAtLeast(0));c.addView(this)}
    private fun form(row:JSONObject?){
        val box=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(14),0,dp(14),0)};val f=row?.getJSONObject("local");val title=input(box,"任务标题",f?.optString("title")?:"")
        val kinds=listOf("none","main","side");val freq=listOf("none","daily","weekdays","weekly")
        val kind=options(box,listOf("无标签","主线","支线"),kinds.indexOf(f?.optString("kind")))
        val due=input(box,"截止（可选）2027-01-10T18:00",if(f!=null&&!f.isNull("due"))Instant.ofEpochMilli(f.getLong("due")).atZone(ZoneId.systemDefault()).toLocalDateTime().toString() else "")
        val quick=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL};box.addView(quick)
        fun at(delta:Long){val today=LocalDate.now().plusDays(delta);val t=try{LocalDateTime.parse(due.text.toString()).toLocalTime()}catch(e:java.time.format.DateTimeParseException){LocalTime.of(18,0)};due.setText(today.atTime(t).toString())}
        listOf("今天" to 0L,"明天" to 1L).forEach{(label,delta)->quick.addView(btn(label){at(delta)},LinearLayout.LayoutParams(0,-2,1f))}
        quick.addView(btn("选日期"){val t=try{LocalDateTime.parse(due.text.toString())}catch(e:java.time.format.DateTimeParseException){LocalDate.now().atTime(18,0)}
            android.app.DatePickerDialog(this,{_,y,mo,day->android.app.TimePickerDialog(this,{_,h,m->due.setText(LocalDateTime.of(y,mo+1,day,h,m).toString())},t.hour,t.minute,true).show()},t.year,t.monthValue-1,t.dayOfMonth).show()
        },LinearLayout.LayoutParams(0,-2,1.3f));quick.addView(btn("清除"){due.setText("")},LinearLayout.LayoutParams(0,-2,1f))
        val rule=options(box,listOf("不重复","每天","工作日","每周"),freq.indexOf(f?.optJSONObject("recurrence")?.optString("frequency")))
        box.addView(txt("新建默认仅本机；创建后可单独选择云共享。",13))
        val d=AlertDialog.Builder(this).setTitle(if(row==null)"新建任务" else "编辑任务").setView(box).setNegativeButton("取消",null).setPositiveButton("保存",null).create()
        d.setOnShowListener{val save=d.getButton(AlertDialog.BUTTON_POSITIVE);save.setOnClickListener{guard {
            val dms=due.text.toString().trim().takeIf{it.isNotEmpty()}?.let{LocalDateTime.parse(it).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()}
            val p=SharedTaskBook.fields(title.text.toString(),kinds[kind.selectedItemPosition],dms,f?.getBoolean("done")?:false,freq[rule.selectedItemPosition],f?.optJSONObject("recurrence")?.optString("timeZone")?:ZoneId.systemDefault().id)
            if(row==null)book.add(p)else book.edit(row.getString("id"),p,f);d.dismiss();info="已保存在本机。";draw()
        }};title.imeOptions=EditorInfo.IME_ACTION_DONE;title.setOnEditorActionListener{_,a,_->if(a==EditorInfo.IME_ACTION_DONE){save.performClick();true}else false}};d.show()
    }
    private fun setup(){
        val box=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(14),0,dp(14),0)}
        box.addView(txt("仅向下方服务验证任务专用身份。启用后可读取此账号已共享的任务。已有本机清单不会自动上传。",14))
        val url=input(box,"HTTPS 服务根地址");val dev=input(box,"任务设备 ID");val token=input(box,"任务专用令牌（不是使用量令牌）");token.inputType=InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD;token.isSaveEnabled=false
        AlertDialog.Builder(this).setTitle("连接共享任务").setView(box).setNegativeButton("取消",null).setPositiveButton("验证并授权"){_,_->guard{
            val h=TaskHost(url.text.toString().trim().trimEnd('/'),dev.text.toString().trim(),token.text.toString().trim());token.text.clear()
            bg{val auth=SharedTaskSync(book,SharedTaskHttps(h)).identity();require(auth.getString("deviceId")==h.device);val old=book.snapshot().optString("pin");require(old.isEmpty()||old=="${h.url}|${auth.getString("accountId")}|${h.device}"){"identity_changed"}
                vault.write(h);book.activate(h.url,auth.getString("accountId"),h.device,auth.getLong("scopeEpoch"));"任务授权已验证；未上传本地清单。"}
        }}.show()
    }
}
