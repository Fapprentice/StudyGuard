package com.lianyue.studyguard.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class SharedTaskBookTest {
    class DB { var durable:String?=null; var fail=false
        fun cold()=SharedTaskBook({durable}){if(fail)error("disk");durable=it}
    }
    private val db=DB()
    private var b=db.cold()
    private fun local(t:String="study")=SharedTaskBook.fields(t,"none",null,false)
    private fun row(id:String)=b.snapshot().getJSONObject("rows").getJSONObject(id)
    private fun boot(){b.activate("https://relay.invalid","self","phone",1)}
    private fun shared():String {boot();val id=b.add(local());b.share(id);b.grantAck(id,1,1);val op=b.nextOp(id)!!;b.ack(op,1);page(id,1,local());return id}
    private fun page(id:String,rev:Long,fields:JSONObject){val v=JSONObject().put("taskId",id).put("taskEpoch",1).put("rev",rev).put("state","live").put("fields",fields)
        b.page(JSONArray().put(v),rev,b.snapshot().getLong("cursor"),1)}
    private fun snap(rev:Int,seq:Int=0,ev:JSONArray=JSONArray(),epoch:Int=1)=JSONObject().put("v",3).put("binding","bound").put("epoch",epoch).put("seq",seq).put("rev",rev).put("enrolled",true).put("reply_verified",true).put("changes",ev)
    @Test fun privateTasksNeverSentEvenWhenScopeOn(){val id=b.add(local());boot();assertNull(b.nextOp(id));assertFalse(row(id).has("badgeTitle"));val out=mutableListOf<String>()
        SharedTaskSync(b,object:TaskWire{override fun send(cmd:JSONObject):JSONObject {val a=cmd.getString("action");out+=cmd.toString();return when(a){
            "status"->JSONObject().put("protocol",1).put("accountId","self").put("deviceId","phone").put("scopeEpoch",1)
            "changes"->JSONObject().put("items",JSONArray()).put("cursor",0).put("more",false)
            "ack"->JSONObject().put("cursor",0)
            "peers"->JSONObject().put("peers",JSONArray())
            else->error(a)}}}).sync()
        assertFalse(out.joinToString("").contains("study"));assertFalse(out.joinToString("").contains(id))
    }
    @Test fun replayAlwaysUsesSameFrozenOpAndOriginalScope(){boot();val id=b.add(local());b.share(id);b.grantAck(id,1,1);val op=b.nextOp(id)!!
        repeat(100){b=db.cold();assertEquals(op.toString(),b.nextOp(id).toString());assertTrue(b.allowed(op))}
        b.stop();assertFalse(b.allowed(op));b.stopped();b.activate("https://relay.invalid","self","phone",3);assertFalse(b.allowed(op));assertNull(b.nextOp(id))
    }
    @Test fun regrantAcceptsFreshCloudWithoutReplayingOldProjection(){val id=shared();b.project(id,"项目");b.stageBadge("bound",snap(0));b.ackBadge("bound",snap(1))
        b.stop();b.stopped();val archives=b.snapshot().getJSONObject("rows");val old=archives.keys().next();assertNotEquals(id,old);assertTrue(archives.getJSONObject(old).getBoolean("retired"))
        b.activate("https://relay.invalid","self","phone",3);val event=JSONObject().put("taskId",id).put("taskEpoch",1).put("rev",1).put("state","live").put("fields",local("new"));b.page(JSONArray().put(event),1,0,3)
        val ev=JSONArray().put(JSONObject().put("id",1).put("op",1).put("done",true));b.stageBadge("bound",snap(1,1,ev))
        assertFalse(row(id).getJSONObject("local").getBoolean("done"));assertTrue(row(old).getJSONObject("local").getBoolean("done"));assertNull(b.nextOp(old))}
    @Test fun conflictKeepsNewRemoteFieldsAndLocalProposal(){val id=shared();b.edit(id,local("my"));page(id,2,local("other"));assertEquals("conflict",row(id).getString("mode"))
        page(id,3,local("other").put("due",1900000000000L));b.resolve(id,false)
        val patch=b.nextOp(id)!!.getJSONObject("patch");assertEquals("my",patch.getString("title"));assertFalse(patch.has("due"));assertEquals(1900000000000L,row(id).getJSONObject("local").getLong("due"))
    }
    @Test fun divergentOfflineEditCannotLeapOverRemoteTitle(){val id=shared();b.edit(id,local().put("kind","side"));val op=b.nextOp(id)!!
        b.edit(id,local("edited").put("kind","side"));b.ack(op,3);assertNull(b.nextOp(id))
        page(id,3,local("third").put("kind","side"));assertEquals("conflict",row(id).getString("mode"));assertNull(b.nextOp(id))
    }
    @Test fun cancelledUnsentShareNeedsNoNewGrant(){boot();val id=b.add(local());b.share(id);b.withdraw(id);val actions=mutableListOf<String>()
        SharedTaskSync(b,object:TaskWire{override fun send(cmd:JSONObject):JSONObject{val a=cmd.getString("action");actions+=a;return when(a){
            "status"->JSONObject().put("protocol",1).put("accountId","self").put("deviceId","phone").put("scopeEpoch",1)
            "revoke"->{assertEquals(1,cmd.getInt("taskEpoch"));assertFalse(cmd.has("patch"));JSONObject().put("rev",1)}
            "changes"->JSONObject().put("items",JSONArray()).put("more",false).put("cursor",1)
            "ack"->JSONObject().put("cursor",1)
            "peers"->JSONObject().put("peers",JSONArray())
            else->error(a)}}}).sync()
        assertFalse("grant" in actions);assertFalse("apply" in actions);assertEquals(1,b.snapshot().getJSONObject("rows").length())
    }
    @Test fun withdrawnManagedCopyClearsTitleAndFrozenBadgePayloadBeforeCloudReceipt(){boot()
        val id="remote";page(id,1,local("private managed"));b.project(id,"secret short");b.stageBadge("bound",snap(0));assertTrue(db.durable!!.contains("secret short"))
        val tomb=JSONObject().put("taskId",id).put("taskEpoch",2).put("rev",2).put("state","revoked");b.page(JSONArray().put(tomb),2,1,1)
        b=db.cold();assertFalse(db.durable!!.contains("private managed"));assertFalse(db.durable!!.contains("secret short"));assertFalse(b.snapshot().getJSONObject("rows").has(id))
        // A lost badge ACK on the retracted text still uses opaque mapping, then sends empty projection.
        assertEquals(0,b.stageBadge("bound",snap(1)).getJSONArray("items").length())
    }
    @Test fun cloudWithdrawalDoesNotRevokeIndependentLocalBadgeChoice(){val id=shared();b.project(id,"私选工牌");b.stageBadge("bound",snap(0));b.ackBadge("bound",snap(1));b.withdraw(id)
        assertEquals("撤回处理中",row(id).getJSONObject("local").getString("title"));assertEquals(0,row(id).getJSONObject("base").length())
        val ev=JSONArray().put(JSONObject().put("id",1).put("op",1).put("done",true));val f=b.stageBadge("bound",snap(1,1,ev));assertEquals("私选工牌",f.getJSONArray("items").getJSONObject(0).getString("text"))
        b.withdrawn(id);val rows=b.snapshot().getJSONObject("rows");val local=rows.getJSONObject(rows.keys().next());assertEquals("local",local.getString("mode"));assertTrue(local.getJSONObject("local").getBoolean("done"));assertFalse(rows.has(id))}
    @Test fun deviceDisconnectDoesNotAutoArchiveRemoteManagedTitles(){boot();page("other",1,local("not my authored copy"));b.project("other","short");b.stageBadge("bound",snap(0));b.stop();b=db.cold();assertEquals("stopping",b.snapshot().getString("mode"));assertFalse(db.durable!!.contains("not my authored copy"));assertFalse(db.durable!!.contains("short"));assertEquals(0,b.stageBadge("bound",snap(1)).getJSONArray("items").length());b.stopped();assertFalse(db.durable!!.contains("not my authored copy"));assertFalse(db.durable!!.contains("short"))}
    @Test fun conflictWithNewBaseDoesNotPermanentlyBlockDelete(){val id=shared();b.erase(id);val op=b.nextOp(id)!!;b.conflicted(op);page(id,3,local("new title"));val op2=b.nextOp(id)!!;assertEquals("delete",op2.getString("action"));assertNotEquals(op.getString("opId"),op2.getString("opId"));assertEquals(3,op2.getInt("baseRev"))}
    @Test fun atomicFailurePreventsProjectionAck(){val id=b.add(local());b.project(id,"测试");db.fail=true;assertThrows(IllegalStateException::class.java){b.stageBadge("bound",snap(0))};db.fail=false;b=db.cold();assertFalse(b.snapshot().has("badge"));assertThrows(IllegalArgumentException::class.java){b.stageBadge("bound",snap(0).put("reply_verified",false))}}
    @Test fun badgeReplayDurableAndNoCloudConsent(){val id=b.add(local());b.project(id,"卡");val f=b.stageBadge("bound",snap(0));val slot=f.getJSONArray("items").getJSONObject(0).getInt("id");b.ackBadge("bound",snap(1))
        val changes=JSONArray().put(JSONObject().put("id",slot).put("op",1).put("done",true))
        repeat(100){b=db.cold();val flight=b.stageBadge("bound",snap(1,1,changes));assertTrue(flight.getBoolean("durable"));assertTrue(row(id).getJSONObject("local").getBoolean("done"));assertNull(b.nextOp(id))}
        b.ackBadge("bound",snap(2,1));b=db.cold();assertEquals(1,b.snapshot().getJSONObject("badge").getInt("lastOp"));assertEquals("off",b.snapshot().getString("mode"))
    }
    @Test fun malformedBadgeEventsNeverSettle(){val id=b.add(local());b.project(id,"卡");b.stageBadge("bound",snap(0));b.ackBadge("bound",snap(1))
        fun e(op:Int)=JSONObject().put("id",1).put("op",op).put("done",true)
        for (bad in listOf(snap(1,2,JSONArray().put(e(2))),snap(1,-1),snap(1,1,JSONArray().put(e(1).put("op","1"))),snap(1,0).put("rev",1.5),snap(1,7,JSONArray().apply{for(i in 1..7)put(e(i))}))){
            assertThrows(IllegalArgumentException::class.java){b.stageBadge("bound",bad)};assertFalse(row(id).getJSONObject("local").getBoolean("done"))}
        b.stageBadge("bound",snap(1,1,JSONArray().put(e(1))))
        assertThrows(IllegalArgumentException::class.java){b.stageBadge("bound",snap(1,0))};assertThrows(IllegalArgumentException::class.java){b.stageBadge("bound",snap(1,1,JSONArray().put(e(1).put("done",false))))}
    }
    @Test fun phoneReversalNotOverwrittenByOldBadge(){val f=local();val id=b.add(f);b.project(id,"卡");b.stageBadge("bound",snap(0));b.ackBadge("bound",snap(1));b.edit(id,JSONObject(f.toString()).put("done",true));b.edit(id,f)
        val ev=JSONArray().put(JSONObject().put("id",1).put("op",1).put("done",true));b.stageBadge("bound",snap(1,1,ev));assertFalse(row(id).getJSONObject("local").getBoolean("done"));assertEquals(1,b.snapshot().getJSONObject("badge").getJSONArray("feedback").length());b.ackBadge("bound",snap(2,1))}
    @Test fun localPeriodNeverResurrectsDeletedChild(){val f=SharedTaskBook.fields("review","side",1900000000000L,false,"daily","Asia/Shanghai");val id=b.add(f);b.edit(id,JSONObject(f.toString()).put("done",true));val child=row(id).getString("nextId");b.erase(child);b.edit(id,f);b.edit(id,JSONObject(f.toString()).put("done",true));assertEquals(1,b.snapshot().getJSONObject("rows").length());boot();assertThrows(IllegalArgumentException::class.java){b.share(id)}}
    @Test fun tierAndDateBoundsBeforeProjection(){val id=b.add(local());for(t in listOf("🙂","Ａ","a\nB","01234567890123456"))assertThrows(IllegalArgumentException::class.java){b.project(id,t)}
        b.project(id,"学习 . 1");assertThrows(IllegalArgumentException::class.java){b.edit(id,local().put("due",1577836799000L))};b.edit(id,local().put("due",1577836800000L))
        repeat(5){b.project(b.add(local()),"卡")};assertThrows(IllegalArgumentException::class.java){b.project(b.add(local()),"第七")}}
    @Test fun staleCleartextOrWrongScopeNeverAccepted(){assertThrows(IllegalArgumentException::class.java){TaskHost("http://localhost","phone","A".repeat(32))};val id=shared();val f=b.snapshot().getJSONObject("rows").getJSONObject(id).getJSONObject("local");b.edit(id,local("new"));assertThrows(IllegalArgumentException::class.java){b.edit(id,local("late"),f)};assertThrows(IllegalArgumentException::class.java){b.page(JSONArray(),2,1,3)}
        b.receivedByPeer(1,JSONArray().put(JSONObject().put("deviceId","phone").put("cursor",10)));assertEquals(0,b.snapshot().getInt("peerCursor"))
    }
    @Test fun recurrenceUsesLocalCivilTimeAcrossDst(){val d=Instant.parse("2026-03-07T15:00:00Z").toEpochMilli();assertEquals(Instant.parse("2026-03-08T14:00:00Z").toEpochMilli(),SharedTaskBook.localNext(d,"daily","America/New_York",d))}
}