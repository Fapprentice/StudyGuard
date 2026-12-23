package cn.folotoy.passport.studio;

import static org.junit.Assert.*;
import static cn.folotoy.passport.studio.LocalTasks.*;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;

public class LocalTasksTest {
    private static long t(String text) { return LocalDateTime.parse(text).toEpochSecond(ZoneOffset.UTC); }
    private static LocalTasks open(AtomicReference<String> blob, String now) {
        return new LocalTasks(blob::get, blob::set, Clock.fixed(Instant.ofEpochSecond(t(now)), ZoneOffset.UTC),
                              () -> ZoneOffset.UTC);
    }

    @Test public void capacity_restart_stale_and_copy() throws Exception {
        var raw = new AtomicReference<String>();
        var store = open(raw, "2026-12-17T12:00");
        Input task = new Input("读原著",Kind.MAIN,t("2026-12-17T18:00"),Repeat.DAILY);
        View v = store.put(0,0,task);
        long old = v.items().get(0).id();
        for(int i=0;i<5;i++) v=store.put(v.revision(),0,new Input("one "+i,Kind.NONE,0,Repeat.ONCE));
        final long rev = v.revision();
        assertThrows(IllegalStateException.class, () -> store.put(rev,0,task));
        v=store.set(rev,old,true);
        var successor=v.items().get(0);
        assertFalse(successor.done());
        assertNotEquals(old,successor.id());
        assertEquals(task.due(), successor.lastCompletedDue());
        assertEquals(t("2026-12-18T18:00"),successor.input().due());
        assertEquals(CAPACITY, v.items().size());
        assertThrows(Changed.class, () -> store.set(rev,old,true));
        final long current = v.revision();
        assertThrows(Changed.class, () -> store.set(current,old,true));
        assertEquals(v,open(raw,"2026-12-18T19:00").view());
        assertThrows(UnsupportedOperationException.class, v.items()::clear);
        v=store.delete(current,v.items().get(5).id());
        v=store.put(v.revision(),0,successor.input());
        assertEquals(0,v.items().get(5).lastCompletedDue());
    }

    @Test public void offline_missed_periods_skip_backlog_and_clock_rollback() throws Exception {
        var raw = new AtomicReference<String>();
        View first=open(raw,"2026-12-01T00:00").put(0,0,
            new Input("周报",Kind.SIDE,t("2026-12-17T18:00"),Repeat.WEEKLY));
        var store=open(raw,"2027-02-04T18:30");
        View later=store.set(first.revision(),first.items().get(0).id(),true);
        assertEquals(1,later.items().size());
        assertEquals(t("2027-02-11T18:00"),later.items().get(0).input().due());
        var rolledBack=open(raw,"2026-12-30T00:00").set(later.revision(),later.items().get(0).id(),true);
        assertEquals(t("2027-02-18T18:00"),rolledBack.items().get(0).input().due());
    }

    @Test public void weekdays_start_weekend_and_reset_oneoff_without_forging_receipt() throws Exception {
        var raw=new AtomicReference<String>();
        var store=open(raw,"2026-12-17T12:00");
        View v=store.put(0,0,new Input("复习",Kind.NONE,0,Repeat.ONCE));
        long id=v.items().get(0).id();
        v=store.set(v.revision(),id,true);
        assertTrue(v.items().get(0).done());
        v=store.set(v.revision(),id,false);
        assertFalse(v.items().get(0).done());
        v=store.set(v.revision(),id,true);
        long sat=t("2026-12-19T18:00");
        v=store.put(v.revision(),id,new Input("复习",Kind.MAIN,sat,Repeat.WEEKDAYS));
        assertFalse(v.items().get(0).done());
        assertEquals(sat,v.items().get(0).input().due());
        assertEquals(0,v.items().get(0).lastCompletedDue());
        v=store.set(v.revision(),id,true);
        assertEquals(t("2026-12-21T18:00"),v.items().get(0).input().due());
        long next=v.items().get(0).id();
        v=store.put(v.revision(),next,new Input("复习一下",Kind.MAIN,0,Repeat.ONCE));
        assertEquals(0,v.items().get(0).lastCompletedDue());
        assertNull(v.items().get(0).wall());
    }

    @Test public void dst_gap_and_fold_with_local_hour_preserved() {
        ZoneId ny=ZoneId.of("America/New_York");
        var wall=LocalDateTime.parse("2026-03-07T02:30");
        long initial=wall.atZone(ny).toEpochSecond();
        var next=nextOccurrence(Repeat.DAILY,wall,initial,initial,ny);
        assertEquals(t("2026-03-08T07:30"),next.due());
        assertEquals(LocalDateTime.parse("2026-03-08T02:30"),next.wall());
        assertEquals(t("2026-03-09T06:30"),
                nextOccurrence(Repeat.DAILY,next.wall(),next.due(),next.due(),ny).due());
        wall=LocalDateTime.parse("2026-10-31T01:30");
        initial=wall.atZone(ny).toEpochSecond();
        next=nextOccurrence(Repeat.DAILY,wall,initial,initial,ny);
        assertEquals(t("2026-11-01T05:30"),next.due());
        assertEquals(t("2026-11-02T06:30"),
                nextOccurrence(Repeat.DAILY,next.wall(),next.due(),next.due(),ny).due());
        var changed=nextOccurrence(Repeat.DAILY,next.wall(),next.due(),next.due(),ZoneId.of("Asia/Shanghai"));
        assertEquals(t("2026-11-01T17:30"),changed.due());
        assertNull(nextOccurrence(Repeat.DAILY,LocalDateTime.parse("2099-12-31T23:59:59"),MAX_DUE,0,ZoneOffset.UTC));
    }

    @Test public void write_failure_and_corrupt_data_not_reset() throws Exception {
        var raw=new AtomicReference<String>();
        var store=open(raw,"2026-12-17T12:00");
        Input task = new Input("练习",Kind.MAIN,t("2026-12-17T18:00"),Repeat.DAILY);
        View v=store.put(0,0,task);
        var failure = new LocalTasks(raw::get, x -> { throw new IOException("simulated disk full"); });
        assertThrows(IOException.class, () -> failure.set(v.revision(),v.items().get(0).id(),true));
        assertEquals(v,store.view());
        raw.set("This is an invalid store");
        assertThrows(IOException.class, store::view);
        assertThrows(IOException.class, () -> store.put(0,0,task));
        assertEquals("This is an invalid store",raw.get());
    }

    @Test public void deadline_and_title_validation() {
        for(String title: new String[]{""," x","x ","😀","a".repeat(17),"第一行\n第二行"})
            assertThrows(IllegalArgumentException.class, () -> new Input(title,Kind.MAIN,0,Repeat.ONCE));
        for(long due: new long[]{0,MIN_DUE-1,MAX_DUE+1})
            assertThrows(IllegalArgumentException.class, () -> new Input("valid",Kind.MAIN,due,Repeat.DAILY));
        assertEquals("读四级单词",new Input("读四级单词",Kind.MAIN,MAX_DUE,Repeat.WEEKLY).title());
    }
}

