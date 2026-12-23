package com.lianyue.studyguard.mobile

import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class PrivateHandoffTest {
    private fun j(vararg args:Pair<String,Any>)=JSONObject().apply{args.forEach{put(it.first,it.second)}}
    private val meta=j("v" to 1,"handoffId" to "sample_h1","attemptId" to "a_17","from" to "phone","to" to "desktop","opId" to "o_1","kind" to "continuation")
    @Test fun frozenIndependentNodeVector(){
        val k=HandoffCodec.b64(ByteArray(32){it.toByte()});val e=j("iv" to "-eQAIos__9goaX3z","ct" to "cBjTvTa13b9ST0qqtvJLA7sKNxMVsTVMbu1nnlDM1O2D-T-sPUIZ4aJ4mJ7e7yKToHfxzZFhb2x4JaAiaCfZlakxZ1sy4BuTl4PhwfjPaQ","tag" to "doa6TPjY4fM1iZmJLh_MUg")
        assertEquals("fixture17",HandoffCodec.open(k,meta,e).getString("challengeId"))
        assertThrows(Exception::class.java){HandoffCodec.open(k,JSONObject(meta.toString()).put("attemptId","a_BAD"),e)}
        assertThrows(Exception::class.java){HandoffCodec.open(k,meta,JSONObject(e.toString()).put("tag","AAA"))}
        assertThrows(Exception::class.java){HandoffCodec.seal(k,meta,HandoffPacks.desc("source-count").put("raw","local only"))}
    }
    @Test fun realPairAgreesAndIdentityIsBound(){val a=HandoffPair.generate();val b=HandoffPair.generate();val aPub=a.getString("public");val bPub=b.getString("public")
        val k=HandoffPair.derive(a,bPub);assertEquals(k,HandoffPair.derive(b,aPub));assertNotEquals(k,aPub)
        val sas=HandoffPair.sas("acct","pc",aPub,"phone",bPub)
        assertEquals(sas,HandoffPair.sas("acct","phone",bPub,"pc",aPub));assertNotEquals(sas,HandoffPair.sas("other","phone",bPub,"pc",aPub));assertThrows(Exception::class.java){HandoffPair.derive(a,HandoffCodec.b64(ByteArray(32)))}
    }
    private inner class Fake {
        val offers=mutableMapOf<String,JSONObject>();val msg=mutableMapOf<String,JSONObject>()
        val traffic=mutableListOf<String>();var drop=false
        fun wire(id:String)=object:TaskWire{override fun send(cmd:JSONObject):JSONObject{
            traffic+=cmd.toString();val h=cmd.optString("handoffId");val a=cmd.getString("action");return when(a){
                "status"->j("protocol" to 1,"deviceId" to id,"accountId" to "acct","scopeEpoch" to 1)
                "list"->j("items" to JSONArray(offers.values.filter{it.getString("state")!="revoked"}))
                "offer"->{val row=JSONObject(cmd.getJSONObject("offer").toString()).put("from",id).put("state","offered");offers.putIfAbsent(row.getString("handoffId"),row);row}
                "inspect"->offers[h]!!
                "accept"->{offers[h]!!.put("state","accepted")}
                "send"->{val m=cmd.getJSONObject("meta");val op=m.getString("opId");val env=cmd.getJSONObject("envelope");if(op !in msg)msg[op]=j("meta" to m,"envelope" to env,"acked" to false)
                    else require(env.toString()==msg[op]!!.getJSONObject("envelope").toString());if(drop){drop=false;throw java.io.IOException("lost ACK")};j("received" to false)}
                "inbox"->j("items" to JSONArray(msg.values.filter{it.getJSONObject("meta").getString("to")==id&&it.getJSONObject("meta").getString("handoffId")==h&&!it.getBoolean("acked")}))
                "ack"->{msg[cmd.getString("opId")]!!.put("acked",true);j("received" to true)}
                "receipts"->{val mine=msg.values.filter{it.getJSONObject("meta").getString("from")==id&&it.getJSONObject("meta").getString("handoffId")==h}
                    j("receipts" to JSONArray(mine.map{j("opId" to it.getJSONObject("meta").getString("opId"),"received" to it.getBoolean("acked"))}),"firstConflict" to (msg.values.count{it.getJSONObject("meta").getString("handoffId")==h&&it.getJSONObject("meta").getString("kind")=="first-sealed"}>1))}
                "revoke"->{offers[h]!!.put("state","revoked");j("state" to "revoked")}
                else->error(a)}
        }}
    }
    private inner class Endpoint(val id:String,key:String,val server:Fake){var persisted=j("config" to j("device" to id,"peer" to (if(id=="phone")"pc" else "phone"),"account" to "acct","scope" to 1,"confirmed" to true,"key" to key),"offers" to JSONObject(),"works" to JSONObject()).toString();var diskFails=false
        fun doc()=JSONObject(persisted);fun flow()=HandoffFlow(::doc,{fn->val x=doc();fn(x);if(diskFails)error("io");persisted=x.toString()},server.wire(id))
        fun row(h:String)=doc().getJSONObject("offers").getJSONObject(h)
    }
    @Test fun twoPartiesOfflineDoubleFirstRubricAndRevoke(){val srv=Fake();val k=HandoffCodec.pairKey();val a=Endpoint("phone",k,srv);val b=Endpoint("pc",k,srv)
        val h=a.flow().offer("source-count",true);a.flow().sync();b.flow().sync();assertFalse(b.row(h).has("consent"));assertTrue(srv.msg.isEmpty());b.flow().accept(h);b.flow().sync()
        srv.drop=true;assertThrows(Exception::class.java){a.flow().sync()};val original=srv.msg.values.first().getJSONObject("envelope").toString();a.flow().sync();assertEquals(original,srv.msg.values.first().getJSONObject("envelope").toString())
        b.flow().sync();assertEquals("source-count",b.row(h).getJSONObject("descriptor").getString("challengeId"))
        a.flow().first(h,"private work A","none");b.flow().first(h,"private work B","external");assertThrows(Exception::class.java){a.flow().first(h,"replacement","hint")}
        b.flow().rubric(h,JSONArray().put(1).put(JSONObject.NULL).put(0),"external");a.flow().sync();b.flow().sync();a.flow().sync()
        assertTrue(a.row(h).getBoolean("firstConflict"));assertTrue(b.row(h).getBoolean("firstConflict"));assertTrue(a.row(h).getJSONObject("incoming").has("rubric"))
        assertFalse(srv.traffic.any{it.contains("private work")||it.contains("source-count")||it.contains(k)})
        b.flow().revoke(h);b.flow().sync();a.flow().sync();assertFalse(a.row(h).has("incoming"));assertFalse(b.row(h).has("out"));assertTrue(b.doc().getJSONObject("works").toString().contains("private work B"))
    }
    @Test fun noRubricAndNoNewFirstAfterRemoteKnown(){val s=Fake();val k=HandoffCodec.pairKey();val a=Endpoint("phone",k,s);val b=Endpoint("pc",k,s)
        val h=a.flow().offer("route-plan",false);a.flow().sync();b.flow().sync();b.flow().accept(h);b.flow().sync();a.flow().sync();b.flow().sync()
        b.flow().first(h,"private answer","none");assertThrows(Exception::class.java){b.flow().rubric(h,JSONArray().put(1).put(1).put(0),"none")};b.flow().sync();a.flow().sync()
        assertThrows(Exception::class.java){a.flow().first(h,"late duplicate","none")};assertFalse(a.row(h).optBoolean("firstConflict"));assertFalse(s.traffic.any{it.contains("private answer")})
    }
    @Test fun originalIdAndStageAcrossTwoClientsNoRawData(){val srv=Fake();val k=HandoffCodec.pairKey();val a=Endpoint("phone",k,srv);val b=Endpoint("pc",k,srv)
        var now=System.currentTimeMillis();var original=PocketTrial.start("rule-a",PocketTrial.Mode.CHALLENGE,2,now)
        fun sender()=HandoffFlow(a::doc,{fn->val d=a.doc();fn(d);a.persisted=d.toString()},srv.wire("phone"),{now},{slot->if(slot==1)original else null})
        val id=original.id;val h=sender().offerCurrent(HandoffOrdinary.source(1,original,now),false)
        sender().sync();b.flow().sync();b.flow().accept(h);b.flow().sync();sender().sync();b.flow().sync()
        assertEquals(id,b.row(h).getString("attemptId"));assertEquals(PocketTrial.bank.first().practice,HandoffOrdinary.render(b.row(h).getJSONObject("descriptor")))
        assertThrows(Exception::class.java){sender().first(h,"not a replacement for original","none")}
        original=PocketTrial.practice(original,"private local material",now+600);sender().sync();b.flow().sync()
        assertTrue(b.row(h).getJSONObject("incoming").has("first-sealed"));assertFalse(srv.traffic.any{it.contains("private local material")||it.contains("参考答案")})
        assertThrows(Exception::class.java){b.flow().first(h,"not another first","none")}
        assertNull(HandoffOrdinary.render(HandoffOrdinary.source(1,original,now).descriptor));assertThrows(Exception::class.java){sender().offerCurrent(HandoffOrdinary.source(1,original,now),false)}
        now=original.due!!;val next=HandoffOrdinary.source(1,original,now);assertEquals(PocketTrial.bank.first().transfer,HandoffOrdinary.render(next.descriptor));assertThrows(Exception::class.java){sender().offerCurrent(next,false)};sender().revoke(h);assertThrows(Exception::class.java){sender().offerCurrent(next,false)};sender().sync();assertNotEquals(h,sender().offerCurrent(next,false))
    }
    @Test fun ordinaryRefusesHeldOutOrUnknownAndMatchesWindowsUInt32(){fun descriptor(pack:String,id:String,stage:String)=j("packVersion" to pack,"challengeId" to id,"stage" to stage,"help" to "unknown")
        for(s in listOf("prule-a","prule-b","pcounter-a","pcounter-b","typo"))assertNull(HandoffOrdinary.render(descriptor("pocket-local-1",s,"practice")))
        val a=HandoffOrdinary.render(descriptor("win-rule-lab-v1","wr1_c_ffffffff","practice"))!!
        assertTrue(a.contains("外观初筛"));assertTrue(a.contains("4 / 是 / 否 / 暂不处理\n11 / 是 / 否 / 返看"));assertTrue(a.contains("13 / 是 / 是 / ？"));val b=HandoffOrdinary.render(descriptor("win-rule-lab-v1","wr1_c_ffffffff","followup"))!!
        assertTrue(b.contains("设备工单分流"));assertTrue(b.contains("6 / 4 / 否 / 走访\n5 / 1 / 否 / 待补证"));assertTrue(b.contains("7 / 5 / 是 / ？"))
        assertNull(HandoffOrdinary.render(descriptor("win-rule-lab-v1","wr1_c_ffffffff","waiting")))
    }
    @Test fun revokeBeforeOfferingNeverContactsPeer(){val s=Fake();val a=Endpoint("phone",HandoffCodec.pairKey(),s);val h=a.flow().offer("compare-cost",false);a.flow().revoke(h);a.flow().sync();assertTrue(s.offers.isEmpty());assertFalse(a.row(h).has("descriptor"))}
}