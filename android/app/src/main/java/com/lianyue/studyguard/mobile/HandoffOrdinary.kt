package com.lianyue.studyguard.mobile

import org.json.JSONObject

/** Rendering-only ABI for publicly known, non-blind local exercises. No answers, private goal, hints or source records. */
internal object HandoffOrdinary {
    const val win="win-rule-lab-v1"
    data class Source(val slot:Int,val id:String,val revision:Int,val descriptor:JSONObject)
    fun source(slot:Int,s:PocketTrial.S,currentTime:Long):Source{
        require(slot in 0..3 && PocketTrial.bank.any{it.id==s.set});val stage=when(s.phase){
            PocketTrial.Phase.PRACTICE->"practice"
            PocketTrial.Phase.WAIT->if(currentTime>=s.due!!) "followup" else "waiting"
            else->"reflection"
        };return Source(slot,s.id,s.rev,JSONObject().put("packVersion",PocketTrial.BANK).put("challengeId",s.set).put("stage",stage).put("help",if(s.usedHint)"hint" else "unknown"))
    }
    fun help(s:PocketTrial.S)=if(s.usedHint)"hint" else when(s.help){PocketTrial.Help.NONE->"none";PocketTrial.Help.ASSISTED->"external";PocketTrial.Help.SEEN->"example";PocketTrial.Help.UNKNOWN->"unknown"}
    fun supported(p:JSONObject)=p.getString("stage") in setOf("practice","followup") && render(p)!=null
    fun render(p:JSONObject):String? {
        val stage=p.getString("stage");if(stage !in setOf("practice","followup"))return null
        val id=p.getString("challengeId");val pack=p.getString("packVersion")
        if(pack==HandoffPacks.version)return HandoffPacks.tasks[id]
        if(pack==PocketTrial.BANK){val q=PocketTrial.bank.singleOrNull{it.id==id}?:return null;return if(stage=="practice")q.practice else q.transfer}
        if(pack!=win)return null
        val m=Regex("wr1_([rc])_([0-9a-f]{8})").matchEntire(id)?:return null;val rule=m.groupValues[1]=="r";val seed=m.groupValues[2].toLong(16);val transfer=stage=="followup"
        val bits=if(transfer)(((seed xor 0x1717L)*2654435761L) and 0xffffffffL) else seed
        fun mod(shift:Int,n:Int)=((bits ushr shift)%n).toInt()
        fun display(title:String,cols:List<String>,rows:List<List<Any>>,offset:Int,probes:List<List<Any>>,question:String):String {
            return (listOf(title,cols.joinToString(" / "))+(rows.drop(offset)+rows.take(offset)+probes).map{it.joinToString(" / ")}+question).joinToString("\n")
        }
        if(transfer){val original=4+mod(0,5);val unique=2+mod(7,3)
            val topic=if(mod(10,2)!=0)listOf("读者报错调查","书目条目","来自不同读者","已更换版本","查证") else listOf("设备工单分流","工单记录","独立站点数","共用同一采集器","走访")
            return display(topic[0],listOf(topic[1],topic[2],topic[3],"既有处理"),listOf(listOf(original+6,1,"是","暂缓"),listOf(original,unique+1,"否",topic[4]),listOf(original-1,1,"否","待补证"),listOf(original+2,unique,"否",topic[4]),listOf(original+3,unique,"是","样本矛盾")),mod(1,5),listOf(listOf(original+8,1,"是","？"),listOf(original+1,unique+2,"是","？")),
                if(rule)"两个新案例先处理哪一个？给出你的分流条件，指出一条之前的判断在这里为什么可能失效，以及要核实的独立证据。" else "同一批报错很多，可能是同源重复，也可能有多个独立来源。用新案例设计一次区分检验，并说明一个暂不能判定的情况。")}
        val context=listOf(listOf("外观初筛","局部偏差","复拍仍在","同批光照改变","返看"),listOf("印刷复核","墨量偏差","复印仍在","同批换纸","复核"),listOf("装盒抽查","尺寸偏差","复量仍在","同批换量具","重检"))[mod(0,3)]
        val lo=2+mod(0,4);val hi=lo+3+mod(7,4)
        return display(context[0],listOf(context[1],context[2],context[3],"人工标记"),listOf(listOf(hi,"是","否",context[4]),listOf(lo,"否","是","暂不处理"),listOf(hi+1,"否","是","暂不处理"),listOf(lo-1,"是","否","暂不处理")),mod(5,4),listOf(listOf(hi+2,"是","否","？"),listOf(hi+2,"是","是","？")),
            if(rule)"写下可执行的判断条件，预测两个问号。哪个更不确定？给出能推翻规则的一种情况。" else "先提出两种都能解释观察的理由。用两个问号举出分歧，并设计一次能区分它们的检查。")
    }
}