package cn.folotoy.passport.studio;

import static cn.folotoy.passport.studio.LocalTasks.*;
import java.io.*;
import java.util.*;
import java.util.Base64;

/** Manual synchronization, bound separately from the local to-do list.
 *  No signed ownership proof survives a badge reboot; rev=0 requires fresh confirmation.
 */
final class PhoneTodoSync {
    record Peer(String did, String binding) {
        Peer {
            if (did == null || !did.matches("[0-9a-f]{12}") || binding == null ||
                    !binding.matches("[0-9a-f]{64}"))
                throw new IllegalArgumentException("paired identity");
        }
    }
    record Snapshot(int rev, Map<Long,Boolean> changes) {}
    record Row(long id, long edited, String title, Kind kind, long due, boolean done) {}
    record Flight(int rev, Snapshot base, List<Row> rows, Map<Long,Boolean> accepted) {}
    record Track(Peer peer, int rev, int issued, Map<Long,Long> uploaded, Flight flight) {}
    record Result(String status, Peer claim) {}
    interface Wire {
        Peer peer() throws Exception;
        Snapshot pull(Peer peer) throws Exception;
        void push(Peer peer, Flight flight) throws Exception;
    }
    static final class Refused extends IOException {
        final String status;
        Refused(String status) { this.status=status; }
    }
    private static final Object LOCK = new Object();
    private final LocalTasks tasks;
    private final LocalTasks.Load load;
    private final LocalTasks.Save save;
    private final Wire wire;

    PhoneTodoSync(LocalTasks tasks, LocalTasks.Load load, LocalTasks.Save save, Wire wire) {
        this.tasks=tasks; this.load=load; this.save=save; this.wire=wire;
    }

    void forget() throws IOException {
        synchronized (LOCK) { save.write(null); }
    }

    Result sync(Peer confirmed) throws Exception {
        synchronized (LOCK) { return run(confirmed); }
    }

    private Result run(Peer confirmed) throws Exception {
        Track track=decode(load.read());
        Peer peer=wire.peer();
        if (track != null && !track.peer().equals(peer)) return result("different_binding");
        if (confirmed != null && !peer.equals(confirmed)) return result("different_binding");
        Snapshot pull=wire.pull(peer);
        if (pull.rev() == 0) {
            if (!pull.changes().isEmpty()) return result("conflict");
            if (confirmed == null) return new Result("claim", peer);
            track=new Track(peer,0,track==null?0:track.issued(),Collections.emptyMap(),null);
        } else if (track == null) {
            return result("occupied");
        } else if (confirmed != null) {
            // The confirmed action authorized an empty badge only.
            return result("conflict");
        }
        for (int i=0;i<2;++i) {
            // Complete the previous local commit only after a signed reread of the exact revision.
            if (track.flight()!=null && pull.rev()==track.flight().rev()) track=accept(track);
            if (pull.rev()!=track.rev()) return result("conflict");

            LocalTasks.View view=tasks.view();
            if (pull.rev()>0 && pull.changes().isEmpty() && stamps(view).equals(track.uploaded()) && track.flight()==null)
                return result("synced");

            Flight flight=track.flight();
            if (flight==null || flight.base().rev()!=pull.rev() ||
                !new ArrayList<>(flight.base().changes().entrySet()).equals(new ArrayList<>(pull.changes().entrySet()))) {
                int rev=Math.addExact(Math.max(track.issued(),pull.rev()),1);
                List<Row> rows=new ArrayList<>();
                Map<Long,Boolean> accepted=new LinkedHashMap<>();
                for (Item item:view.items()) {
                    if (item.id()>Integer.MAX_VALUE) return result("limit");
                    Boolean change=pull.changes().get(item.id());
                    boolean accept=change!=null && Objects.equals(track.uploaded().get(item.id()),item.edited());
                    if (accept) accepted.put(item.id(),change);
                    Input input=item.input();
                    rows.add(new Row(item.id(),item.edited(),input.title(),input.kind(),input.due(),accept?change:item.done()));
                }
                flight=new Flight(rev,pull,rows,accepted);
                track=new Track(peer,track.rev(),rev,track.uploaded(),flight);
                persist(track);  // never issue an unrecorded CAS
            }
            wire.push(peer,flight);
            track=accept(track);  // Wire returns only after the signed ACK was verified.
            if (stamps(tasks.view()).equals(track.uploaded())) return result("synced");
            if (i==0) pull=wire.pull(peer);
        }
        return result("pending");
    }

    private Track accept(Track prior) throws IOException {
        Flight f=prior.flight();
        Map<Long,Long> next=new LinkedHashMap<>();
        for (Row r:f.rows()) next.put(r.id(),r.edited());
        // If the app dies after the merge but before metadata commit, the edited stamp
        // prevents replay (including repeating an already-advanced recurring occurrence).
        tasks.merge(prior.uploaded(), f.accepted());
        Track after=new Track(prior.peer(),f.rev(),prior.issued(),next,null);
        persist(after);
        return after;
    }

    private void persist(Track t) throws IOException { save.write(encode(t)); }
    private static Result result(String status) { return new Result(status,null); }
    private static Map<Long,Long> stamps(LocalTasks.View view) {
        Map<Long,Long> result=new LinkedHashMap<>();
        for (Item row:view.items()) result.put(row.id(),row.edited());
        return result;
    }

    private static void writeMap(DataOutputStream out, Map<Long,Boolean> changes) throws IOException {
        out.writeByte(changes.size());
        for (var entry:changes.entrySet()) {
            out.writeLong(entry.getKey()); out.writeBoolean(entry.getValue());
        }
    }
    private static int count(DataInputStream in) throws IOException {
        int n=in.readUnsignedByte();
        if(n>CAPACITY)throw new IOException("oversized queue");
        return n;
    }
    private static long id(DataInputStream in) throws IOException {
        long id=in.readLong();
        if(id<1||id>Integer.MAX_VALUE)throw new IOException("invalid badge row id");
        return id;
    }
    private static boolean bool(DataInputStream in) throws IOException {
        int bit=in.readUnsignedByte();
        if(bit>1) throw new IOException("invalid bool");
        return bit!=0;
    }
    private static Map<Long,Boolean> readMap(DataInputStream in) throws IOException {
        int n=count(in);
        Map<Long,Boolean> result=new LinkedHashMap<>();
        for(int i=0;i<n;i++) if(result.put(id(in),bool(in))!=null)throw new IOException("duplicate change");
        return result;
    }
    static String encode(Track t) throws IOException {
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        try(DataOutputStream out=new DataOutputStream(bytes)) {
            out.writeInt(1);
            out.writeUTF(t.peer().did());out.writeUTF(t.peer().binding());
            out.writeInt(t.rev());out.writeInt(t.issued());
            out.writeByte(t.uploaded().size());
            for(var entry:t.uploaded().entrySet()) {
                out.writeLong(entry.getKey());out.writeLong(entry.getValue());
            }
            out.writeBoolean(t.flight()!=null);
            if(t.flight()!=null){
                Flight f=t.flight();
                out.writeInt(f.rev());out.writeInt(f.base().rev());writeMap(out,f.base().changes());
                writeMap(out,f.accepted());out.writeByte(f.rows().size());
                for(Row row:f.rows()){
                    out.writeLong(row.id());out.writeLong(row.edited());out.writeUTF(row.title());
                    out.writeUTF(row.kind().name());out.writeLong(row.due());out.writeBoolean(row.done());
                }
            }
        }
        return Base64.getEncoder().encodeToString(bytes.toByteArray());
    }
    static Track decode(String raw) throws IOException {
        if(raw==null)return null;
        if(raw.length()>4096)throw new IOException("sync state size");
        try(DataInputStream in=new DataInputStream(new ByteArrayInputStream(Base64.getDecoder().decode(raw)))) {
            if(in.readInt()!=1)throw new IOException("sync format");
            Peer peer=new Peer(in.readUTF(),in.readUTF());
            int rev=in.readInt(),issued=in.readInt(),n=count(in);
            if(rev<0||issued<rev||(rev==0&&n!=0))throw new IOException("sync revision");
            Map<Long,Long> uploaded=new LinkedHashMap<>();
            for(int i=0;i<n;i++) {
                long id=id(in),edited=in.readLong();
                if(edited<id||uploaded.put(id,edited)!=null)throw new IOException("sync edit");
            }
            Flight flight=null;
            if(bool(in)){
                int pending=in.readInt(),base=in.readInt();
                Map<Long,Boolean> changes=readMap(in), accepted=readMap(in);
                if(pending<=rev||pending!=issued||base!=rev||!changes.entrySet().containsAll(accepted.entrySet())||
                    !uploaded.keySet().containsAll(accepted.keySet())||(base==0&&!changes.isEmpty()))
                    throw new IOException("sync flight");
                int rows=count(in);
                List<Row> payload=new ArrayList<>();
                Set<Long> ids=new HashSet<>();
                for(int i=0;i<rows;i++){
                    long id=id(in),edited=in.readLong();
                    Input item=new Input(in.readUTF(),Kind.valueOf(in.readUTF()),in.readLong(),Repeat.ONCE);
                    boolean done=bool(in);
                    if(edited<id||!ids.add(id)||(accepted.containsKey(id)&&
                       (!Objects.equals(uploaded.get(id),edited)||accepted.get(id)!=done)))
                        throw new IOException("sync rows");
                    payload.add(new Row(id,edited,item.title(),item.kind(),item.due(),done));
                }
                if(!ids.containsAll(accepted.keySet()))throw new IOException("sync flags");
                flight=new Flight(pending,new Snapshot(base,changes),payload,accepted);
            } else if(rev==0)throw new IOException("sync ownership");
            if(in.read()!=-1)throw new IOException("trailing sync bytes");
            return new Track(peer,rev,issued,uploaded,flight);
        }catch(IllegalArgumentException e){throw new IOException("invalid sync state",e);}
    }
}

