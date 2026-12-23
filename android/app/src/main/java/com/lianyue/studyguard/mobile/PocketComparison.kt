package com.lianyue.studyguard.mobile

import java.util.UUID
import kotlin.random.Random

/** Pre-registered LOCAL exploratory protocol, not a model that infers a person's potential. */
internal object PocketComparison {
    const val VERSION = "pocket-two-pairs-v1"
    const val RETEST_GRACE = 12*60*60*1000L
    const val MAX_PAIR_LAG = 6*60*60*1000L
    data class Report(val comparable:Boolean?, val minutes:Int?, val burden:Int?) {
        fun validate(){ require(minutes==null || minutes in 1..240); require(burden==null || burden in 0..3) }
    }
    /** Set bits correspond to a predeclared criterion, not a personal score. */
    data class Review(val blind:Boolean,val mask:Int?,val reason:String) {
        fun validate(){ require(mask==null || (blind && mask in 0..7)); require(reason.trim().length in 1..400) }
        fun passes() = mask != null && mask and 1 != 0 && mask.countOneBits() >= 2
    }
    data class B(val id:String,val rev:Int,val minutes:Int,val days:Int,val allowed:String,val rows:List<PocketTrial.S>,
        val codes:List<String>,val reports:List<Report?> =List(4){null},val grades:List<Review?> =List(4){null},
        val willing:Boolean?=null,val ended:Boolean=false,val sealedAt:List<Long?> = List(4){null})
    private val modeA=listOf(PocketTrial.Mode.CHALLENGE,PocketTrial.Mode.CHECKLIST,PocketTrial.Mode.CHECKLIST,PocketTrial.Mode.CHALLENGE)
    fun start(minutes:Int,days:Int,allowed:String,now:Long):B {
        val rng = Random.Default
        val modes = if(rng.nextBoolean()) modeA else modeA.reversed().map { if(it==PocketTrial.Mode.CHALLENGE)PocketTrial.Mode.CHECKLIST else PocketTrial.Mode.CHALLENGE }
        val groups=PocketTrial.studyBank.chunked(2).map { it.shuffled(rng) }.shuffled(rng).flatten()
        val codes=listOf("青竹","灰石","金砂","蓝叶").shuffled(rng)
        return B(UUID.randomUUID().toString(),0,minutes,days,allowed,groups.mapIndexed{i,q->PocketTrial.start(q.id,modes[i],days,now)},codes).also(::validate)
    }
    fun validate(b:B) {
        require(UUID.fromString(b.id).toString()==b.id && b.rev>=0 && b.minutes in listOf(10,15,20) && b.days in listOf(2,3,7))
        require(b.allowed in listOf("仅纸笔","仅纸笔和离线参考（须标注）"))
        require(b.rows.size==4 && b.rows.map{it.id}.distinct().size==4 && listOf(PocketTrial.bank,PocketTrial.studyBank).any{bank->bank.map{it.id}.toSet()==b.rows.map{it.set}.toSet()})
        b.rows.forEach { PocketTrial.validate(it);require(it.days==b.days) }
        require(b.rows[0].set.substringBefore("-")==b.rows[1].set.substringBefore("-") && b.rows[2].set.substringBefore("-")==b.rows[3].set.substringBefore("-"))
        val m=b.rows.map{it.mode};require(m==modeA || m.indices.all { m[it]!=modeA[it] })
        require(b.codes.toSet()==setOf("青竹","灰石","金砂","蓝叶") && b.codes.size==4)
        require(b.reports.size==4 && b.grades.size==4 && b.sealedAt.size==4)
        b.sealedAt.forEachIndexed{i,t-> require(t==null || (b.rows[i].due!=null && t>=b.rows[i].due!! && b.rows[i].phase in listOf(PocketTrial.Phase.REFLECT,PocketTrial.Phase.CLOSED))) }
        b.reports.filterNotNull().forEach{it.validate()};b.grades.filterNotNull().forEach{it.validate()}
        require(!b.ended || b.rows.all{it.phase==PocketTrial.Phase.CLOSED})
    }
    private fun <T> List<T>.with(i:Int, x:T):List<T> = toMutableList().also{it[i]=x}
    private fun save(b:B, n:B) = n.copy(rev=Math.addExact(b.rev,1)).also(::validate)
    fun editableIndex(b:B) = b.rows.indexOfFirst { it.phase!=PocketTrial.Phase.CLOSED }
    fun edit(b:B,i:Int,old:PocketTrial.S?,next:PocketTrial.S,at:Long=System.currentTimeMillis()): B {
        validate(b); check(!b.ended && i==editableIndex(b) && old!=null && b.rows[i]==old)
        require(old.id==next.id && old.rev+1==next.rev && old.mode==next.mode && old.set==next.set && old.days==next.days && old.started==next.started)
        val seals=if(old.phase==PocketTrial.Phase.WAIT && next.phase==PocketTrial.Phase.REFLECT) b.sealedAt.with(i,at) else b.sealedAt
        return save(b,b.copy(rows=b.rows.with(i,next),sealedAt=seals))
    }
    fun report(b:B,i:Int,r:Report):B {
        check(!b.ended && b.rows[i].phase==PocketTrial.Phase.CLOSED && b.grades.all{it==null})
        r.validate();return save(b,b.copy(reports=b.reports.with(i,r)))
    }
    fun review(b:B,i:Int,r:Review):B {
        check(!b.ended && b.rows.all{it.phase==PocketTrial.Phase.CLOSED} && b.reports.all{it!=null} && b.grades[i]==null)
        r.validate();require(r.mask==null || b.rows[i].answer!=null)
        return save(b,b.copy(grades=b.grades.with(i,r)))
    }
    fun finish(b:B,willing:Boolean?):B {
        check(!b.ended && b.rows.all{it.phase==PocketTrial.Phase.CLOSED})
        return save(b,b.copy(ended=true,willing=willing))
    }
    fun eligible(b:B,i:Int):Boolean {
        val s=b.rows[i];val report=b.reports[i]?:return false;val grade=b.grades[i]?:return false
        if (PocketTrial.studyBank.none { it.id==s.set }) return false // originally shared with free practice
        val lag=(b.sealedAt[i]?:return false) - (s.due?:return false)
        return lag in 0..RETEST_GRACE && s.answer!=null && s.phase==PocketTrial.Phase.CLOSED && s.help==PocketTrial.Help.NONE && !s.usedHint &&
            report.comparable==true && report.minutes!=null && report.minutes<=b.minutes && report.burden!=null && grade.blind && grade.mask!=null
    }
    data class Summary(val comparable:Int, val graded:Int, val signal:Boolean?, val text:String)
    fun result(b:B):Summary {
        check(b.ended); val graded=b.grades.count{it?.mask!=null}
        val pairs=listOf(0 to 1,2 to 3).filter { (a,c)->eligible(b,a)&&eligible(b,c) && kotlin.math.abs((b.sealedAt[a]!!-b.rows[a].due!!)-(b.sealedAt[c]!!-b.rows[c].due!!))<=MAX_PAIR_LAG }
        if(pairs.size!=2 || b.willing==null) return Summary(pairs.size,graded,null,"证据不足，比较未知。缺答、拒评与外援均不计失败。")
        val deltas=pairs.map{ (a,c)->
            val (x,y)=if(b.rows[a].mode==PocketTrial.Mode.CHALLENGE)a to c else c to a
            val gx=b.grades[x]!!;val gy=b.grades[y]!!
            Triple(gx.passes()&&!gy.passes(),gx.mask!!.countOneBits()>=gy.mask!!.countOneBits()&&(gx.passes()||!gy.passes()),
                b.reports[x]!!.burden!!<=b.reports[y]!!.burden!!)
        }
        val ok=b.willing==true && deltas.all{it.second&&it.third} && deltas.any{it.first}
        return Summary(2,graded,ok,if(ok)"仅出现个人探索信号：可自愿再试，不能推广或证明天赋。" else "本次不支持扩大推荐；可修改探索或回到普通清单。")
    }
}