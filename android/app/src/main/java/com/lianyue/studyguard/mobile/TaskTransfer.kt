package com.lianyue.studyguard.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.widget.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.util.UUID

internal object TaskTransfer {
    const val format="studyguard-task-transfer-v1"
    const val maxItems=200
    const val maxBytes=262144
    data class Candidate(val source:String,val oldId:String,val fields:JSONObject){val key:String get()=source+":"+oldId}
    fun source(v:String)=UUID.fromString(v).toString().also{require(it==v.lowercase()&&v.length==36){"source_invalid"}}
    fun read(input:InputStream):List<Candidate> {
        val bytes=input.use{val out=ByteArrayOutputStream();val block=ByteArray(8192);while(true){val n=it.read(block);if(n<0)break;require(out.size()+n<=maxBytes){"transfer_too_large"};out.write(block,0,n)};out.toByteArray()}
        val str=Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();val j=JSONObject(str);HandoffCodec.exact(j,"format","sourceId","items");require(j.get("format")==format)
        val src=source(j.get("sourceId") as String);val arr=j.getJSONArray("items");require(arr.length() in 1..maxItems);val seen=mutableSetOf<String>()
        return (0 until arr.length()).map{i->val o=arr.getJSONObject(i);HandoffCodec.exact(o,"id","fields");val oid=HandoffCodec.id(o.get("id") as String);require(seen.add(oid)){"duplicate_source_id"}
            val f=o.getJSONObject("fields");val keys=mutableListOf("title","kind","due","done");if(f.has("recurrence"))keys+="recurrence";HandoffCodec.exact(f,*keys.toTypedArray())
            require(f.get("title") is String && f.get("kind") is String && f.get("done") is Boolean && (f.isNull("due")||f.get("due") is Int||f.get("due") is Long)){"bad_fields"}
            if(f.has("recurrence")){val rec=f.getJSONObject("recurrence");HandoffCodec.exact(rec,"frequency","timeZone");require(rec.get("frequency") in listOf("daily","weekdays","weekly") && rec.get("timeZone") is String){"invalid_recurrence"}}
            Candidate(src,oid,SharedTaskBook.checked(f))
        }
    }
}
class TaskTransferActivity:Activity(){
    private lateinit var book:SharedTaskBook
    private lateinit var body:LinearLayout
    private var items:List<TaskTransfer.Candidate> = emptyList()
    private val selected=mutableSetOf<String>()
    private val exporting=mutableSetOf<String>();private var exportBytes:ByteArray?=null
    private var info="旧应用只在你手动导出后才提供文件。这一步不会扫其他应用、收集配对信息或修改原清单。"
    override fun onCreate(b:Bundle?){super.onCreate(b);window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);book=SharedTaskBook.open(this);draw()}
    private fun dp(i:Int)=(resources.displayMetrics.density*i).toInt()
    private fun label(t:String,size:Int=16)=TextView(this).apply{text=t;textSize=size.toFloat();setPadding(0,dp(4),0,dp(5))}
    private fun button(t:String,f:()->Unit){body.addView(Button(this).apply{text=t;isAllCaps=false;setOnClickListener{try{f()}catch(e:Exception){info="未导入，原有清单未被覆盖。请重新选择经过旧应用导出的清单。";draw()}}})}
    @Deprecated("framework callback")
    override fun onActivityResult(requestCode:Int,resultCode:Int,data:Intent?){super.onActivityResult(requestCode,resultCode,data)
        if(requestCode==42){val bytes=exportBytes;exportBytes=null
            if(resultCode==RESULT_OK){val dest=data?.data
                if(bytes==null||dest==null||dest.scheme!="content"){info="导出上下文未保留，请重新选择。"}
                else try{val out=contentResolver.openOutputStream(dest,"wt")?:error("no_writer");out.use{it.write(bytes);it.flush()};val check=contentResolver.openInputStream(dest)?:error("no_reader")
                    check.use{input->val block=ByteArray(8192);var pos=0;while(true){val n=input.read(block);if(n<0)break;require(pos+n<=bytes.size);for(i in 0 until n)require(block[i]==bytes[pos+i]);pos+=n};require(pos==bytes.size)}
                    info="已核对选取位置的导出内容。未选项目、账号和设备资料未写入。";exporting.clear()
                }catch(e:Exception){info="所选位置未能确认完整写入。不要把该文件当作备份，请换可信位置重试。"}}
            draw();return}
        if(requestCode!=41||resultCode!=RESULT_OK)return;val uri=data?.data?:return;items= emptyList();selected.clear()
        if(uri.scheme!="content"){info="仅接受你在系统文件选择器选取的文件。";draw();return}
        try{val stream=contentResolver.openInputStream(uri)?:error("unavailable");items=TaskTransfer.read(stream);info="读取完成。请核对并勾选希望导入的项目；不会自动共享或投卡。"}catch(e:Exception){info="文件无法读取、超过限制或含非任务字段。没有导入任何数据。"};draw()
    }
    private fun chooseExport(){
        val doc=book.snapshot();val rows=doc.getJSONObject("rows");val ids=rows.keys().asSequence().filter{rows.getJSONObject(it).getString("mode") in listOf("local","share")}.toList()
        if(ids.isEmpty()){info="没有可导出的本机任务。";draw();return}
        exporting.retainAll(ids.toSet());val labels=ids.map{itId->val f=rows.getJSONObject(itId).getJSONObject("local");(if(f.getBoolean("done"))"已完成 · " else "待办 · ")+f.getString("title")}.toTypedArray()
        AlertDialog.Builder(this).setTitle("选择要导出的任务（明文）").setMultiChoiceItems(labels,BooleanArray(ids.size){ids[it] in exporting}){_,i,on->if(on)exporting+=ids[i] else exporting-=ids[i]}
            .setNegativeButton("取消"){_,_->exporting.clear()}.setPositiveButton("预览导出"){_,_->
                if(exporting.size !in 1..TaskTransfer.maxItems){info="请选择 1–200 条。";draw();return@setPositiveButton}
                val picked=exporting.toList();val shown=picked.associateWith{JSONObject(rows.getJSONObject(it).getJSONObject("local").toString())}
                AlertDialog.Builder(this).setTitle("将 "+picked.size+" 条任务保存到文件？").setMessage("文本包括所选标题、类别、截止、周期和状态。不会导出健康、作品、密钥或投卡配置。文件本身不加密，仅选择自己信任的位置。")
                    .setNegativeButton("取消",null).setPositiveButton("选择保存位置"){_,_->try{
                        exportBytes=book.exportSelected(shown);startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply{addCategory(Intent.CATEGORY_OPENABLE);type="application/json";putExtra(Intent.EXTRA_TITLE,"StudyGuard-任务迁移.json")},42)
                    }catch(e:Exception){exportBytes=null;info="清单已变化或无法导出，请重新预览。";draw()}}.show()
            }.show()
    }
    private fun draw(){body=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(dp(16),dp(16),dp(16),dp(20))};setContentView(ScrollView(this).apply{addView(body)})
        body.addView(label("任务迁移",24));body.addView(label(info,14))
        button("选取旧伴侣导出文件"){startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply{addCategory(Intent.CATEGORY_OPENABLE);type="*/*"},41)}
        button("导出我选择的本机清单"){chooseExport()}
        val seen=try{book.snapshot().optJSONObject("imported")?:JSONObject()}catch(e:Exception){body.addView(label("本机任务记录不可读。未修改。"));return}
        if(items.isEmpty())return
        body.addView(label("共有 "+items.size+" 条；同名仍是不同任务，只有同一来源编号会跳过。",14))
        for(c in items){val f=c.fields;val old=seen.has(c.key);body.addView(CheckBox(this).apply{text=(if(old)"已导入过 · "else "")+f.getString("title");isChecked=c.key in selected&&!old;isEnabled=!old;setOnCheckedChangeListener{_,on->if(on)selected.add(c.key)else selected.remove(c.key)}})
            val due=if(f.isNull("due"))"无截止" else java.time.Instant.ofEpochMilli(f.getLong("due")).atZone(java.time.ZoneId.systemDefault()).toLocalDateTime().toString()
            val kind=when(f.getString("kind")){"main"->"主线";"side"->"支线";else->"无分类"};val rep=f.optJSONObject("recurrence")?.getString("frequency");val freq=when(rep){"daily"->"每天";"weekdays"->"工作日";"weekly"->"每周";else->"不重复"}
            body.addView(label("来源项 "+c.oldId+" · "+kind+" · "+due+" · "+freq+" · "+if(f.getBoolean("done"))"已完成" else "待办",13))}
        button("将选中项导入本机"){val chosen=items.filter{it.key in selected};if(chosen.isEmpty()){info="请先勾选要导入的项目。";draw()}else AlertDialog.Builder(this).setTitle("导入 "+chosen.size+" 条到本机？").setMessage("不会修改旧伴侣，不上云，不自动投卡。重复导入不会复活已删除的项目。").setNegativeButton("取消",null).setPositiveButton("导入"){_,_->try{val n=book.importSelected(chosen);selected.clear();info="本机新增 "+n+" 条；已导入过的项已跳过。"}catch(e:Exception){info="本机存储未确认，不能报告导入。"};draw()}.show()}
    }
}