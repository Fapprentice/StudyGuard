package com.lianyue.studyguard.mobile

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

/** One private atomic document: draft, consent, frozen operation and inbox are never separate commits. */
class SharedTaskBook(private val readRaw:()->String?,private val writeRaw:(String)->Unit) {
    companion object {
        private val lock=Any()
        private val keys=listOf("title","kind","due","done","recurrence")
        private fun clone(o:JSONObject)=JSONObject(o.toString())
        private fun copy(o:JSONObject,k:String)=o.opt(k)?:JSONObject.NULL
        private fun same(a:JSONObject,b:JSONObject,k:String):Boolean {
            val x=copy(a,k); val y=copy(b,k)
            if(x is JSONObject && y is JSONObject) return x.optString("frequency")==y.optString("frequency") && x.optString("timeZone")==y.optString("timeZone")
            return x==y
        }
        fun equalFields(a:JSONObject,b:JSONObject)=keys.all{same(a,b,it)}
        fun validBadgeTitle(t:String)=t.length in 1..16 && t.all{it in ' '..'~'||it in '\u4e00'..'\u9fff'}
        fun badgeDue(f:JSONObject):Long {if(f.isNull("due"))return 0;val d=f.getLong("due")/1000L;require(d in 1577836800L..4102444799L){"bad_badge_due"};return d}
        private fun integer(o:JSONObject,k:String,min:Int=0):Int { val n=o.get(k);require(n is Int || n is Long){"bad_badge_snapshot"}; val l=(n as Number).toLong();require(l in min.toLong()..Int.MAX_VALUE.toLong()){"bad_badge_snapshot"};return l.toInt() }
        private fun bumpDone(r:JSONObject) {r.put("doneVersion",Math.addExact(r.optLong("doneVersion"),1))}
        fun fields(title:String,kind:String,due:Long?,done:Boolean,frequency:String="none",zone:String=ZoneId.systemDefault().id):JSONObject {
            val clean=title.trim()
            require(clean.isNotEmpty() && clean.codePointCount(0,clean.length)<=160 && clean.none { it.code<32 || it.code==127 }){"invalid_title"}
            require(kind in listOf("none","main","side") && frequency in listOf("none","daily","weekdays","weekly")){"invalid_fields"}
            require(due==null||due in 0..4102444799999L){"invalid_due"}
            require(frequency=="none"||due!=null){"repeat_needs_due"}
            val p=JSONObject().put("title",clean).put("kind",kind).put("due",due?:JSONObject.NULL).put("done",done)
            if(frequency!="none")p.put("recurrence",JSONObject().put("frequency",frequency).put("timeZone",ZoneId.of(zone).id))
            return p
        }
        internal fun checked(o:JSONObject):JSONObject {
            val rr=o.optJSONObject("recurrence");return fields(o.getString("title"),o.getString("kind"),if(o.isNull("due"))null else o.getLong("due"),o.getBoolean("done"),rr?.getString("frequency")?:"none",rr?.getString("timeZone")?:"UTC")
        }
        fun localNext(due:Long,frequency:String,zone:String,now:Long):Long {
            val z=ZoneId.of(zone);val first=Instant.ofEpochMilli(due).atZone(z); val t=Instant.ofEpochMilli(now).atZone(z)
            var day=first.toLocalDate()
            val gap=java.time.temporal.ChronoUnit.DAYS.between(day,t.toLocalDate()).coerceAtLeast(0)
            val step=if(frequency=="weekly")7L else 1L
            day=day.plusDays((gap/step)*step)
            var next=day.atTime(first.toLocalTime()).atZone(z)
            while(!next.isAfter(first)||next.toInstant().toEpochMilli()<=now||(frequency=="weekdays"&&next.dayOfWeek.value>5)) next=next.toLocalDate().plusDays(step).atTime(first.toLocalTime()).atZone(z)
            return next.toInstant().toEpochMilli()
        }
        fun open(c:Context):SharedTaskBook{
            val f=AtomicFile(File(c.noBackupFilesDir,"sg_shared_tasks_v1.json"))
            return SharedTaskBook({try{String(f.readFully(),Charsets.UTF_8)}catch(e:FileNotFoundException){if(f.baseFile.exists())throw e;null}},
                {value-> val out=f.startWrite();try{val bytes=value.toByteArray(Charsets.UTF_8);out.write(bytes);out.fd.sync();f.finishWrite(out);check(f.readFully().contentEquals(bytes)){"store_verify_failed"}}catch(e:Exception){f.failWrite(out);throw e}})
        }
        fun uid()=UUID.randomUUID().toString()
        private fun initial()=JSONObject().put("v",1).put("rows",JSONObject()).put("cursor",0).put("mode","off")
        private fun newRow(id:String,f:JSONObject)=JSONObject().put("id",id).put("local",checked(f)).put("base",JSONObject()).put("rev",0).put("grant",0).put("scope",0).put("mode","local")
    }
    private fun read():JSONObject=(readRaw()?.let{JSONObject(it)}?:initial()).also{require(it.getInt("v")==1);it.getJSONObject("rows")}
    private fun <T> tx(fn:(JSONObject)->T):T=synchronized(lock){val book=read();val result=fn(book);writeRaw(book.toString());result}
    fun snapshot():JSONObject=synchronized(lock){read()}
    internal fun exportSelected(shown:Map<String,JSONObject>):ByteArray=tx{b->
        require(shown.size in 1..TaskTransfer.maxItems);val rows=b.getJSONObject("rows")
        val sid=b.optString("transferSource").ifEmpty{uid().also{b.put("transferSource",it)}};val items=JSONArray()
        val aliases=b.optJSONObject("exportIds")?:JSONObject().also{b.put("exportIds",it)}
        val seen=b.optJSONObject("imported")?:JSONObject().also{b.put("imported",it)}
        for((id,old) in shown){val r=rows.getJSONObject(id);require(r.getString("mode") in listOf("local","share"));val f=checked(r.getJSONObject("local"));require(equalFields(f,old)){"row_changed"}
            val alias=aliases.optString(id).ifEmpty{uid().also{aliases.put(id,it)}};seen.put(sid+":"+alias,id);items.put(JSONObject().put("id",alias).put("fields",f))}
        JSONObject().put("format",TaskTransfer.format).put("sourceId",sid).put("items",items).toString().toByteArray().also{require(it.size<=TaskTransfer.maxBytes)}
    }
    internal fun importSelected(items:List<TaskTransfer.Candidate>):Int=tx{b->
        require(items.size in 1..TaskTransfer.maxItems);val rows=b.getJSONObject("rows");val seen=b.optJSONObject("imported")?:JSONObject().also{b.put("imported",it)}
        var n=0;for(c in items){TaskTransfer.source(c.source);HandoffCodec.id(c.oldId);if(seen.has(c.key))continue;val id=uid();rows.put(id,newRow(id,c.fields));seen.put(c.key,id);n++};n}
    fun add(f:JSONObject):String=tx{b->val id=uid();b.getJSONObject("rows").put(id,newRow(id,f));id}
    @JvmOverloads fun edit(id:String,f:JSONObject,shown:JSONObject?=null) = tx{b->val row=b.getJSONObject("rows").getJSONObject(id)
        require(row.getString("mode") !in listOf("deleting","revoking","tombstone","conflict")){"row_blocked"}
        val old=row.getJSONObject("local");require(shown==null||equalFields(old,shown)){"row_changed"};val new=checked(f);if(row.has("badgeTitle"))badgeDue(new);if(old.getBoolean("done")!=new.getBoolean("done"))bumpDone(row);row.put("local",new)
        if(!old.getBoolean("done") && new.getBoolean("done") && row.getString("mode")=="local" && !new.isNull("recurrence") && !row.has("nextId")){
            val rule=new.getJSONObject("recurrence");val next=clone(new).put("done",false).put("due",localNext(new.getLong("due"),rule.getString("frequency"),rule.getString("timeZone"),System.currentTimeMillis()))
            val key=uid();b.getJSONObject("rows").put(key,newRow(key,next));row.put("nextId",key)
        }
        Unit
    }
    private fun forgetBadgePayload(b:JSONObject,id:String){
        // Keep opaque rev/seq/slot for ACK reconciliation, never the withdrawn title in an in-flight copy.
        val st=b.optJSONObject("badge")?:return;val map=st.optJSONObject("flightMap")?:return
        if(map.keys().asSequence().any{map.optString(it)==id})st.optJSONObject("flight")?.remove("items")
    }
    fun erase(id:String)=tx{b->forgetBadgePayload(b,id);val rows=b.getJSONObject("rows");val r=rows.getJSONObject(id);if(r.getString("mode")=="local")rows.remove(id) else {
        require(b.getString("mode")=="on" && r.getString("mode") !in listOf("tombstone","revoking","conflict")){"resolve_first"}
        // A grant/create whose ACK is uncertain must be scrubbed by scope revocation, not an invented DELETE base.
        if(r.getLong("rev")==0L){ r.put("mode","revoking").put("drop",true);r.remove("op") } else { r.put("mode","deleting");r.remove("op") }
    }; Unit}
    fun activate(endpoint:String,a:String,d:String,e:Long)=tx{b->
        require(e>0 && d.isNotBlank()&&a.isNotBlank());val pin=b.optString("pin")
        require(pin.isEmpty()||pin=="$endpoint|$a|$d"){"identity_changed"}
        require(b.getString("mode")!="stopping"){"withdraw_pending"}
        require(b.getString("mode")!="on" || b.getLong("epoch")==e){"epoch_changed"}
        if(b.getString("mode")!="on")b.remove("peerCursor");b.put("pin","$endpoint|$a|$d").put("account",a).put("device",d).put("epoch",e).put("mode","on");Unit
    }
    fun share(id:String)=tx{b->require(b.getString("mode")=="on"){"scope_off"};val r=b.getJSONObject("rows").getJSONObject(id)
        require(r.getString("mode")=="local"&&!r.has("retired")){"not_local"};require(!r.getJSONObject("local").getBoolean("done")){"share_open_only"}
        r.put("scope",b.getLong("epoch")).put("ownAuthor",true).put("mode","share");Unit}
    fun withdraw(id:String)=tx{b->val rows=b.getJSONObject("rows");val r=rows.getJSONObject(id);require(r.getString("mode") in listOf("share","conflict"))
        // Per-task cloud withdrawal is independent of an author's explicit local badge selection.
        // Move the private original now; the old cloud id retains only a bodyless withdrawal job.
        if(r.optBoolean("ownAuthor")){val key=uid();val local=newRow(key,r.getJSONObject("local"));for(k in listOf("badgeTitle","slot","doneVersion","nextId"))if(r.has(k))local.put(k,r.get(k));rows.put(key,local)
            val st=b.optJSONObject("badge");for(name in listOf("mapping","flightMap")){val map=st?.optJSONObject(name)?:continue;for(slot in map.keys().asSequence().toList())if(map.optString(slot)==id)map.put(slot,key)}
        }else forgetBadgePayload(b,id)
        val cancel=newRow(id,fields("撤回处理中","none",null,false)).put("scope",r.getLong("scope")).put("grant",r.getLong("grant")).put("rev",r.getLong("rev")).put("mode","revoking").put("drop",true);rows.put(id,cancel);Unit}
    fun stop()=tx{b->require(b.getString("mode")=="on");b.put("mode","stopping")
        val rows=b.getJSONObject("rows");for(id in rows.keys()){val r=rows.getJSONObject(id);r.remove("op");if(r.getString("mode")!="local")r.put("mode","old-scope")};releaseScope(b);Unit}
    fun stopped()=tx{b->require(b.getString("mode")=="stopping");b.put("mode","off").put("cursor",0);releaseScope(b);Unit}
    private fun releaseScope(b:JSONObject){val rows=b.getJSONObject("rows")
        for(id in rows.keys().asSequence().toList()){val r=rows.getJSONObject(id);if(r.optString("mode")!="old-scope")continue
            // Never shadow a newly authorized live row with its previous cloud ID. Retain independent local work only.
            if(!r.optBoolean("ownAuthor")){forgetBadgePayload(b,id);rows.remove(id);continue}
            val key=uid();val archived=newRow(key,r.getJSONObject("local")).put("retired",true)
            for(k in listOf("badgeTitle","slot","doneVersion","nextId"))if(r.has(k))archived.put(k,r.get(k))
            rows.remove(id);rows.put(key,archived)
            val badge=b.optJSONObject("badge");for(name in listOf("mapping","flightMap")){
                val map=badge?.optJSONObject(name)?:continue
                for(k in map.keys().asSequence().toList())if(map.optString(k)==id)map.put(k,key)
            }
        };b.remove("peerCursor");Unit}
    fun forgetIdentity()=tx{b->require(b.getString("mode")=="off"){"withdraw_pending"}
        listOf("pin","account","device","epoch","peerCursor").forEach{b.remove(it)};b.put("cursor",0);Unit}
    fun grantAck(id:String,e:Long,expected:Long)=tx{b->val r=b.getJSONObject("rows").getJSONObject(id)
        require(r.getLong("scope")==expected && b.getString("mode")=="on");r.put("grant",e);Unit}
    fun withdrawn(id:String)=tx{b->val rows=b.getJSONObject("rows");val r=rows.getJSONObject(id)
        require(r.getString("mode")=="revoking");rows.remove(id)
        if(!r.optBoolean("drop")&&r.optBoolean("ownAuthor")){val key=uid();rows.put(key,newRow(key,r.getJSONObject("local")))}
        Unit}
    fun nextOp(id:String):JSONObject?=tx{b->
        val r=b.getJSONObject("rows").optJSONObject(id)?:return@tx null;val m=r.getString("mode")
        if(b.getString("mode")!="on"||m !in listOf("share","deleting")||r.getLong("scope")!=b.getLong("epoch")||r.getLong("grant")<1)return@tx null
        r.optJSONObject("op")?.let{return@tx clone(it)}
        val local=r.getJSONObject("local");val base=r.getJSONObject("base");val rev=r.getLong("rev")
        val action=if(m=="deleting")"delete" else if(rev==0L)"create" else "edit"
        val patch=JSONObject();if(action!="delete")for(k in keys){if(action=="create"&&k=="recurrence"&&local.isNull(k))continue
            if(action=="create"||!same(base,local,k))patch.put(k,copy(local,k))}
        if(r.optBoolean("needsRefresh")||action=="edit"&&patch.length()==0)return@tx null
        val op=JSONObject().put("opId",uid()).put("taskId",id).put("taskEpoch",r.getLong("grant")).put("scopeEpoch",r.getLong("scope")).put("originDeviceId",b.getString("device")).put("baseRev",rev).put("action",action)
        if(action!="delete")op.put("patch",patch);r.put("op",op);clone(op)
    }
    fun allowed(op:JSONObject):Boolean=synchronized(lock){val b=read();val r=b.getJSONObject("rows").optJSONObject(op.getString("taskId"));b.getString("mode")=="on"&&r!=null&&r.optJSONObject("op")?.optString("opId")==op.getString("opId")&&op.getLong("scopeEpoch")==b.getLong("epoch")}
    fun ack(op:JSONObject,rev:Long)=tx{b->val r=b.getJSONObject("rows").optJSONObject(op.getString("taskId"))?:return@tx
        if(r.optJSONObject("op")?.optString("opId")!=op.getString("opId"))return@tx
        require(rev>0);val oldBase=r.getJSONObject("base");val patch=op.optJSONObject("patch")
        if(patch!=null)for(k in patch.keys())oldBase.put(k,copy(patch,k))
        r.put("rev",rev).put("needsRefresh",true).remove("op");if(op.getString("action")=="delete")b.getJSONObject("rows").remove(op.getString("taskId"))
    }
    fun page(items:JSONArray,cursor:Long,expectedCursor:Long,expectedScope:Long)=tx{b->
        require(b.getString("mode")=="on"&&b.getLong("epoch")==expectedScope && b.getLong("cursor")==expectedCursor && cursor>=expectedCursor){"stale_page"}
        val rows=b.getJSONObject("rows")
        for(i in 0 until items.length()){val v=items.getJSONObject(i);val id=v.getString("taskId");val r=rows.optJSONObject(id);val state=v.getString("state")
            if(r!=null && r.optString("mode") in listOf("local","revoking","old-scope"))continue
            if(state=="deleted"||state=="revoked"){ if(r!=null){forgetBadgePayload(b,id);rows.remove(id)};continue }
            require(state=="live");val remote=checked(v.getJSONObject("fields"));val rv=v.getLong("rev")
            if(r==null){rows.put(id,newRow(id,remote).put("base",remote).put("mode","share").put("rev",rv).put("grant",v.getLong("taskEpoch")).put("scope",expectedScope));continue}
            if(r.optLong("rev")>rv)continue
            val base=r.getJSONObject("base");val local=r.getJSONObject("local");val conflicts=mutableListOf<String>();val beforeDone=local.getBoolean("done")
            // A page must not supersede an in-flight operation when its outcome is unknown.
            require(!r.has("op") || r.optBoolean("needsPull")){"outbox_pending"}
            r.remove("needsRefresh");if(r.optString("mode")=="deleting"){r.put("rev",rv);if(r.optBoolean("needsPull")){r.remove("op");r.remove("needsPull")};continue}
            if(r.optString("mode")=="conflict"){val previous=r.getJSONObject("base");for(k in keys)if(same(previous,local,k))local.put(k,copy(remote,k));if(local.getBoolean("done")!=beforeDone)bumpDone(r);r.put("base",clone(remote)).put("conflict",clone(remote)).put("rev",rv);continue}
            for(k in keys){if(!same(base,local,k)&&!same(base,remote,k)&&!same(local,remote,k))conflicts+=k
                else if(same(base,local,k))local.put(k,copy(remote,k))}
            if(local.getBoolean("done")!=beforeDone)bumpDone(r);if(conflicts.isNotEmpty())r.put("mode","conflict").put("conflict",remote)
            r.put("base",clone(remote)).put("rev",rv).remove("needsPull");r.remove("op")
        };b.put("cursor",cursor);Unit
    }
    fun finishPage(scope:Long,after:Long)=tx{b->
        require(b.getString("mode")=="on"&&b.getLong("epoch")==scope&&b.getLong("cursor")==after){"stale_page"}
        val rows=b.getJSONObject("rows");for(id in rows.keys()){val r=rows.getJSONObject(id);if(r.optBoolean("needsRefresh")&&r.getLong("rev")<=after)r.remove("needsRefresh")};Unit}
    fun receivedByPeer(scope:Long,peers:org.json.JSONArray)=tx{b->
        require(b.getString("mode")=="on"&&b.getLong("epoch")==scope){"stale_page"};var peer=0L
        for(i in 0 until peers.length()){val p=peers.getJSONObject(i);if(p.getString("deviceId")!=b.getString("device"))peer=maxOf(peer,p.getLong("cursor"))}
        b.put("peerCursor",peer);Unit}
    fun conflicted(op:JSONObject)=tx{b->val r=b.getJSONObject("rows").getJSONObject(op.getString("taskId"));if(r.optJSONObject("op")?.optString("opId")==op.optString("opId"))r.put("needsPull",true);Unit}
    fun project(id:String,title:String?){
        tx{b->val rows=b.getJSONObject("rows");val r=rows.getJSONObject(id)
            if(title==null){forgetBadgePayload(b,id);r.remove("badgeTitle");return@tx}
            val t=title.trim();require(validBadgeTitle(t)){"bad_short_title"};badgeDue(r.getJSONObject("local"))
            require(r.has("badgeTitle") || rows.keys().asSequence().count{rows.getJSONObject(it).has("badgeTitle")}<6){"badge_full"}
            if(!r.has("slot")){val n=Math.addExact(b.optInt("slotSeq",0),1);require(n>0);r.put("slot",n);b.put("slotSeq",n)}
            r.put("badgeTitle",t)
        }
    }
    /** Durable-before-ACK: ledger + events + payload are committed together. No network from here. */
    fun stageBadge(binding:String,s:JSONObject):JSONObject=tx{b->
        require(s.optBoolean("reply_verified")&&s.getBoolean("enrolled")&&s.getInt("v")==3&&s.optString("binding")==binding){"not_owner"}
        val epoch=integer(s,"epoch",1);val seq=integer(s,"seq");val rev=integer(s,"rev")
        val previous=b.optJSONObject("badge")
        if(previous!=null&&previous.getString("binding")!=binding)throw IllegalStateException("different_binding")
        if(previous!=null&&previous.getInt("epoch")!=epoch)throw IllegalStateException("different_epoch")
        val st=previous?:JSONObject().put("binding",binding).put("epoch",epoch).put("rev",0).put("lastOp",0).put("mapping",JSONObject()).also{b.put("badge",it)}
        val flight=st.optJSONObject("flight")
        if(flight!=null && flight.getInt("rev")==rev){st.put("mapping",st.getJSONObject("flightMap")).put("sourceVer",st.optJSONObject("flightVer")?:JSONObject()).put("rev",rev);st.remove("flightVer");st.remove("flight");st.remove("flightMap")}
        require(st.getInt("rev")==rev){"unknown_badge_revision"}
        val rows=b.getJSONObject("rows");val mapping=st.getJSONObject("mapping");val events=s.getJSONArray("changes");val high=st.getInt("lastOp")
        val ver=st.optJSONObject("sourceVer")?:JSONObject()
        require(events.length()<=6 && seq>=high && events.length()<=seq && seq.toLong()-events.length()<=high){"bad_badge_snapshot"}
        val feedback=st.optJSONArray("feedback")?:JSONArray().also{st.put("feedback",it)}
        val replay=st.optJSONObject("recent")?:JSONObject().also{st.put("recent",it)}
        var last=0
        for(i in 0 until events.length()){
            val event=events.getJSONObject(i);val ix=integer(event,"op",1);val slot=integer(event,"id",1).toString()
            require(ix==seq-events.length()+i+1 && event.get("done") is Boolean && event.length()==3){"bad_badge_snapshot"};last=ix
            val signature=slot+":"+event.getBoolean("done");if(ix<=high){require(replay.optString(ix.toString())==signature){"bad_badge_replay"};continue}
            replay.put(ix.toString(),signature)
            val key=mapping.optString(slot);require(key.isNotBlank()){"unknown_projection"}
            val r=rows.optJSONObject(key)
            val reason=when {
                r==null->"任务已删除"
                !r.has("badgeTitle")->"投卡已撤回"
                r.getString("mode") !in listOf("local","share")->"任务已冻结或有冲突"
                r.optLong("doneVersion")!=ver.optLong(slot)->"手机或云端已改状态"
                else->""
            }
            if(reason.isNotEmpty()){feedback.put(JSONObject().put("op",ix).put("reason",reason));while(feedback.length()>24)feedback.remove(0);continue}
            requireNotNull(r)
            val local=r.getJSONObject("local");val old=local.getBoolean("done");local.put("done",event.getBoolean("done"))
            if(!old && local.getBoolean("done") && r.getString("mode")=="local" && !local.isNull("recurrence")&&!r.has("nextId")){
                val rule=local.getJSONObject("recurrence");val nid=uid()
                val next=clone(local).put("done",false).put("due",localNext(local.getLong("due"),rule.getString("frequency"),rule.getString("timeZone"),System.currentTimeMillis()))
                rows.put(nid,newRow(nid,next));r.put("nextId",nid)
            }
        }
        st.put("lastOp",maxOf(high,last));for(k in replay.keys().asSequence().toList())if(k.toLong()<=seq.toLong()-6)replay.remove(k)
        val data=JSONArray();val map=JSONObject();val newVer=JSONObject()
        for(key in rows.keys()){val r=rows.getJSONObject(key);if(!r.has("badgeTitle")||r.getString("mode") in listOf("deleting","revoking","old-scope"))continue
            val local=r.getJSONObject("local");require(validBadgeTitle(r.getString("badgeTitle"))){"bad_short_title"};val slot=r.getInt("slot");map.put(slot.toString(),key);newVer.put(slot.toString(),r.optLong("doneVersion"))
            data.put(JSONObject().put("id",slot).put("text",r.getString("badgeTitle")).put("kind",local.getString("kind").takeUnless{it=="none"}?:"").put("due",badgeDue(local)).put("done",local.getBoolean("done")))
        };require(data.length()<=6){"badge_full"}
        val q=JSONObject().put("rev",Math.addExact(rev,1)).put("base",rev).put("epoch",epoch).put("seq",seq).put("durable",true).put("expect",events).put("items",data)
        st.put("flight",q).put("flightMap",map).put("flightVer",newVer);clone(q)
    }
    fun confirmedNewOwner(binding:String,reply:JSONObject){tx{b->
        require(reply.getString("binding")==binding && reply.optBoolean("reply_verified") && reply.getBoolean("enrolled") && reply.getInt("v")==3){"unverified"}
        val old=b.optJSONObject("badge");if(old!=null&&old.getString("binding")==binding&&old.getInt("epoch")==reply.getInt("epoch"))return@tx
        require(reply.getInt("rev")==0&&reply.getInt("seq")==0&&reply.getJSONArray("changes").length()==0){"handoff_not_drained"}
        if(old!=null){val receipt=JSONObject().put("epoch",old.getInt("epoch")).put("rev",old.getInt("rev")).put("lastOp",old.getInt("lastOp"));b.put("previousOwnerReceipt",receipt)}
        b.put("badge",JSONObject().put("binding",binding).put("epoch",reply.getInt("epoch")).put("rev",0).put("lastOp",0).put("mapping",JSONObject()));Unit}}
    fun ackBadge(binding:String,reply:JSONObject){tx{b->
        val st=b.getJSONObject("badge");val f=st.getJSONObject("flight");require(reply.getInt("v")==3 && reply.optBoolean("reply_verified") && reply.getString("binding")==binding && st.getString("binding")==binding && reply.getInt("epoch")==st.getInt("epoch") && reply.getInt("rev")==f.getInt("rev") && reply.getInt("seq")==f.getInt("seq") && reply.getBoolean("enrolled")&&reply.getJSONArray("changes").length()==0){"unverified"}
        st.put("mapping",st.getJSONObject("flightMap")).put("sourceVer",st.optJSONObject("flightVer")?:JSONObject()).put("rev",f.getInt("rev"));st.remove("flightVer");st.remove("flight");st.remove("flightMap");Unit}}
    fun resolve(id:String,useRemote:Boolean)=tx{b->val r=b.getJSONObject("rows").getJSONObject(id);require(r.getString("mode")=="conflict")
        val remote=r.getJSONObject("conflict");if(useRemote){if(r.getJSONObject("local").getBoolean("done")!=remote.getBoolean("done"))bumpDone(r);r.put("local",clone(remote))};r.put("mode","share").put("base",clone(remote));r.remove("conflict");Unit}
}
