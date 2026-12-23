package com.lianyue.studyguard.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.KeyAgreement

internal object HandoffPair {
    private val spki=byteArrayOf(0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x6e,0x03,0x21,0)
    private fun <T> alg(f:(String)->T):T=try{f("X25519")}catch(e:java.security.NoSuchAlgorithmException){f("XDH")}
    fun generate():JSONObject{val kp=alg{KeyPairGenerator.getInstance(it)}.generateKeyPair();val pub=kp.public.encoded
        require(pub.size==spki.size+32&&pub.copyOfRange(0,spki.size).contentEquals(spki)){"no_x25519"};return JSONObject().put("public",HandoffCodec.b64(pub.copyOfRange(spki.size,pub.size))).put("private",HandoffCodec.b64(kp.private.encoded))}
    fun derive(pair:JSONObject,peer:String):String{val pub=HandoffCodec.un64(peer,32);require(peer!=pair.getString("public"));val k=alg{KeyFactory.getInstance(it)}
        val raw=HandoffCodec.un64(pair.getString("private"));try{val priv=k.generatePrivate(PKCS8EncodedKeySpec(raw));val their=k.generatePublic(X509EncodedKeySpec(spki+pub))
            val dh=alg{KeyAgreement.getInstance(it)};dh.init(priv);dh.doPhase(their,true);val key=dh.generateSecret();try{require(key.size==32&&key.any{it.toInt()!=0});return HandoffCodec.b64(key)}finally{key.fill(0)}
        }finally{raw.fill(0)}}
    fun sas(account:String,a:String,ap:String,b:String,bp:String):String {listOf(account,a,b).forEach{HandoffCodec.id(it)};val s="SGH1PAIR1\n"+account+"\n"+listOf(a+"="+ap,b+"="+bp).sorted().joinToString("\n");return MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).take(8).joinToString(""){"%02x".format(it.toInt() and 255)}.chunked(4).joinToString("-")}
}
internal object HandoffPacks {
    const val version="h1-transfer-v1"
    val tasks=linkedMapOf("source-count" to "相同的两张活动海报来自同一投稿人，第三张由场馆独立发布。哪些能独立确认日期？",
        "route-plan" to "A需10分钟、B需20分钟且等A；C独立需15分钟。两人如何安排？",
        "compare-cost" to "两组价格分别是2件12元、3件15元；还需要什么信息才能判断适合谁？")
    fun desc(id:String,h:String="none")=JSONObject().put("packVersion",version).put("challengeId",id.also{require(it in tasks)}).put("help",h).put("stage","practice")
}
internal class HandoffFlow(private val state:()->JSONObject,private val save:((JSONObject)->Unit)->Unit,private val wire:TaskWire,private val now:()->Long=System::currentTimeMillis,private val readOrigin:((Int)->PocketTrial.S?)?=null){
    private fun q(a:String)=JSONObject().put("action",a)
    private fun rows(j:JSONObject)=j.getJSONObject("offers")
    private fun auth(j:JSONObject)=j.getJSONObject("config")
    private fun args(a:String,scope:Long,h:String?=null)=q(a).put("scopeEpoch",scope).apply{if(h!=null)put("handoffId",h)}
    private fun copy(o:JSONObject)=JSONObject(o.toString())
    private fun alive(r:JSONObject)=r.optString("state") !in setOf("expired","revoking","revoked")&&r.getLong("expiresAt")>now()
    fun offer(challenge:String,rubric:Boolean,help:String="none"):String {val h=SharedTaskBook.uid()
        save{j->val c=auth(j);require(c.getBoolean("confirmed")&&!c.optBoolean("stopping"));val r=JSONObject().put("handoffId",h).put("attemptId",SharedTaskBook.uid()).put("from",c.getString("device")).put("to",c.getString("peer")).put("allowRubric",rubric).put("expiresAt",now()+7*86400000L).put("state","pending").put("consent",true).put("descriptor",HandoffPacks.desc(challenge,help));rows(j).put(h,r)};return h
    }
    fun offerCurrent(source:HandoffOrdinary.Source,rubric:Boolean):String{val h=SharedTaskBook.uid();val d=source.descriptor
        require(HandoffOrdinary.supported(d)&&d.getString("packVersion")==PocketTrial.BANK){"stage_unavailable"};val attempt=HandoffCodec.id(source.id)
        save{j->val c=auth(j);require(c.getBoolean("confirmed")&&!c.optBoolean("stopping"));val orig=readOrigin?.invoke(source.slot);require(orig!=null&&orig.id==attempt&&orig.rev==source.revision){"origin_changed"}
            require(rows(j).keys().asSequence().none{val r=rows(j).getJSONObject(it);r.optString("attemptId")==attempt && r.optString("state") !in setOf("expired","revoked")}){"already_offered"}
            val r=JSONObject().put("handoffId",h).put("attemptId",attempt).put("originSlot",source.slot).put("from",c.getString("device")).put("to",c.getString("peer")).put("allowRubric",rubric).put("expiresAt",now()+7*86400000L).put("state","pending").put("consent",true).put("descriptor",copy(d))
            rows(j).put(h,r)};return h}
    private fun observeOriginal(h:String){
        val r=rows(state()).getJSONObject(h);if(!r.has("originSlot")||!alive(r)||!r.optBoolean("consent"))return
        val id=r.getString("attemptId");val orig=readOrigin?.invoke(r.getInt("originSlot"))
        if(orig==null || orig.id!=id){revoke(h);return}
        val stage=r.getJSONObject("descriptor").getString("stage")
        val sealed=if(stage=="practice") orig.phase!=PocketTrial.Phase.PRACTICE else orig.phase in setOf(PocketTrial.Phase.REFLECT,PocketTrial.Phase.CLOSED)
        if(!sealed||r.optJSONObject("out")?.has("first-sealed")==true)return
        save{j->val row=rows(j).getJSONObject(h);if(alive(row)&&row.optJSONObject("out")?.has("first-sealed")!=true){
            make(j,row,"first-sealed",JSONObject().put("submissionId",SharedTaskBook.uid()).put("help",if(stage=="practice")"unknown" else HandoffOrdinary.help(orig)));row.put("originFirst",true);if(row.optJSONObject("incoming")?.has("first-sealed")==true)row.put("firstConflict",true)
        }}
    }
    fun accept(h:String){save{j->val c=auth(j);val r=rows(j).getJSONObject(h);require(c.getBoolean("confirmed")&&!c.optBoolean("stopping")&&alive(r)&&r.getString("state")=="offered"&&r.getString("to")==c.getString("device"));r.put("consent",true)}}
    private fun wipe(r:JSONObject,state:String){listOf("incoming","out","descriptor","consent","firstConflict","originFirst","originSlot").forEach{r.remove(it)};r.put("state",state)}
    fun revoke(h:String){save{j->val r=rows(j).getJSONObject(h);if(r.getString("state")=="pending"&&!r.optBoolean("dispatched"))wipe(r,"revoked") else wipe(r,"revoking")}}
    fun stop(){save{j->auth(j).put("stopping",true);val rs=rows(j);for(i in rs.keys())wipe(rs.getJSONObject(i),"revoking")}}
    private fun make(j:JSONObject,r:JSONObject,kind:String,p:JSONObject){
        val c=auth(j);require(c.getBoolean("confirmed")&&!c.optBoolean("stopping")&&r.optBoolean("consent")&&alive(r)){"no_consent"}
        require(kind!="rubric" || r.getBoolean("allowRubric")&&c.getString("device")==r.getString("to"))
        val out=r.optJSONObject("out")?:JSONObject().also{r.put("out",it)};require(!out.has(kind)){"frozen"}
        val from=c.getString("device");val to=if(from==r.getString("from"))r.getString("to")else r.getString("from")
        val m=JSONObject().put("v",1).put("handoffId",r.getString("handoffId")).put("attemptId",r.getString("attemptId")).put("from",from).put("to",to).put("opId",SharedTaskBook.uid()).put("kind",kind)
        val e=HandoffCodec.seal(c.getString("key"),m,p);out.put(kind,JSONObject().put("meta",m).put("envelope",e))
    }
    fun first(h:String,raw:String,help:String){require(raw.isNotBlank()&&raw.length<=1200);save{j->
        val r=rows(j).getJSONObject(h);require(r.has("descriptor")&&r.optBoolean("consent")&&alive(r));val works=j.getJSONObject("works");val attempt=r.getString("attemptId")
        val desc=r.getJSONObject("descriptor");require(!r.has("originSlot")){"use_original"};require(HandoffOrdinary.supported(desc)){"unavailable_pack"}
        require(!works.has(attempt)){"frozen"};require(r.optJSONObject("incoming")?.has("first-sealed")!=true){"peer_already_first"};val p=JSONObject().put("submissionId",SharedTaskBook.uid()).put("help",help)
        make(j,r,"first-sealed",p);works.put(attempt,JSONObject().put("localText",raw).put("help",help).put("submissionId",p.getString("submissionId")));if(r.optJSONObject("incoming")?.has("first-sealed")==true)r.put("firstConflict",true)
    }}
    fun rubric(h:String,marks:JSONArray,conditions:String){save{j->val r=rows(j).getJSONObject(h);require(j.getJSONObject("works").optJSONObject(r.getString("attemptId"))?.has("localText")==true){"no_local_source"};make(j,r,"rubric",JSONObject().put("rubricVersion","h1-public-1").put("conditions",conditions).put("marks",marks))}}
    private fun public(r:JSONObject)=JSONObject().apply{for(k in listOf("handoffId","attemptId","to","allowRubric","expiresAt"))put(k,r.get(k))}
    private fun checkBinding(v:JSONObject,c:JSONObject,r:JSONObject?=null){val a=c.getString("device");val b=c.getString("peer");require(setOf(v.getString("from"),v.getString("to"))==setOf(a,b));HandoffCodec.id(v.getString("handoffId"));HandoffCodec.id(v.getString("attemptId"));require(v.get("allowRubric") is Boolean)
        if(r!=null)for(k in listOf("handoffId","attemptId","from","to","allowRubric","expiresAt"))require(v.get(k)==r.get(k)){"wrong_offer"}}
    private fun inbox(h:String,items:JSONArray){
        for(i in 0 until items.length()){val item=items.getJSONObject(i);val meta=item.getJSONObject("meta");val kind=meta.getString("kind")
            save{j->val c=auth(j);val r=rows(j).getJSONObject(h);require(!c.optBoolean("stopping")&&r.optBoolean("consent")&&alive(r)&&r.getString("state")=="accepted")
                require(meta.getString("handoffId")==h && meta.getString("attemptId")==r.getString("attemptId")&&meta.getString("from")==c.getString("peer")&&meta.getString("to")==c.getString("device"))
                require(kind!="rubric" || r.getBoolean("allowRubric")&&meta.getString("from")==r.getString("to"));require(kind!="continuation"||meta.getString("from")==r.getString("from"))
                val payload=HandoffCodec.open(c.getString("key"),meta,item.getJSONObject("envelope"));val incoming=r.optJSONObject("incoming")?:JSONObject().also{r.put("incoming",it)}
                val previous=incoming.optJSONObject(kind);if(previous!=null){require(previous.getString("op")==meta.getString("opId") && previous.getJSONObject("payload").toString()==payload.toString()){"replay_changed"}}else{
                    incoming.put(kind,JSONObject().put("op",meta.getString("opId")).put("payload",payload))
                    if(kind=="continuation")r.put("descriptor",payload)
                    if(kind=="first-sealed" && (r.optBoolean("originFirst")||j.getJSONObject("works").has(r.getString("attemptId"))))r.put("firstConflict",true)
                }}
            wire.send(args("ack",auth(state()).getLong("scope"),h).put("opId",meta.getString("opId")))
        }
    }
    companion object{private val syncLock=Any()}
    fun sync()=synchronized(syncLock){syncLocked()}
    private fun syncLocked(){val c=auth(state());val scope=c.getLong("scope");val me=c.getString("device")
        if(c.optBoolean("stopping")){val result=wire.send(args("disconnect",scope));require(result.getLong("scopeEpoch")==scope+1);save{j->val rs=rows(j);for(i in rs.keys())wipe(rs.getJSONObject(i),"revoked");j.remove("config")};return}
        require(c.getBoolean("confirmed"));val a=wire.send(q("status"));require(a.getInt("protocol")==1&&a.getLong("scopeEpoch")==scope&&a.getString("deviceId")==me&&a.getString("accountId")==c.getString("account")){"scope_changed"}
        val list=wire.send(args("list",scope)).getJSONArray("items")
        save{j->for(i in 0 until list.length()){val v=list.getJSONObject(i);if(v.getString("from")!=c.getString("peer")||v.getString("to")!=me)continue
            checkBinding(v,c);val rs=rows(j);if(!rs.has(v.getString("handoffId"))){val r=JSONObject();for(k in listOf("handoffId","attemptId","from","to","allowRubric","expiresAt","state"))r.put(k,v.get(k));rs.put(v.getString("handoffId"),r)}
        }}
        val keys=rows(state()).keys().asSequence().toList()
        var failed:Exception?=null
        for(h in keys){try{observeOriginal(h);var r=rows(state()).getJSONObject(h);var st=r.getString("state");if(st in setOf("expired","revoked"))continue
            if(auth(state()).optBoolean("stopping"))return
            if(st=="revoking"){if(r.optBoolean("neverOffered")){save{wipe(rows(it).getJSONObject(h),"revoked")};continue}
                val result=wire.send(args("revoke",scope,h));require(result.getString("state") in setOf("expired","revoked"));save{wipe(rows(it).getJSONObject(h),result.getString("state"))};continue}
            if(r.getLong("expiresAt")<=now()){save{wipe(rows(it).getJSONObject(h),"expired")};continue}
            if(st=="pending"){val p=public(r);save{rows(it).getJSONObject(h).put("dispatched",true)};wire.send(args("offer",scope).put("offer",p))}
            val v=wire.send(args("inspect",scope,h));val remote=v.getString("state");if(remote in setOf("expired","revoked")){save{wipe(rows(it).getJSONObject(h),remote)};continue}
            checkBinding(v,c,r);require(remote in setOf("offered","accepted"));save{val cur=rows(it).getJSONObject(h);if(alive(cur))cur.put("state",remote)}
            r=rows(state()).getJSONObject(h);if(!alive(r)||!r.optBoolean("consent"))continue
            if(remote=="offered"&&r.getString("to")==me){val accepted=wire.send(args("accept",scope,h).put("allowRubric",r.getBoolean("allowRubric")));checkBinding(accepted,c,r);require(accepted.getString("state")=="accepted");save{val cur=rows(it).getJSONObject(h);if(alive(cur))cur.put("state","accepted")}}
            r=rows(state()).getJSONObject(h);if(r.getString("state")!="accepted")continue
            if(r.getString("from")==me && r.optJSONObject("out")?.has("continuation")!=true)save{val row=rows(it).getJSONObject(h);make(it,row,"continuation",row.getJSONObject("descriptor"))}
            val out=rows(state()).getJSONObject(h).optJSONObject("out");if(out!=null)for(k in out.keys()){val d=out.getJSONObject(k);if(d.optBoolean("sent"))continue
                val live=rows(state()).getJSONObject(h);if(!alive(live)||!live.optBoolean("consent"))break
                wire.send(args("send",scope).put("meta",d.getJSONObject("meta")).put("envelope",d.getJSONObject("envelope")));save{j->rows(j).getJSONObject(h).optJSONObject("out")?.optJSONObject(k)?.put("sent",true)}
            }
            r=rows(state()).getJSONObject(h);if(!alive(r))continue
            inbox(h,wire.send(args("inbox",scope,h)).getJSONArray("items"));val proof=wire.send(args("receipts",scope,h))
            save{j->val row=rows(j).getJSONObject(h);if(!alive(row))return@save;if(proof.getBoolean("firstConflict"))row.put("firstConflict",true)
                val rec=proof.getJSONArray("receipts");val staged=row.optJSONObject("out");if(staged!=null)for(i in 0 until rec.length()){val msg=rec.getJSONObject(i);for(k in staged.keys())if(staged.getJSONObject(k).getJSONObject("meta").getString("opId")==msg.getString("opId"))staged.getJSONObject(k).put("received",msg.getBoolean("received"))}
            }
        }catch(e:Exception){if(failed==null)failed=e;save{j->rows(j).optJSONObject(h)?.put("pendingReason",if(e is TaskReply)e.code else "unconfirmed")}}}
        failed?.let{throw it}
    }
}