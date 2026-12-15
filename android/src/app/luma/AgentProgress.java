package app.luma;

import java.time.Instant;
import java.util.Map;
import java.util.regex.Pattern;

/** One foreground turn. Retain only the newest public stage, never a partial reply. */
final class AgentProgress {
    private static final Pattern CONTROL = Pattern.compile("[\\p{C}]");
    final String chat, turn;
    private long floor, cursor, started = -1, attempts = -1;
    private String label = "", target = "";
    private boolean ended, pause;

    AgentProgress(String chat, String turn) {
        if (!ChatSession.valid(chat) || !ChatSession.valid(turn)) throw new IllegalArgumentException();
        this.chat = chat;
        this.turn = turn;
    }

    static boolean running(String state) { return "running".equals(state) || "queued".equals(state); }
    static long sequence(Object value) {
        if (!(value instanceof Integer || value instanceof Long)) return -1;
        long n = ((Number)value).longValue();
        return n >= 0 && n <= 9007199254740991L ? n : -1;
    }

    boolean matches(String selected, String expected) { return chat.equals(selected) && turn.equals(expected); }
    boolean ended() { return ended; }
    void observePause(Object value) { pause = Boolean.TRUE.equals(value); }
    boolean pausable(Object serial, Object permission) {
        return !ended && (cursor >= floor && cursor > sequence(serial) ? pause : Boolean.TRUE.equals(permission));
    }
    String label() { return cursor < floor ? "" : label; }
    String target() { return cursor < floor ? "" : target; }
    void observeCount(Object count) { attempts = Math.max(attempts, sequence(count)); }

    static String steps(Object count, AgentProgress live, int available) {
        long total = Math.max(sequence(count), live == null ? -1 : live.attempts);
        int shown = Math.min(3, available);
        if (total < available) return available > shown ? "Latest 3 available steps" : "";
        String label = ChatSession.count(total) + (total == 1 ? " tool step" : " tool steps");
        if (total == shown) return label;
        if (shown == 0) return label + " · Details unavailable";
        return "Showing " + shown + " of " + label;
    }

    static String checks(Object total, Object verified) {
        long n = sequence(total), done = sequence(verified);
        if (n < 1 || done < 0 || done > n) return "";
        return ChatSession.count(done) + " of " + ChatSession.count(n) + (n == 1 ? " check verified" : " checks verified");
    }

    static String totalTime(Object elapsedMs) {
        long ms = sequence(elapsedMs);
        return ms < 0 ? "" : AgentUsage.duration(ms) + " total";
    }

    void observe(long serial, String startedAt) {
        floor = Math.max(floor, serial);
        if (started == -1 && startedAt != null && !startedAt.isEmpty()) {
            try { started = Instant.parse(startedAt).toEpochMilli(); }
            catch (RuntimeException invalid) { /* Elapsed time is optional. */ }
        }
    }

    String elapsed(long now) {
        if (started < 0 || started > now) return "";
        long minutes = (now - started) / 60000;
        return (minutes == 0 ? "<1" : ChatSession.count(minutes)) + " min elapsed";
    }

    Map<String,Object> request() {
        Map<String,Object> data = ChatSession.task(chat, turn, false);
        data.put("op", "watch");
        data.put("after", cursor);
        return data;
    }

    static final class Stage {
        final long seq;
        final String text, target;

        Stage(Object seq, Object kind, Object text, Object state, Object target) {
            this.seq = sequence(seq);
            if (this.seq < 0 || !("tool".equals(kind) || "progress".equals(kind) ||
                    "job".equals(kind) || "terminal".equals(kind)) || !(state instanceof String) ||
                    !(text instanceof String) || ((String)text).trim().isEmpty() || ((String)text).length() > 220 ||
                    CONTROL.matcher((String)text).find() || (target != null && !"mac".equals(target) &&
                    (!(target instanceof String) || !ChatSession.valid((String)target)))) throw new IllegalArgumentException();
            this.text = (String)text;
            this.target = target == null ? "" : (String)target;
        }
    }

    // Regular state and the held read can overtake one another. Neither an
    // old packet nor an empty heartbeat may replace the latest stage.
    boolean accept(String selected, String expected, String phase, Object live, Object serial,
                   Object next, Object done, String startedAt, Stage[] events) {
        long value = sequence(next);
        if (!matches(selected, expected) || !Boolean.TRUE.equals(live) || value < 0 || sequence(serial) != value ||
                !Boolean.valueOf(!running(phase)).equals(done) || events.length > 128 ||
                !(running(phase) || phase.matches("complete|review|stopped|failed|waiting"))) throw new IllegalArgumentException();
        long prior = -1;
        for (Stage item : events) {
            if (item.seq <= prior || item.seq > value) throw new IllegalArgumentException();
            prior = item.seq;
        }
        if (ended || value < floor || (value == cursor && running(phase))) return false;
        if (value > cursor && prior != value) throw new IllegalArgumentException();
        if (events.length > 0) {
            Stage last = events[events.length - 1];
            label = last.text;
            target = last.target;
        }
        observe(value, startedAt);
        cursor = value;
        ended = !running(phase);
        return true;
    }
}
