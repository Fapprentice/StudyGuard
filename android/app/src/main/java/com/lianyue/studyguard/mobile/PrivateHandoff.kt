package com.lianyue.studyguard.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import org.json.JSONArray
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** H1 wire schema. Nothing outside these typed fields can be encrypted for the Relay. */
internal object HandoffCodec {
    private val rng=SecureRandom()
    private val names=setOf("handoffId","attemptId","from","to","opId")
    private val helps=setOf("none","material","hint","example","external","unknown")
    fun exact(o:JSONObject,vararg k:String){require(o.keys().asSequence().toSet()==k.toSet()){"invalid_shape"}}
    fun id(s:String):String {require(s.matches(Regex("[A-Za-z0-9_-]{1,80}"))){"invalid_id"};return s}
    private fun str(o:JSONObject,k:String)= (o.get(k) as? String)?:throw IllegalArgumentException("invalid_shape")
    fun meta(o:JSONObject){exact(o,"v","handoffId","attemptId","from","to","opId","kind");require(o.get("v")==1 && str(o,"from")!=str(o,"to")&&str(o,"kind") in setOf("continuation","first-sealed","rubric"));names.forEach{id(str(o,it))}}
    fun valid(kind:String,p:JSONObject){when(kind){
        "continuation"->{exact(p,"challengeId","packVersion","help","stage");id(str(p,"challengeId"));id(str(p,"packVersion"));require(str(p,"help") in helps && str(p,"stage") in setOf("practice","waiting","followup","reflection"))}
        "first-sealed"->{exact(p,"submissionId","help");id(str(p,"submissionId"));require(str(p,"help") in helps)}
        "rubric"->{exact(p,"rubricVersion","conditions","marks");id(str(p,"rubricVersion"));require(str(p,"conditions") in helps);val a=p.getJSONArray("marks");require(a.length()==3 && (0..2).all{a.isNull(it)||(a.get(it) is Int && a.getInt(it) in 0..1)})}
        else->error("invalid_kind")
    }}
    fun b64(a:ByteArray)=Base64.getUrlEncoder().withoutPadding().encodeToString(a)
    fun un64(s:String,size:Int?=null):ByteArray {require(s.length in 1..2048&&s.matches(Regex("[A-Za-z0-9_-]+")));val a=Base64.getUrlDecoder().decode(s);require((size==null||a.size==size) && b64(a)==s);return a}
    fun pairKey()=b64(ByteArray(32).also{rng.nextBytes(it)})
    private fun mac(k:ByteArray,x:ByteArray)=Mac.getInstance("HmacSHA256").apply{init(SecretKeySpec(k,"HmacSHA256"))}.doFinal(x)
    private fun keyed(mode:Int,secret:String,m:JSONObject,iv:ByteArray):Cipher {meta(m);val raw=un64(secret,32)
        val prk=try{mac(("StudyGuard.H1."+m.getString("handoffId")).toByteArray(),raw)}finally{raw.fill(0)}
        val okm=try{mac(prk,("key:"+m.getString("from")+">"+m.getString("to")).toByteArray()+byteArrayOf(1))}finally{prk.fill(0)}
        val c=Cipher.getInstance("AES/GCM/NoPadding");try{c.init(mode,SecretKeySpec(okm,"AES"),GCMParameterSpec(128,iv))}finally{okm.fill(0)}
        c.updateAAD((listOf("SGH1")+listOf("handoffId","attemptId","from","to","opId","kind").map{m.getString(it)}).joinToString("\n").toByteArray());return c
    }
    fun seal(secret:String,m:JSONObject,p:JSONObject):JSONObject {valid(m.getString("kind"),p);val iv=ByteArray(12).also{rng.nextBytes(it)};val x=keyed(Cipher.ENCRYPT_MODE,secret,m,iv).doFinal(p.toString().toByteArray());return JSONObject().put("iv",b64(iv)).put("ct",b64(x.copyOfRange(0,x.size-16))).put("tag",b64(x.copyOfRange(x.size-16,x.size)))}
    fun open(secret:String,m:JSONObject,e:JSONObject):JSONObject {exact(e,"iv","ct","tag");val c=keyed(Cipher.DECRYPT_MODE,secret,m,un64(str(e,"iv"),12))
        val ct=un64(str(e,"ct"));require(ct.size in 1..1536);val plain=c.doFinal(ct+un64(str(e,"tag"),16));return try {val s=Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(plain)).toString();JSONObject(s).also{valid(m.getString("kind"),it)}}finally{plain.fill(0)}
    }
}

/** Separately encrypted local storage. The local work section is never used to construct a network body. */
internal class HandoffSafe(ctx:Context,private val direct:Boolean=false) {
    private val file=AtomicFile(File(ctx.noBackupFilesDir,if(direct)"sg_handoff_lan_p1.bin" else "sg_continuation_p1.bin"))
    private val alias=if(direct)"StudyGuard.H1.Direct.Private.v1" else "StudyGuard.H1.Private.v1"
    private fun key(create:Boolean):SecretKey{
        val ks=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
        if(ks.containsAlias(alias))return ks.getKey(alias,null) as SecretKey
        require(create){"missing_key"}
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply{init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())}.generateKey()
    }
    private fun load():JSONObject{
        val blob=try{file.readFully()}catch(e:FileNotFoundException){if(file.baseFile.exists()||File(file.baseFile.path+".bak").exists())throw e;return JSONObject().put("v",1).put("offers",JSONObject()).put("works",JSONObject())}
        require(blob.size in 29..4_194_304);val c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.DECRYPT_MODE,key(false),GCMParameterSpec(128,blob.copyOfRange(0,12)));val raw=c.doFinal(blob,12,blob.size-12)
        return try{JSONObject(String(raw,Charsets.UTF_8)).also{require(it.getInt("v")==1)}}finally{raw.fill(0)}
    }
    companion object {private val lock=Any()}
    fun snapshot()=synchronized(lock){load()}
    fun <T> tx(f:(JSONObject)->T):T=synchronized(lock){val doc=load();val result=f(doc);val c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,key(true));val clear=doc.toString().toByteArray()
        val blob=try{c.iv+c.doFinal(clear)}finally{clear.fill(0)};require(blob.size<=4_194_304);val o=file.startWrite();try{o.write(blob);o.fd.sync();file.finishWrite(o);check(file.readFully().contentEquals(blob))}catch(e:Exception){file.failWrite(o);throw e};result
    }
}