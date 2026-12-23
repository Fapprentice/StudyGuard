package cn.folotoy.passport.studio;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Supplier;

/** Independent phone tasks. No pairing, LAN, PC, or firmware dependencies. */
public final class LocalTasks {
    public static final int CAPACITY = 6;
    public static final long MIN_DUE = 1577836800L, MAX_DUE = 4102444799L;

    public enum Kind { NONE, MAIN, SIDE }
    public enum Repeat { ONCE, DAILY, WEEKDAYS, WEEKLY }
    public static final class Changed extends IllegalStateException {
        Changed() { super("Task list changed"); }
    }

    public record Input(String title, Kind kind, long due, Repeat repeat) {
        public Input {
            if (title == null || !title.equals(title.trim()) || !title.matches("[ -~\\u4e00-\\u9fff]{1,16}"))
                throw new IllegalArgumentException("title");
            if (kind == null || repeat == null || !validDue(due) || (repeat != Repeat.ONCE && due == 0))
                throw new IllegalArgumentException("deadline/recurrence");
        }
    }
    public record Item(long id, long edited, Input input, boolean done, LocalDateTime wall, long lastCompletedDue) { }
    public record View(long revision, List<Item> items) {
        public View { items = Collections.unmodifiableList(new ArrayList<>(items)); }
    }
    record Occurrence(long due, LocalDateTime wall) { }

    @FunctionalInterface public interface Load { String read() throws IOException; }
    @FunctionalInterface public interface Save { void write(String value) throws IOException; }

    private final Load load;
    private final Save save;
    private final Clock clock;
    private final Supplier<ZoneId> zone;

    public LocalTasks(Load load, Save save) {
        this(load, save, Clock.systemUTC(), ZoneId::systemDefault);
    }
    LocalTasks(Load load, Save save, Clock clock, Supplier<ZoneId> zone) {
        this.load = load;
        this.save = save;
        this.clock = clock;
        this.zone = zone;
    }

    private static boolean validDue(long stamp) {
        return stamp == 0 || (stamp >= MIN_DUE && stamp <= MAX_DUE);
    }

    static Occurrence nextOccurrence(Repeat rule, LocalDateTime wall, long due, long now, ZoneId zone) {
        long after = Math.max(due, now);
        if (after >= MAX_DUE) return null;
        LocalDate day = wall.toLocalDate().plusDays(1);
        LocalDate today = Instant.ofEpochSecond(after).atZone(zone).toLocalDate();
        if (day.isBefore(today)) day = today;
        for (int i = 0; i < 9; ++i, day = day.plusDays(1)) {
            if (rule == Repeat.WEEKDAYS && day.getDayOfWeek().getValue() > 5) continue;
            if (rule == Repeat.WEEKLY && day.getDayOfWeek() != wall.getDayOfWeek()) continue;
            LocalDateTime local = day.atTime(wall.toLocalTime());
            // Resolve repeated hours to the first instant; shift nonexistent hours forward
            // by the transition gap but preserve the original intended time for later due dates.
            long dueNext = local.atZone(zone).toEpochSecond();
            if (dueNext > after) return dueNext <= MAX_DUE ? new Occurrence(dueNext, local) : null;
        }
        throw new IllegalStateException("No calendar occurrence");
    }

    public synchronized View view() throws IOException { return decode(load.read()); }

    public synchronized View put(long revision, long id, Input input) throws IOException {
        View old = requireRevision(revision);
        long seq = Math.addExact(old.revision(), 1);
        List<Item> items = new ArrayList<>(old.items());
        if (id == 0) {
            if (items.size() >= CAPACITY) throw new IllegalStateException("Task list full");
            items.add(new Item(seq, seq, input, false, wall(input), 0));
        } else {
            int index = index(items, id);
            Item prior = items.get(index);
            boolean series = input.repeat() != Repeat.ONCE;
            boolean sameDue = prior.input().due() == input.due();
            boolean reset = series && (prior.input().repeat() != input.repeat() || !sameDue);
            LocalDateTime wall = series && sameDue && prior.wall() != null ? prior.wall() : wall(input);
            items.set(index, new Item(id, seq, input, prior.done() && !reset, wall,
                    series ? prior.lastCompletedDue() : 0));
        }
        return commit(seq, items);
    }

    public synchronized View set(long revision, long id, boolean done) throws IOException {
        View old = requireRevision(revision);
        List<Item> items = new ArrayList<>(old.items());
        int index = index(items, id);
        Item prior = items.get(index);
        if (prior.done() == done) return old;
        long seq = Math.addExact(old.revision(), 1);
        items.set(index, apply(prior, done, seq));
        return commit(seq, items);
    }

    private Item apply(Item prior, boolean done, long seq) {
        Input input = prior.input();
        if (!done || input.repeat() == Repeat.ONCE)
            return new Item(prior.id(), seq, input, done, prior.wall(), prior.lastCompletedDue());
        Occurrence next = nextOccurrence(input.repeat(), prior.wall(), input.due(),
                clock.instant().getEpochSecond(), zone.get());
        return next == null ? new Item(prior.id(), seq, input, true, prior.wall(), input.due()) :
            new Item(seq, seq, new Input(input.title(), input.kind(), next.due(), input.repeat()),
                     false, next.wall(), input.due());
    }

    /** Merge only accepted, authenticated changes; persisted edit stamps prevent replays. */
    synchronized View merge(Map<Long, Long> uploaded, Map<Long, Boolean> accepted) throws IOException {
        View old = view();
        List<Item> items = new ArrayList<>(old.items());
        long seq = old.revision();
        for (int index = 0; index < items.size(); ++index) {
            Item r = items.get(index);
            Boolean done = accepted.get(r.id());
            if (done == null || done == r.done() || !Objects.equals(uploaded.get(r.id()), r.edited())) continue;
            seq = Math.addExact(seq, 1);
            items.set(index, apply(r, done, seq));
        }
        return seq == old.revision() ? old : commit(seq, items);
    }

    public synchronized View delete(long revision, long id) throws IOException {
        View old = requireRevision(revision);
        List<Item> items = new ArrayList<>(old.items());
        items.remove(index(items, id));
        return commit(Math.addExact(revision, 1), items);
    }

    private View requireRevision(long revision) throws IOException {
        View old = view();
        if (revision != old.revision()) throw new Changed();
        return old;
    }

    private static int index(List<Item> items, long id) {
        for (int i = 0; i < items.size(); ++i) if (items.get(i).id() == id) return i;
        throw new Changed();
    }

    private LocalDateTime wall(Input input) {
        return input.repeat() == Repeat.ONCE ? null : LocalDateTime.ofInstant(
                Instant.ofEpochSecond(input.due()), zone.get());
    }

    private View commit(long seq, List<Item> items) throws IOException {
        View view = new View(seq, items);
        save.write(encode(view));
        return view;
    }

    // A private bounded store format, not firmware JSON and never exported.
    static String encode(View view) throws IOException {
        ByteArrayOutputStream blob = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(blob)) {
            out.writeInt(2);
            out.writeLong(view.revision());
            out.writeByte(view.items().size());
            for (Item item : view.items()) {
                Input x = item.input();
                out.writeLong(item.id());
                out.writeLong(item.edited());
                out.writeUTF(x.title());
                out.writeUTF(x.kind().name());
                out.writeLong(x.due());
                out.writeUTF(x.repeat().name());
                out.writeBoolean(item.done());
                out.writeUTF(Objects.toString(item.wall(), ""));
                out.writeLong(item.lastCompletedDue());
            }
        }
        return Base64.getEncoder().encodeToString(blob.toByteArray());
    }

    static View decode(String raw) throws IOException {
        if (raw == null) return new View(0, Collections.emptyList());
        if (raw.length() > 2048) throw new IOException("Task store size");
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(Base64.getDecoder().decode(raw)))) {
            int version = in.readInt();
            if (version != 1 && version != 2) throw new IOException("Task format");
            long rev = in.readLong();
            int count = in.readUnsignedByte();
            if (rev < count || count > CAPACITY) throw new IOException("Task list size");
            List<Item> items = new ArrayList<>(count);
            Set<Long> ids = new HashSet<>();
            for (int i = 0; i < count; ++i) {
                long id = in.readLong();
                long edited = version == 2 ? in.readLong() : rev;
                Input input = new Input(in.readUTF(), Kind.valueOf(in.readUTF()), in.readLong(),
                        Repeat.valueOf(in.readUTF()));
                int status = in.readUnsignedByte();
                String field = in.readUTF();
                LocalDateTime wall = field.isEmpty() ? null : LocalDateTime.parse(field);
                long receipt = in.readLong();
                if (id <= 0 || id > edited || edited > rev || !ids.add(id) || status > 1 || !validDue(receipt)
                        || (input.repeat() == Repeat.ONCE ? wall != null || receipt != 0 :
                        wall == null || Math.abs(wall.toLocalDate().toEpochDay()
                          - Instant.ofEpochSecond(input.due()).atZone(ZoneId.of("UTC")).toLocalDate().toEpochDay()) > 2))
                    throw new IOException("Task record");
                items.add(new Item(id, edited, input, status == 1, wall, receipt));
            }
            if (in.read() != -1) throw new IOException("Unexpected task data");
            return new View(rev, items);
        } catch (IllegalArgumentException | java.time.DateTimeException e) {
            throw new IOException("Invalid task store", e);
        }
    }
}

