package com.lianyue.studyguard.mobile

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.text.InputType
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.*
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/** Foreground-only opt in. No broadcasts, automatic QR scanning, clipboard logging, or background sync. */
class PrivateHandoffActivity:Activity(){
    private lateinit var s:HandoffSafe
    private lateinit var col:LinearLayout
    private var notice="本机挑战不会自动续接。此处只处理你选中的公开练习，不计入盲测。"
    private val direct:Boolean get()=intent.getBooleanExtra("lanDirect",false)
    private var busy=false
    private val work=Executors.newSingleThreadExecutor()
    override fun onCreate(b:Bundle?){super.onCreate(b);window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);title=if(direct)"附近电脑续学"else "跨端续学";s=HandoffSafe(this,direct);draw()}
    override fun onDestroy(){work.shutdown();super.onDestroy()}
    private fun flow():HandoffFlow{val c=s.snapshot().getJSONObject("config");return HandoffFlow(s::snapshot,{f->s.tx{f(it)}},if(direct)HandoffLanConnect.wire(c) else SharedTaskHttps(TaskHost(c.getString("url"),c.getString("device"),c.getString("token")),"/v1/continuations"),readOrigin={slot->PocketStore(this,slot).read()})}
    private fun dp(i:Int)=(resources.displayMetrics.density*i).toInt()
    private fun label(t:String,size:Int=15)=TextView(this).apply{text=t;textSize=size.toFloat();setPadding(0,dp(4),0,dp(4));setTextColor(0xff233e36.toInt())}
    private fun button(t:String,f:()->Unit){col.addView(Button(this).apply{text=t;isAllCaps=false;isEnabled=!busy;setOnClickListener{safe(f)}})}
    private fun why(e:Exception)=when(e){
        is TaskReply->"续接服务未确认（"+e.status+" · "+e.code+"）。没有将任务令牌或明文资料改走其他接口。"
        is java.security.NoSuchAlgorithmException->"本机不支持所需的 X25519。续接已禁用；本机挑战不受影响。"
        else->when(e.message){"frozen"->"本次首次提交已经保存，不能替换。";"peer_already_first"->"已取到另一端的首答凭据，不能再补作本次首答。可回产生作品的设备查看。";"stage_unavailable"->"复测尚未到期或已经收尾，目前没有可续作的题目。";"origin_changed"->"原挑战已变化，请回原页面重新选择。";"already_offered"->"这次尝试已有续接邀请。请用原邀请，或先撤回并确认。";"scope_changed"->"服务返回的账号、设备或授权代次改变。已停止发送。";"unavailable_pack"->"此题包未缓存，不能在此端提交。";"no_local_source"->"本机尚未产生可评阅的作品。";else->"本次操作未确认。请核对配对、网络或本机存储；不会退回明文。"}}
    private fun safe(f:()->Unit){try{f()}catch(e:Exception){notice=why(e);Toast.makeText(this,notice,Toast.LENGTH_LONG).show()}}
    private fun network(f:()->String){if(busy)return;busy=true;notice="正在确认服务回执…";draw()
        work.execute{val n=try{f()}catch(e:Exception){why(e)};runOnUiThread{if(!isDestroyed){busy=false;notice=n;draw()}}}}
    private fun confirm(t:String,body:String,f:()->Unit){AlertDialog.Builder(this).setTitle(t).setMessage(body).setNegativeButton("取消",null).setPositiveButton("确认"){_,_->safe(f)}.show()}
    private fun form()=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(12),0,dp(12),0)}
    private fun input(c:LinearLayout,t:String,password:Boolean=false)=EditText(this).apply{hint=t;setSingleLine(true);isSaveEnabled=false
        inputType=if(password) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        imeOptions=imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;importantForAutofill=android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS;c.addView(this)}
    private fun opts(c:LinearLayout,values:List<String>)=Spinner(this).apply{adapter=ArrayAdapter(this@PrivateHandoffActivity,android.R.layout.simple_spinner_dropdown_item,values);c.addView(this)}
    private fun dialog(t:String,c:LinearLayout,ok:String,f:()->Unit){val d=AlertDialog.Builder(this).setTitle(t).setView(ScrollView(this).apply{addView(c)}).setNegativeButton("取消",null).setPositiveButton(ok,null).create()
        d.setOnShowListener{d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener{safe{f();d.dismiss()}}};d.show()}
    private fun draw(){
        col=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(18),dp(15),dp(18),dp(22))};setContentView(ScrollView(this).apply{addView(col)})
        col.addView(label(if(direct)"附近电脑续学 · 不经云" else "跨端续学",25));if(!direct)button("附近电脑直连 · 不经云"){startActivity(android.content.Intent(this,PrivateHandoffActivity::class.java).apply{putExtra("lanDirect",true);for(k in listOf("originSlot","originRev"))if(intent.hasExtra(k))putExtra(k,intent.getIntExtra(k,-1));intent.getStringExtra("originId")?.let{putExtra("originId",it)}})};col.addView(label(notice));val doc=try{s.snapshot()}catch(e:Exception){col.addView(label("本机续接记录无法验证，未覆盖。"));return}
        val c=doc.optJSONObject("config")
        if(c==null){if(direct)button("导入附近电脑发起的直连邀请"){lanSetup()} else button("配置独立的续接授权"){setup()}}else if(c.optBoolean("stopping")){
            col.addView(label("本机已停止发送；等待服务端撤权。"));button("重试撤权回执"){network{flow().sync();"远端撤权已确认。"}}
        }else{
            col.addView(label("设备："+c.getString("device")+" ↔ "+c.getString("peer")))
            if(!c.optBoolean("confirmed")){val pair=c.getJSONObject("pair");col.addView(label("本机公开配对码（不是密钥）："));col.addView(label(pair.getString("public")).apply{setTextIsSelectable(true)})
                button("输入另一台设备的公开码"){val box=form();val key=input(box,"另一端显示的公开码");dialog("仅通过可信的当面或已有保护通道交换",box,"比较指纹"){val pub=key.text.toString().trim()
                    val secret=HandoffPair.derive(pair,pub);val stamp=HandoffPair.sas(c.getString("account"),c.getString("device"),pair.getString("public"),c.getString("peer"),pub)
                    confirm("两端指纹完全一致？",stamp+"\n请在另一端独立核对这四组字符；任何一组不同都请取消。"){s.tx{j->val conf=j.getJSONObject("config");require(conf.getJSONObject("pair").getString("public")==pair.getString("public"));conf.put("peerPublic",pub).put("key",secret).put("confirmed",true)};notice="已在本机确认配对。另一端也需独立确认。";draw()}
                }} 
            }else{if(intent.hasExtra("originSlot"))button("续接我正在做的这次挑战"){currentOffer()};button("发起一项公开挑战"){newOffer()};button("检查邀请、发送和接收回执"){network{flow().sync();"已核对双方的续接状态。对端取到资料不等于看过作品。"}}}
            button("停止整个续接授权"){confirm("停止发送并撤权","立即清除本次关联的摘要与待发消息，服务撤权需联网。你在本机写的作品独立保留。"){flow().stop();notice="本机已停，点击重试撤权确认远端。";draw()}}
            if(c.optBoolean("confirmed")){val rows=doc.getJSONObject("offers");for(h in rows.keys()){val r=rows.getJSONObject(h);val st=r.getString("state");if(st in setOf("revoked","expired"))continue
                val alive=r.getLong("expiresAt")>System.currentTimeMillis() && st!="revoking";val own=r.getString("from")==c.getString("device")
                col.addView(label((if(own)"我发起的挑战 " else "来自 "+r.getString("from")+" 的邀请 ")+h.take(8),19));col.addView(label("允许回传量尺："+if(r.getBoolean("allowRubric"))"是" else "否"))
                val d=r.optJSONObject("descriptor");val content=d?.let{HandoffOrdinary.render(it)}
                if(!alive){col.addView(label("已停用，尚未确认的撤回可点上面的检查重试。"));continue}
                if(!own&&!r.optBoolean("consent"))button("接受此尝试（先查看权限）"){confirm("接受此尝试？","对端："+r.getString("from")+"；尝试："+r.getString("attemptId")+"。仅收取公开题目、版本及帮助条件。"+if(r.getBoolean("allowRubric"))"允许稍后手选并发回三项量尺，不含作品。" else "不允许回送量尺。"){flow().accept(h);notice="已在本机同意，检查邀请以通知对端。";draw()}}
                if(d!=null){col.addView(label((content?:"题包未缓存，不能以其他题目代替。")+"\n题包："+d.getString("packVersion")+" · "+d.getString("stage")+" · 帮助 "+d.getString("help")))}
                val raw=doc.getJSONObject("works").optJSONObject(r.getString("attemptId"));if(r.optJSONObject("incoming")?.has("first-sealed")==true&&raw==null)col.addView(label("对端已保存首次作答。正文未传入本机，请到原端复盘。"))
                if(r.has("originSlot")&&content!=null)button("回到本机原挑战"){startActivity(android.content.Intent(this,PocketTrialActivity::class.java).putExtra("resumeOrdinary",r.getInt("originSlot")).putExtra("resumeId",r.getString("attemptId")))}
                if(!r.has("originSlot")&&raw==null&&r.optJSONObject("incoming")?.has("first-sealed")!=true&&content!=null&&r.optBoolean("consent"))button("本机作答 · 冻结首次提交"){answer(h)}else if(raw!=null)col.addView(label("本机首答已冻结；作品不上传。"))
                if(!own&&raw?.has("localText")==true&&r.getBoolean("allowRubric")&&r.optJSONObject("out")?.has("rubric")!=true)button("评阅本机作品并选择回传量尺"){rubric(h)}
                if(!r.getBoolean("allowRubric") && own && r.optJSONObject("incoming")?.has("first-sealed")==true)col.addView(label("未授权回传量尺，请到作品所在设备复盘。"))
                val other=r.optJSONObject("incoming")?.optJSONObject("rubric")?.optJSONObject("payload")
                if(other!=null)col.addView(label("另一端所报告，非本机核查："+other.getString("rubricVersion")+"（条件描述／论据／解释） "+other.getJSONArray("marks")+"，条件："+other.getString("conditions")))
                if(r.optBoolean("firstConflict"))col.addView(label("双方都已首答：分别保留，不核定先后、独立性或较高得分。"))
                val out=r.optJSONObject("out");if(out!=null)for(k in out.keys()){val v=out.getJSONObject(k);col.addView(label(k+"："+if(v.optBoolean("received"))"对端已保存，非已读" else if(v.optBoolean("sent"))"服务已收，等待对端" else "待发送",13))}
                else col.addView(label(if(st=="pending")"待发送邀请" else if(st=="offered")"待双方同意或取到题包" else "尚无消息"))
                button("撤回本次续接"){confirm("撤回本次","清理待发与关联摘要，不删除独立作品。离线设备须重新连线才会知道。"){flow().revoke(h);notice="本机已撤回。检查邀请以确认远端。";draw()}}
            }}
        }
        val works=doc.getJSONObject("works");if(works.length()>0)col.addView(label("独立保留的本机作品",20));for(id in works.keys()){button("查看本机作品 "+id.take(8)){AlertDialog.Builder(this).setTitle("仅本机").setMessage(works.getJSONObject(id).optString("localText","正文已删除。")).setPositiveButton("关闭",null).setNegativeButton("删除正文"){_,_->confirm("删除本机正文","只留无内容的首答凭据，不能借删除重新提交。"){s.tx{it.getJSONObject("works").getJSONObject(id).remove("localText")};draw()}}.show()}}
    }
    private fun lanSetup(){val box=form();box.addView(label("请在自己电脑的 StudyGuard 开启限时直连，把它显示的本次邀请填入。不会搜索附近设备，不读剪贴板，不使用云账号、云令牌或旧局域网接口。"))
        val field=input(box,"电脑显示的完整直连邀请",true);dialog("手动验证本次附近邀请",box,"连接并核验"){val raw=field.text.toString().trim();field.text.clear();network{
            val c=HandoffLanConnect.invite(raw);s.tx{require(!it.has("config"));it.put("config",c)};"已核对直连邀请和电脑证书。现在须在两端当面交换公开码并比对指纹。"}}}
    private fun setup(){val b=form();b.addView(label("需要同账号两端各自的 H1 续接专用授权；不会读取任务、使用量或健康令牌。普通服务未开通此功能会保持本机模式。"));val url=input(b,"HTTPS 服务根地址");val dev=input(b,"本机 H1 设备 ID");val peer=input(b,"另一端 H1 设备 ID");val tok=input(b,"本机 H1 专用令牌",true)
        dialog("验证服务身份，不上传资料",b,"验证"){val host=TaskHost(url.text.toString().trim().trimEnd('/'),HandoffCodec.id(dev.text.toString().trim()),tok.text.toString().trim());val target=HandoffCodec.id(peer.text.toString().trim());require(target!=host.device);tok.text.clear()
            network{val pair=HandoffPair.generate();val res=SharedTaskHttps(host,"/v1/continuations").send(JSONObject().put("action","status"));require(res.getInt("protocol")==1&&res.getString("deviceId")==host.device&&res.getLong("scopeEpoch")>0)
                s.tx{require(!it.has("config"));it.put("config",JSONObject().put("url",host.url).put("device",host.device).put("peer",target).put("account",res.getString("accountId")).put("scope",res.getLong("scopeEpoch")).put("token",host.token).put("pair",pair).put("confirmed",false))};"独立授权已核对；请当面交换公开码和比对指纹。"}
        }}
    private fun current():HandoffOrdinary.Source?{if(!intent.hasExtra("originSlot"))return null;val slot=intent.getIntExtra("originSlot",-1)
        if(slot !in 0..3)return null;val original=PocketStore(this,slot).read()?:return null
        if(original.id!=intent.getStringExtra("originId")||original.rev!=intent.getIntExtra("originRev",-1))return null
        return HandoffOrdinary.source(slot,original,System.currentTimeMillis())}
    private fun currentOffer(){val origin=current()?:error("origin_changed")
        require(HandoffOrdinary.supported(origin.descriptor)){"stage_unavailable"}
        // Do not fork the same ordinary attempt into two separate scopes or transports.
        fun checkOther(){val other=HandoffSafe(this,!direct).snapshot().getJSONObject("offers");require(other.keys().asSequence().none{val r=other.getJSONObject(it);r.optString("attemptId")==origin.id&&r.getLong("expiresAt")>System.currentTimeMillis()&&r.optString("state") !in setOf("expired","revoked")}){"already_offered"}}
        checkOther();val box=form();val d=origin.descriptor;box.addView(label("续接当前尝试（不会复制成新题）："+origin.id+"\n题包："+d.getString("packVersion")+" · "+d.getString("challengeId")+" · "+d.getString("stage")+"\n实际已知帮助："+d.getString("help")+"。不传目标、草稿、首答或参考答案。"))
        val allow=CheckBox(this).apply{text="允许另一端主动发回最小量尺摘要（默认不允许）"};box.addView(allow);dialog("核对当前进度及授权",box,"保存本次邀请"){checkOther();flow().offerCurrent(origin,allow.isChecked);notice="已保存针对原尝试的邀请；点击检查后才发送。";draw()}}
    private fun newOffer(){val b=form();val ids=HandoffPacks.tasks.keys.toList();b.addView(label("仅使用共同公开题包 h1-transfer-v1。作品、首次答案、能力推断均不会发出。"));val pick=opts(b,ids.map{HandoffPacks.tasks[it]!!});val allow=CheckBox(this).apply{text="允许对端回送三项量尺摘要（默认不允许）"};b.addView(allow)
        dialog("选择公开挑战",b,"本机创建邀请"){flow().offer(ids[pick.selectedItemPosition],allow.isChecked);notice="邀请已在本机创建，点击检查后发送。";draw()}}
    private val helps=listOf("none","material","hint","example","external","unknown")
    private fun answer(h:String){val b=form();val raw=input(b,"写在此设备的首次作答");raw.setSingleLine(false);raw.minLines=3;b.addView(label("这次实际用了什么帮助？"));val help=opts(b,listOf("未借助","查资料","提示","示例","他人/工具","未知"));help.setSelection(5)
        dialog("首答正文留在本机",b,"冻结首答"){flow().first(h,raw.text.toString(),helps[help.selectedItemPosition]);notice="本机已冻结，仅首答标识和帮助条件待发送。";draw()}}
    private fun rubric(h:String){val b=form();val marks=listOf("条件描述","论据","解释").map{b.addView(label(it));opts(b,listOf("不确定","未见","已见"))};b.addView(label("评量的条件"));val help=opts(b,listOf("独立","查资料","提示","示例","他人/工具","未知"));help.setSelection(5)
        dialog("仅授权回传以下最小摘要",b,"冻结摘要"){flow().rubric(h,JSONArray().apply{marks.forEach{val i=it.selectedItemPosition;if(i==0)put(JSONObject.NULL)else put(i-1)}},helps[help.selectedItemPosition]);notice="量尺摘要待发送；不含作品。";draw()}}
}