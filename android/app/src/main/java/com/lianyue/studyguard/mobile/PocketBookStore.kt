package com.lianyue.studyguard.mobile

import android.content.Context
import android.util.AtomicFile
import java.io.*

internal interface PocketSessionRepository {
    fun read():PocketTrial.S?
    fun write(expected:PocketTrial.S?,next:PocketTrial.S?)
    fun discardUnreadable()
}
internal object PocketBookCodec {
    fun encode(s:PocketComparison.B):ByteArray {
        PocketComparison.validate(s)
        return ByteArrayOutputStream().use { b -> DataOutputStream(b).use { d->
            fun tri(x:Boolean?)=d.writeByte(when(x){null->0;false->1;true->2})
            d.writeUTF(PocketComparison.VERSION);d.writeUTF(s.id);d.writeInt(s.rev);d.writeByte(s.minutes);d.writeByte(s.days);d.writeUTF(s.allowed)
            for(i in 0..3){ val bytes=PocketCodec.encode(s.rows[i]);d.writeInt(bytes.size);d.write(bytes);d.writeUTF(s.codes[i])
                val r=s.reports[i];d.writeBoolean(r!=null);if(r!=null){tri(r.comparable);d.writeInt(r.minutes?:-1);d.writeInt(r.burden?:-1)}
                val g=s.grades[i];d.writeBoolean(g!=null);if(g!=null){d.writeBoolean(g.blind);d.writeInt(g.mask?:-1);d.writeUTF(g.reason)}
            };tri(s.willing);d.writeBoolean(s.ended);for(t in s.sealedAt)d.writeLong(t?:-1L)
        };b.toByteArray()}
    }
    fun decode(bytes:ByteArray):PocketComparison.B{
        require(bytes.size in 1..155648)
        return DataInputStream(ByteArrayInputStream(bytes)).use{ d ->
            fun tri():Boolean?=when(d.readUnsignedByte()){0->null;1->false;2->true;else->throw IOException("invalid tri")}
            fun intOption():Int?=d.readInt().let{if(it== -1)null else it}
            require(d.readUTF()==PocketComparison.VERSION)
            val id=d.readUTF();val rev=d.readInt();val minutes=d.readUnsignedByte();val days=d.readUnsignedByte();val allowed=d.readUTF()
            val rows=mutableListOf<PocketTrial.S>();val codes=mutableListOf<String>();val reports=mutableListOf<PocketComparison.Report?>();val grades=mutableListOf<PocketComparison.Review?>()
            repeat(4){
                val len=d.readInt();require(len in 1..32768)
                rows+=PocketCodec.decode(ByteArray(len).also{d.readFully(it)});codes+=d.readUTF()
                reports+=if(d.readBoolean())PocketComparison.Report(tri(),intOption(),intOption()) else null
                grades+=if(d.readBoolean())PocketComparison.Review(d.readBoolean(),intOption(),d.readUTF()) else null
            }
            val willing=tri();val ended=d.readBoolean();val seals: List<Long?> = if(d.available()==0)List(4){null} else List(4){d.readLong().let{if(it == -1L)null else it}}
            val b=PocketComparison.B(id,rev,minutes,days,allowed,rows,codes,reports,grades,willing,ended,seals)
            require(d.read()==-1);PocketComparison.validate(b);b
        }
    }
}
internal class PocketBookStore(ctx:Context){
    private val f=AtomicFile(File(ctx.noBackupFilesDir,"pocket-comparison-v1.bin"))
    private fun load():PocketComparison.B? {
        val bytes=try {f.openRead().use{require(it.channel.size() in 1L..155648L);it.readBytes()}}catch(e:FileNotFoundException){
            if(f.baseFile.exists()||File(f.baseFile.path+".bak").exists())throw e;return null
        }
        return PocketBookCodec.decode(bytes)
    }
    private fun erase(){f.delete();check(listOf("",".bak",".new").none{File(f.baseFile.path+it).exists()})}
    companion object{private val lock=Any()}
    fun read()=synchronized(lock){load()}
    fun write(expected:PocketComparison.B?,next:PocketComparison.B?)=synchronized(lock){
        check(load()==expected){"记录已变更"};if(next==null)erase() else {
            require(expected==null && next.rev==0 || expected!=null && expected.id==next.id && expected.rev+1==next.rev)
            val bytes=PocketBookCodec.encode(next);val stream=f.startWrite()
            try{stream.write(bytes);f.finishWrite(stream)}catch(e:Exception){f.failWrite(stream);throw e}
            check(load()==next){"没有确认持久化"}
        }
    }
    fun discardUnreadable()=synchronized(lock){var invalid=false
        try{load()}catch(e:IOException){invalid=true}catch(e:IllegalArgumentException){invalid=true}
        check(invalid);erase()
    }
    fun session(parent:String,i:Int):PocketSessionRepository=object:PocketSessionRepository{
        private fun book()=checkNotNull(this@PocketBookStore.read()).also{check(it.id==parent && i in 0..3)}
        override fun read():PocketTrial.S=book().rows[i]
        override fun write(expected:PocketTrial.S?,next:PocketTrial.S?){
            val b=book();val updated=PocketComparison.edit(b,i,expected,requireNotNull(next))
            this@PocketBookStore.write(b,updated)
        }
        override fun discardUnreadable(){error("从比较页清理整轮")}
    }
}