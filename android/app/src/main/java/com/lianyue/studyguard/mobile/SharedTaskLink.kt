package com.lianyue.studyguard.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class TaskHost(val url:String,val device:String,val token:String) {
    init{
        val u=URI(url);require(u.scheme=="https" && !u.host.isNullOrBlank() && u.userInfo==null && u.rawQuery==null && u.fragment==null && (u.path.isNullOrEmpty()||u.path=="/")){"need_https_origin"}
        require(device.matches(Regex("[A-Za-z0-9_-]{1,80}")) && token.matches(Regex("[A-Za-z0-9_-]{32,256}"))){"need_task_token"}
    }
    override fun toString()="TaskHost(redacted)"
}

internal class SharedTaskKey(ctx:Context){
    private val p=ctx.getSharedPreferences("private_shared_task_key_v1",Context.MODE_PRIVATE)
    private val alias="StudyGuard.Explicit.TaskScope.v1"
    private fun secret(create:Boolean):SecretKey{
        val ks=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
        if(ks.containsAlias(alias))return ks.getKey(alias,null) as SecretKey
        check(create){"key_missing"}
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply{
            init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    fun write(h:TaskHost){
        val c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,secret(true))
        val clear=JSONObject().put("url",h.url).put("device",h.device).put("token",h.token).toString().toByteArray()
        val box=try{c.doFinal(clear)}finally{clear.fill(0)}
        check(p.edit().putString("iv",Base64.encodeToString(c.iv,Base64.NO_WRAP)).putString("box",Base64.encodeToString(box,Base64.NO_WRAP)).commit()){"store_failed"}
    }
    fun read():TaskHost{
        val box=p.getString("box",null)?:throw IllegalStateException("no_credential")
        val c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.DECRYPT_MODE,secret(false),GCMParameterSpec(128,Base64.decode(p.getString("iv",""),Base64.NO_WRAP)))
        val clear=c.doFinal(Base64.decode(box,Base64.NO_WRAP));try{val j=JSONObject(String(clear,Charsets.UTF_8));return TaskHost(j.getString("url"),j.getString("device"),j.getString("token"))}finally{clear.fill(0)}
    }
    fun clear(){check(p.edit().clear().commit()){"store_failed"}}
}
internal class TaskReply(val status:Int,val code:String):Exception(code)
internal interface TaskWire {fun send(cmd:JSONObject):JSONObject}
internal class SharedTaskHttps(private val host:TaskHost,private val resource:String="/v1/shared-tasks"):TaskWire {
    init{require(resource in setOf("/v1/shared-tasks","/v1/continuations"))}
    private fun bounded(input:InputStream):ByteArray=input.use{val out=ByteArrayOutputStream();val buf=ByteArray(8192)
        while(true){val n=it.read(buf);if(n<0)break;require(out.size()+n<=524288){"response_too_large"};out.write(buf,0,n)};out.toByteArray()}
    private fun hex(b:ByteArray)=b.joinToString(""){"%02x".format(it.toInt() and 255)}
    override fun send(cmd:JSONObject):JSONObject{
        val b=cmd.toString().toByteArray(Charsets.UTF_8);val ts=(System.currentTimeMillis()/1000).toString();val nonce=SharedTaskBook.uid()
        val digest=hex(MessageDigest.getInstance("SHA-256").digest(b));val mac=Mac.getInstance("HmacSHA256").apply{init(SecretKeySpec(host.token.toByteArray(),"HmacSHA256"))}
        val sig=hex(mac.doFinal(listOf(ts,nonce,host.device,digest).joinToString("\n").toByteArray()))
        val conn=(URI(host.url.trimEnd('/')+resource).toURL().openConnection() as HttpURLConnection)
        try{conn.instanceFollowRedirects=false;conn.useCaches=false;conn.requestMethod="POST";conn.connectTimeout=6000;conn.readTimeout=7000;conn.doOutput=true
            conn.setRequestProperty("Content-Type","application/json; charset=utf-8"); conn.setRequestProperty("Authorization","Bearer "+host.token)
            conn.setRequestProperty("X-Device-Id",host.device);conn.setRequestProperty("X-Timestamp",ts);conn.setRequestProperty("X-Nonce",nonce);conn.setRequestProperty("X-Signature",sig)
            conn.setFixedLengthStreamingMode(b.size);conn.outputStream.use{it.write(b)};val status=conn.responseCode
            if(status in 300..399)throw TaskReply(status,"redirect_blocked")
            val stream=(if(status in 200..299)conn.inputStream else conn.errorStream)?:throw TaskReply(status,"unavailable")
            val j=try{JSONObject(String(bounded(stream),Charsets.UTF_8))}catch(e:org.json.JSONException){throw TaskReply(status,"unsupported_reply")}
            if(status !in 200..299||!j.optBoolean("ok"))throw TaskReply(status,j.optString("error","rejected").takeIf{it.matches(Regex("[A-Za-z0-9_]{1,60}"))}?:"rejected")
            return j
        }finally{conn.disconnect()}
    }
}
/** No background worker. Every network path starts with an explicit UI action. */
internal class SharedTaskSync(val store:SharedTaskBook,private val wire:TaskWire) {
    companion object {private val networkLock=Any()}
    private fun q(action:String)=JSONObject().put("action",action)
    fun identity():JSONObject=wire.send(q("status")).also{require(it.getInt("protocol")==1){"old_relay"}}
    fun sync():Int=synchronized(networkLock){
        val first=store.snapshot();val mode=first.getString("mode");require(mode in listOf("on","stopping")){"scope_off"}
        val scope=first.getLong("epoch")
        // Idempotent retry of disconnect must not need a successful status after server-side revocation.
        if(mode=="stopping"){wire.send(q("disconnect").put("scopeEpoch",scope));store.stopped();return@synchronized 0}
        val auth=identity();require(auth.getString("accountId")==first.getString("account")&&auth.getString("deviceId")==first.getString("device")&&auth.getLong("scopeEpoch")==scope){"scope_identity_changed"}
        val ids=first.getJSONObject("rows").keys().asSequence().toList()
        for(id in ids){
            val s=store.snapshot();if(s.getString("mode")!="on")break
            val r=s.getJSONObject("rows").optJSONObject(id)?:continue
            if(r.getLong("scope")!=scope||r.getString("mode") !in listOf("share","revoking","deleting"))continue
            if(r.getLong("grant")==0L && r.getString("mode")!="revoking"){
                val g=wire.send(q("grant").put("taskId",id).put("scopeEpoch",scope));store.grantAck(id,g.getLong("taskEpoch"),scope)
            }
            val cur=store.snapshot();val row=cur.getJSONObject("rows").optJSONObject(id)?:continue
            if(cur.getString("mode")!="on")break
            if(row.getString("mode")=="revoking"){wire.send(q("revoke").put("taskId",id).put("taskEpoch",row.getLong("grant").coerceAtLeast(1L)).put("scopeEpoch",scope));store.withdrawn(id);continue}
            val op=store.nextOp(id)?:continue
            if(!store.allowed(op))continue
            try{val a=wire.send(q("apply").put("op",op));store.ack(op,a.getLong("rev"))}
            catch(e:TaskReply){if(e.code in listOf("field_conflict","stale_revision","retired_id","scope_denied","invalid_base","conflict"))store.conflicted(op) else throw e}
        }
        var count=0
        for(page in 1..100){
            val s=store.snapshot();if(s.getString("mode")!="on")break
            val after=s.getLong("cursor");val r=wire.send(q("changes").put("after",after).put("limit",40));val rows=r.getJSONArray("items")
            store.page(rows,r.getLong("cursor"),after,scope);count+=rows.length()
            if(!r.getBoolean("more")){val cursor=r.getLong("cursor");store.finishPage(scope,cursor)
                val ack=wire.send(q("ack").put("scopeEpoch",scope).put("cursor",cursor));require(ack.getLong("cursor")>=cursor){"unverified_receipt"}
                store.receivedByPeer(scope,wire.send(q("peers")).getJSONArray("peers"));break}
            require(r.getLong("cursor")>after){"cursor_stalled"}
        }
        count
    }
}
