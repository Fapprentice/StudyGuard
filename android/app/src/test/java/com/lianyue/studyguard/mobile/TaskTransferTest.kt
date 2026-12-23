package com.lianyue.studyguard.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TaskTransferTest{
    private val source="debd9dcb-5df0-4e3c-b68c-e33affb813c6"
    private fun f()=SharedTaskBook.fields("同名","main",1900000000000L,false,"weekdays","Asia/Shanghai")
    private fun data(id:String="1",attrs:JSONObject=f())=JSONObject().put("format",TaskTransfer.format).put("sourceId",source).put("items",JSONArray().put(JSONObject().put("id",id).put("fields",attrs)))
    private fun parse(o:JSONObject)=TaskTransfer.read(o.toString().byteInputStream())
    @Test fun rejectsUnknownFieldsAndInvalidTypes(){for(doc in listOf(data().put("token","fake"),data(attrs=f().put("health",true)),data(attrs=f().put("done","false")),data(attrs=f().put("due","123")),data(attrs=f().put("recurrence",JSONObject().put("frequency","daily").put("timeZone","Asia/Shanghai").put("raw","work")))))assertThrows(Exception::class.java){parse(doc)}
        assertThrows(Exception::class.java){TaskTransfer.read(ByteArray(TaskTransfer.maxBytes+1){32}.inputStream())}}
    @Test fun repeatAndDeletionAreIdempotentAcrossColdStarts(){var raw:String?=null;fun db()=SharedTaskBook({raw}){raw=it}
        val c=parse(data());assertEquals(1,db().importSelected(c));val b=db();val id=b.snapshot().getJSONObject("rows").keys().next();val row=b.snapshot().getJSONObject("rows").getJSONObject(id);assertEquals("local",row.getString("mode"));assertFalse(row.has("badgeTitle"))
        assertEquals(0,b.importSelected(c));b.erase(id);assertEquals(0,db().importSelected(c));assertEquals(1,db().importSelected(parse(data("2"))))
        val other=data("2").put("sourceId","0d88bd4b-5917-4e75-b0f7-c28e03275723");assertEquals(1,db().importSelected(parse(other)));assertEquals(2,db().snapshot().getJSONObject("rows").length())}
    @Test fun exportSelectedRowsNoIdentityPinOrNestedSecrets(){var raw:String?=null;val b=SharedTaskBook({raw}){raw=it};val f=f();val id=b.add(f);b.add(SharedTaskBook.fields("privateSkipped","side",null,false));b.activate("https://self.invalid","accountPrivate","devicePrivate",1);b.share(id);b.project(id,"短标")
        val bytes=b.exportSelected(mapOf(id to f));val text=String(bytes);for(s in listOf(id,"devicePrivate","self.invalid","accountPrivate","privateSkipped","badgeTitle","短标","scope","token"))assertFalse(s,text.contains(s));val imported=TaskTransfer.read(bytes.inputStream())
        assertEquals(1,imported.size);assertEquals(0,b.importSelected(imported));assertEquals(text,String(b.exportSelected(mapOf(id to f))));b.edit(id,JSONObject(f.toString()).put("kind","none"));assertThrows(Exception::class.java){b.exportSelected(mapOf(id to f))}}
}