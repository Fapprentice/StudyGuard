package com.lianyue.studyguard.mobile

import org.junit.Assert.*
import org.junit.Test

class PocketComparisonTest {
    val now=2_000_000_000_000L
    fun begin()=PocketComparison.start(15,2,"仅纸笔",now)
    fun refused(f:()->Unit){ assertThrows(RuntimeException::class.java) { f() } }
    fun completed(help:PocketTrial.Help=PocketTrial.Help.NONE):PocketComparison.B{
        var b=begin()
        repeat(4){ i->
            var old=b.rows[i]
            val p=PocketTrial.practice(old,"practice",now);b=PocketComparison.edit(b,i,old,p);old=p
            val a=PocketTrial.submit(old,"frozen first",help,p.due!!);b=PocketComparison.edit(b,i,old,a,p.due!!)
            b=PocketComparison.edit(b,i,a,PocketTrial.close(a,"stop"))
            b=PocketComparison.report(b,i,PocketComparison.Report(true,12,1))
        };return b
    }
    fun rate(b:PocketComparison.B,fn:(Int)->Int? = {if(b.rows[it].mode==PocketTrial.Mode.CHALLENGE)3 else 1}):PocketComparison.B{
        var n=b;for(i in 0..3){val m=fn(i);n=PocketComparison.review(n,i,PocketComparison.Review(m!=null,m,"两个可观察依据"))};return n
    }
    @Test fun randomProfilesRespectPairsAndCounterbalance(){
        repeat(100){val b=begin();assertEquals(4,b.codes.distinct().size)
            for((a,z) in listOf(0 to 1,2 to 3)) {
                assertNotEquals(b.rows[a].mode,b.rows[z].mode)
                assertEquals(b.rows[a].set.substringBefore("-"),b.rows[z].set.substringBefore("-"))
                assertNotEquals(b.rows[a].set,b.rows[z].set)
            }
            assertEquals(b.rows[0].mode,b.rows[3].mode)
        }
    }
    @Test fun pilotIsOptInAndNeverInfersAResultFromEnrolment(){
        val b=begin();refused{PocketComparison.result(b)};refused{PocketComparison.finish(b,true)}
    }
    @Test fun retriesAndStaleCardsReject(){
        val b=begin();val old=b.rows[0];val p=PocketTrial.practice(old,"a",now)
        refused{PocketComparison.edit(b,1,b.rows[1],p)}
        val after=PocketComparison.edit(b,0,old,p);refused{PocketComparison.edit(after,0,old,p)}
    }
    @Test fun beforeReviewReportsRequiredAndCannotChangeAfterFirstGrade(){
        val b=completed()
        refused{PocketComparison.review(b.copy(reports=listOf(null)+b.reports.drop(1)),0,PocketComparison.Review(true,3,"e"))}
        val first=PocketComparison.review(b,0,PocketComparison.Review(true,3,"e"))
        refused{PocketComparison.report(first,0,PocketComparison.Report(true,5,0))}
        refused{PocketComparison.review(first,0,PocketComparison.Review(true,7,"raise"))}
    }
    @Test fun evidenceBeforeGradesNotTheOutcomeAndResponseFrozen(){
        val b=completed()
        assertNull(PocketComparison.result(PocketComparison.finish(b,true)).signal)
        refused{PocketComparison.review(b,0,PocketComparison.Review(false,0,"self"))}
        refused{PocketComparison.review(b,0,PocketComparison.Review(true,5,"  "))}
    }
    @Test fun validNarrowSignalOnlyWithPreferenceAndTwoComparablePairs(){
        val b=rate(completed());val yes=PocketComparison.result(PocketComparison.finish(b,true))
        assertEquals(true,yes.signal); assertEquals(2,yes.comparable)
        assertEquals(false,PocketComparison.result(PocketComparison.finish(b,false)).signal)
        assertNull(PocketComparison.result(PocketComparison.finish(b,null)).signal)
    }
    @Test fun hintsLeakAndUnknownMustExcludePairNotScoreZero(){
        for(h in listOf(PocketTrial.Help.ASSISTED,PocketTrial.Help.SEEN,PocketTrial.Help.UNKNOWN)){
            val r=PocketComparison.result(PocketComparison.finish(rate(completed(h)),true))
            assertNull(r.signal);assertEquals(0,r.comparable)
        }
    }
    @Test fun timeConsentAndExternalConditionsCannotDefaultToPass(){
        var b=completed()
        b=PocketComparison.report(b,0,PocketComparison.Report(null,20,null))
        val r=PocketComparison.result(PocketComparison.finish(rate(b),true));assertEquals(1,r.comparable);assertNull(r.signal)
    }
    @Test fun aContradictorySecondPairOrAddedBurdenBlocksSignal(){
        val b=completed()
        val n=rate(b) { i ->if(i<2){if(b.rows[i].mode==PocketTrial.Mode.CHALLENGE)3 else 1}else if(b.rows[i].mode==PocketTrial.Mode.CHALLENGE)1 else 3}
        assertEquals(false,PocketComparison.result(PocketComparison.finish(n,true)).signal)
        val i=b.rows.indexOfFirst{it.mode==PocketTrial.Mode.CHALLENGE};val high=PocketComparison.report(b,i,PocketComparison.Report(true,12,3))
        assertEquals(false,PocketComparison.result(PocketComparison.finish(rate(high),true)).signal)
    }
    @Test fun gradingUnknownCannotBeConvertedToZeroBlindly(){
        val b=completed();val n=rate(b){if(it==0)null else 0}
        assertEquals(3,PocketComparison.result(PocketComparison.finish(n,true)).graded)
        assertNull(PocketComparison.result(PocketComparison.finish(n,true)).signal)
    }
    @Test fun missingLateAndImbalancedWindowsCannotProduceASignal(){
        val b=rate(completed())
        fun pairs(v:List<Long?>):Int = PocketComparison.result(PocketComparison.finish(b.copy(sealedAt=v),true)).comparable
        fun times(lag:Long?):List<Long?> = b.sealedAt.toMutableList().also{it[0]=if(lag==null)null else b.rows[0].due!!+lag}
        assertEquals(1,pairs(times(null)))
        assertEquals(1,pairs(times(PocketComparison.RETEST_GRACE+1)))
        assertEquals(1,pairs(times(PocketComparison.MAX_PAIR_LAG+1)))
        assertEquals(2,pairs(times(PocketComparison.MAX_PAIR_LAG)))
        assertEquals(0,pairs(List(4){null}))
    }
    @Test fun practiceAndStudyNeverExposeSameHeldOutAndLegacyCannotCount(){
        val free=PocketTrial.bank.flatMap { listOf(it.practice,it.transfer,it.reference) }.toSet()
        assertTrue(PocketTrial.studyBank.all { it.transfer !in free && it.practice !in free })
        val b=rate(completed());val old=b.copy(rows=b.rows.map {it.copy(set=it.set.removePrefix("p"))})
        PocketComparison.validate(old);val recovered=PocketBookCodec.decode(PocketBookCodec.encode(old))
        assertTrue(PocketTrial.question(recovered.rows[0]) in PocketTrial.bank)
        assertEquals(0,PocketComparison.result(PocketComparison.finish(recovered,true)).comparable)
    }
    @Test fun bookCodecRoundTripAndCorruptionRejected(){
        val b=PocketComparison.finish(rate(completed()),true);val bytes=PocketBookCodec.encode(b)
        assertEquals(b,PocketBookCodec.decode(bytes))
        assertThrows(Exception::class.java){PocketBookCodec.decode(bytes.copyOf(bytes.size-1))}
        assertThrows(Exception::class.java){PocketBookCodec.decode(bytes+1.toByte())}
    }
}