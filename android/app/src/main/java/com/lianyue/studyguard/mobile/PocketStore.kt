package com.lianyue.studyguard.mobile

import android.content.Context
import android.util.AtomicFile
import java.io.*

/** Explicit schema, bounded length, no backup, telemetry, Relay or system service dependencies. */
internal object PocketCodec {
    fun encode(s: PocketTrial.S): ByteArray {
        PocketTrial.validate(s)
        return ByteArrayOutputStream().use { buffer ->
            DataOutputStream(buffer).use { d ->
                fun nullable(s: String?) { d.writeBoolean(s != null); if (s != null) d.writeUTF(s) }
                d.writeUTF(PocketTrial.BANK); d.writeUTF(s.id); d.writeInt(s.rev); d.writeUTF(s.set); d.writeUTF(s.mode.name)
                d.writeInt(s.days); d.writeLong(s.started); d.writeUTF(s.phase.name)
                nullable(s.practice); d.writeLong(s.due ?: -1L); nullable(s.answer); d.writeBoolean(s.usedHint)
                d.writeUTF(s.help.name); d.writeUTF(s.correction); d.writeUTF(s.choice)
            }; buffer.toByteArray()
        }
    }
    fun decode(bytes: ByteArray): PocketTrial.S {
        require(bytes.size in 1..32_768)
        return DataInputStream(ByteArrayInputStream(bytes)).use { d ->
            fun nullable(): String? = if(d.readBoolean()) d.readUTF() else null
            require(d.readUTF() == PocketTrial.BANK)
            val s = PocketTrial.S(d.readUTF(), d.readInt(), d.readUTF(), PocketTrial.Mode.valueOf(d.readUTF()),
                d.readInt(), d.readLong(), PocketTrial.Phase.valueOf(d.readUTF()), nullable(), d.readLong().let { if(it == -1L) null else it },
                nullable(), d.readBoolean(), PocketTrial.Help.valueOf(d.readUTF()), d.readUTF(), d.readUTF())
            require(d.read() == -1)
            PocketTrial.validate(s); s
        }
    }
}

internal class PocketStore(ctx: Context, slot: Int):PocketSessionRepository {
    init { require(slot in 0..3) }
    private val file = AtomicFile(File(ctx.noBackupFilesDir, "pocket-trial-v1-$slot.bin"))
    companion object { private val lock = Any() }
    private fun load(): PocketTrial.S? {
        val bytes = try { file.openRead().use { stream ->
            require(stream.channel.size() in 1..32768); stream.readBytes()
        } } catch(e: FileNotFoundException) {
            if(file.baseFile.exists() || File(file.baseFile.path + ".bak").exists()) throw e
            return null
        }
        return PocketCodec.decode(bytes)
    }
    override fun read() = synchronized(lock) { load() }
    override fun write(expected: PocketTrial.S?, next: PocketTrial.S?) = synchronized(lock) {
        check(load() == expected) { "视图已过期，请重载后操作" }
        if(next == null) eraseFiles() else {
            require(expected == null && next.rev == 0 || expected != null && expected.id == next.id && expected.rev + 1 == next.rev)
            val bytes = PocketCodec.encode(next)
            val output = file.startWrite()
            try { output.write(bytes); file.finishWrite(output) } catch(e: Exception) { file.failWrite(output); throw e }
            check(load() == next) { "未能验证本机保存结果" }
        }
    }
    private fun eraseFiles() { file.delete(); check(!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists() && !File(file.baseFile.path + ".new").exists()) { "删除未确认" } }
    override fun discardUnreadable() = synchronized(lock) {
        var invalid = false
        try { load() } catch(e: IOException) { invalid = true } catch(e: IllegalArgumentException) { invalid = true }
        check(invalid) { "记录已恢复；请先查看" }; eraseFiles()
    }
}