package cn.folotoy.passport.studio;

import static org.junit.Assert.*;
import static cn.folotoy.passport.studio.LocalTasks.*;
import static cn.folotoy.passport.studio.PhoneTodoSync.*;
import java.io.IOException;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;

public class PhoneTodoSyncTest {
    static final Peer PHONE = new Peer("123456789abc", "1".repeat(64));
    static final Peer ROTATED = new Peer("123456789abc", "2".repeat(64));
    static final long DUE = Instant.parse("2026-12-17T18:00:00Z").getEpochSecond();

    static final class Badge implements Wire {
        Peer peer=PHONE;
        int rev, pushes, lost=-1, deniedWrite=-1;
        boolean windows;
        List<Row> rows=List.of();
        Map<Long,Boolean> changes=new LinkedHashMap<>();

        @Override public Peer peer() { return peer; }
        @Override public Snapshot pull(Peer intended) throws Exception {
            if(!peer.equals(intended))throw new Refused("different_binding");
            if(windows)throw new Refused("todo_bound_elsewhere");
            return new Snapshot(rev,new LinkedHashMap<>(changes));
        }
        @Override public void push(Peer intended, Flight flight) throws Exception {
            pushes++;
            if(windows||!peer.equals(intended)||rev!=flight.base().rev()||
                !new ArrayList<>(changes.entrySet()).equals(new ArrayList<>(flight.base().changes().entrySet())))
                throw new Refused("conflict");
            if(deniedWrite==pushes)throw new IOException("loss before arrival");
            assertTrue(flight.rev()>rev);
            rev=flight.rev();
            rows=new ArrayList<>(flight.rows());
            changes.clear();
            if(lost==pushes)throw new IOException("signed response lost");
        }
        void reset() { rev=0; rows=List.of(); changes.clear(); }
    }

    static final class Harness {
        final Badge badge=new Badge();
        final AtomicReference<String> local=new AtomicReference<>(), sync=new AtomicReference<>();
        LocalTasks tasks;
        PhoneTodoSync service;
        Harness() { reboot("2026-12-17T12:00:00Z"); }
        void reboot(String now) {
            tasks=new LocalTasks(local::get,local::set,Clock.fixed(Instant.parse(now),ZoneOffset.UTC),
                                  () -> ZoneOffset.UTC);
            service=new PhoneTodoSync(tasks,sync::get,sync::set,badge);
        }
        Item add(Repeat repeat) throws Exception {
            return tasks.put(tasks.view().revision(),0,new Input("练习",Kind.MAIN,DUE,repeat)).items().get(0);
        }
        void claim() throws Exception {
            Result pre=service.sync(null);
            assertEquals("claim",pre.status());
            assertEquals(PHONE,pre.claim());
            assertEquals("synced",service.sync(pre.claim()).status());
        }
    }

    @Test public void no_implicit_claim_and_reboot_requires_fresh_consent() throws Exception {
        Harness h=new Harness();
        h.add(Repeat.WEEKLY);
        assertEquals("claim",h.service.sync(null).status());
        assertEquals(0,h.badge.pushes);
        assertNull(h.sync.get());
        h.claim();
        assertEquals(1,h.badge.rows.size());
        h.badge.reset();
        assertEquals("claim",h.service.sync(null).status());
        assertEquals(1,h.badge.pushes);
        assertEquals("synced",h.service.sync(PHONE).status());
        assertEquals(2,h.badge.pushes);
    }

    @Test public void never_claim_windows_or_an_unknown_nonzero_revision() throws Exception {
        Harness h=new Harness();
        h.add(Repeat.DAILY);
        assertEquals("claim",h.service.sync(null).status());
        h.badge.windows=true;
        var denied=assertThrows(Refused.class,()->h.service.sync(PHONE));
        assertEquals("todo_bound_elsewhere",denied.status);
        assertEquals(0,h.badge.pushes);
        h.badge.windows=false;
        h.badge.rev=55;
        assertEquals("occupied",h.service.sync(null).status());
        assertEquals("occupied",h.service.sync(PHONE).status());
        assertEquals(0,h.badge.pushes);
    }

    @Test public void pairing_rotation_requires_forget_and_does_not_reveal_new_list() throws Exception {
        Harness h=new Harness();
        h.add(Repeat.ONCE);
        h.claim();
        h.badge.peer=ROTATED;
        assertEquals("different_binding",h.service.sync(null).status());
        assertEquals(1,h.badge.pushes);
        h.service.forget();
        assertEquals(1,h.tasks.view().items().size());
        assertEquals("occupied",h.service.sync(null).status());
        h.badge.reset();
        assertEquals(ROTATED,h.service.sync(null).claim());
        assertEquals("different_binding",h.service.sync(PHONE).status());
        assertEquals("synced",h.service.sync(ROTATED).status());
    }

    @Test public void lost_first_claim_ack_is_recovered_with_signed_nonzero_revision_only() throws Exception {
        Harness h=new Harness();
        h.add(Repeat.ONCE);
        h.badge.lost=1;
        assertThrows(IOException.class,()->h.service.sync(PHONE));
        assertNotNull(PhoneTodoSync.decode(h.sync.get()).flight());
        h.reboot("2026-12-18T12:00:00Z");
        assertEquals("synced",h.service.sync(null).status());
        assertNull(PhoneTodoSync.decode(h.sync.get()).flight());
        assertEquals(1,h.badge.pushes);
    }

    @Test public void four_drop_boundaries_do_not_repeat_recurrence_or_apply_old_check() throws Exception {
        for(int mode=0;mode<4;mode++){
            Harness h=new Harness();
            Item item=h.add(Repeat.DAILY);
            h.claim();
            h.badge.changes.put(item.id(),true);
            if(mode<2)h.badge.lost=2+mode;
            else h.badge.deniedWrite=mode;
            assertThrows(IOException.class,()->h.service.sync(null));
            boolean accepted=mode==1||mode==3;
            assertEquals(accepted,h.tasks.view().items().get(0).id()!=item.id());
            h.reboot("2026-12-25T12:00:00Z");
            assertEquals("synced",h.service.sync(null).status());
            Item next=h.tasks.view().items().get(0);
            assertNotEquals(item.id(),next.id());
            assertEquals(DUE,next.lastCompletedDue());
            assertEquals(Instant.parse(accepted?"2026-12-18T18:00:00Z":"2026-12-25T18:00:00Z").getEpochSecond(),
                         next.input().due());
            assertFalse(next.done());
            h.badge.changes.put(item.id(),true);
            assertEquals("synced",h.service.sync(null).status());
            assertEquals(next,h.tasks.view().items().get(0));
            assertEquals(next.id(),h.badge.rows.get(0).id());
        }
    }

    @Test public void same_row_local_edit_even_if_value_restored_wins() throws Exception {
        Harness h=new Harness();
        Item i=h.add(Repeat.WEEKLY);
        h.claim();
        h.badge.changes.put(i.id(),true);
        h.tasks.put(h.tasks.view().revision(),i.id(),new Input("changed",Kind.NONE,0,Repeat.ONCE));
        h.tasks.put(h.tasks.view().revision(),i.id(),i.input());
        assertEquals("synced",h.service.sync(null).status());
        assertEquals(i.id(),h.tasks.view().items().get(0).id());
        assertFalse(h.badge.rows.get(0).done());
    }

    @Test public void lost_local_meta_commit_keeps_exactly_one_successor() throws Exception {
        Harness h=new Harness();
        Item item=h.add(Repeat.DAILY);
        h.claim();
        h.badge.changes.put(item.id(),true);
        h.service=new PhoneTodoSync(h.tasks, h.sync::get, raw -> {
            if(PhoneTodoSync.decode(raw).flight()==null)throw new IOException("synthetic commit failure");
            h.sync.set(raw);
        },h.badge);
        assertThrows(IOException.class,()->h.service.sync(null));
        Item next=h.tasks.view().items().get(0);
        assertNotEquals(item.id(),next.id());
        h.reboot("2026-12-25T12:00:00Z");
        assertEquals("synced",h.service.sync(null).status());
        assertEquals(next,h.tasks.view().items().get(0));
        assertEquals(next.id(),h.badge.rows.get(0).id());
    }
}

