package com.lianyue.studyguard.mobile

import org.junit.Assert.*
import org.junit.Test

class PocketTrialTest {
    private val base = 2_000_000_000_000L
    private fun make(days:Int=2, mode:PocketTrial.Mode=PocketTrial.Mode.CHALLENGE) =
        PocketTrial.start("rule-a", mode,days, base)
    private inline fun bad(action:()->Unit) { try { action(); fail("expected rejection") } catch(e: IllegalArgumentException) { } }
    @Test fun bothTracksHaveTwoDistinctFrozenPairs() {
        assertEquals(4,PocketTrial.bank.map { it.id }.distinct().size)
        assertEquals(8,PocketTrial.bank.flatMap {listOf(it.practice,it.transfer)}.distinct().size)
        assertTrue(PocketTrial.bank.all{it.prompt !in it.transfer && it.reference !in it.transfer})
    }
    @Test fun delayStartsAtPracticeNotStartOrMidnight(){
        val s=PocketTrial.practice(make(3),null,base+40000)
        assertEquals(base+40000+3*PocketTrial.DAY,s.due)
        bad {PocketTrial.submit(s,"x",PocketTrial.Help.NONE,s.due!!-1)}
        assertEquals("x",PocketTrial.submit(s,"x",PocketTrial.Help.NONE,s.due!!).answer)
    }
    @Test fun clockRollbackDoesNotUnlockTransfer(){
        val s=make();bad{PocketTrial.practice(s,"x",base-1)}
        val p=PocketTrial.practice(s,"x",base);bad{PocketTrial.hint(p,base-100)}
    }
    @Test fun checklistDoesNotOfferScaffoldingOrScore(){
        val s=PocketTrial.practice(make(mode=PocketTrial.Mode.CHECKLIST),null,base)
        bad{PocketTrial.hint(s,s.due!!)}
        val done=PocketTrial.submit(s,"draft",PocketTrial.Help.NONE,s.due!!)
        assertTrue(PocketTrial.label(done).contains("未独立核查"))
    }
    @Test fun readingPromptPermanentlyDisqualifiesIndependentSelfReport(){
        val s=PocketTrial.practice(make(),null,base);val h=PocketTrial.hint(s,s.due!!)
        val n=PocketTrial.submit(h,"answer",PocketTrial.Help.NONE,s.due!!)
        assertEquals(PocketTrial.Help.ASSISTED,n.help);assertTrue(n.usedHint)
        assertTrue(PocketTrial.label(n).contains("不作独立证据"))
    }
    @Test fun noEvidenceAlwaysUnknown(){
        val s=PocketTrial.practice(make(),"  ",base)
        for (help in PocketTrial.Help.values()) {
            val done=PocketTrial.submit(s,"  ",help,s.due!!)
            assertNull(done.answer);assertTrue(PocketTrial.label(done).contains("不可判"))
        }
    }
    @Test fun alreadySeenNotBlind(){
        val s=PocketTrial.practice(make(),null,base)
        assertTrue(PocketTrial.label(PocketTrial.submit(s,"x",PocketTrial.Help.SEEN,s.due!!)).contains("不作未见"))
    }
    @Test fun firstAnswerImmutableAndCorrectionsSeparate(){
        val s=PocketTrial.practice(make(),null,base)
        val n=PocketTrial.submit(s,"first",PocketTrial.Help.UNKNOWN,s.due!!)
        bad{PocketTrial.submit(n,"better",PocketTrial.Help.NONE,s.due!!)}
        val c=PocketTrial.correct(n,"new");assertEquals("first",c.answer);assertEquals("new",c.correction)
    }
    @Test fun stopAtAnyTimeIsNotFailure(){
        val s=make();val end=PocketTrial.close(s,"stop")
        assertEquals("stop",end.choice);assertTrue(PocketTrial.label(end).contains("不可判"))
        bad{PocketTrial.practice(end,"x",base)}
    }
    @Test fun userChoiceIsSeparateFromAnyResult(){
        val r=PocketTrial.practice(make(),null,base); val n=PocketTrial.submit(r,null,PocketTrial.Help.UNKNOWN,r.due!!)
        assertEquals("continue",PocketTrial.close(n,"continue").choice);bad{PocketTrial.close(r,"continue")}
    }
    @Test fun invalidSetupAndOversizedInputRejected(){
        bad{make(1)};bad{PocketTrial.start("bogus",PocketTrial.Mode.CHALLENGE,3,base)}
        bad{PocketTrial.practice(make(),"x".repeat(1201),base)}
        bad{PocketTrial.validate(make().copy(id="foo"))}
    }
    @Test fun durableRoundTripMatchesAllStages(){
        val a=make();val b=PocketTrial.practice(a,"合成材料",base);val c=PocketTrial.hint(b,b.due!!)
        val d=PocketTrial.submit(c,"首答",PocketTrial.Help.ASSISTED,b.due!!);val e=PocketTrial.correct(d,"更正")
        for(x in listOf(a,b,c,d,e,PocketTrial.close(e,"change"))) {
            assertEquals(x,PocketCodec.decode(PocketCodec.encode(x)))
        }
    }
    @Test fun persistedCorruptionNotEmptyOrNormalMissing(){
        val encoded=PocketCodec.encode(make())
        assertThrows(Exception::class.java){PocketCodec.decode(encoded.copyOf(encoded.size-1))}
        assertThrows(Exception::class.java){PocketCodec.decode(encoded+5.toByte())}
        assertThrows(Exception::class.java){PocketCodec.decode(ByteArray(40000))}
        bad{PocketTrial.validate(make().copy(phase=PocketTrial.Phase.WAIT))}
    }
}