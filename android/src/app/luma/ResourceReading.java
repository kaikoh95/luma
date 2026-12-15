package app.luma;

import java.util.HashMap;
import java.util.Map;

/** Count only supported measurements. A missing counter must not look like a full device. */
final class ResourceReading {
    final Map<String, Long> fields = new HashMap<>();

    ResourceReading(int cores) {
        if (cores > 0) fields.put("cores", (long)cores);
    }

    void capacity(String kind, long total, long available) {
        if (total <= 0 || total > 9007199254740991L) return;
        fields.put(kind + "TotalBytes", total);
        if (available >= 0 && available <= total) fields.put(kind + "AvailableBytes", available);
    }

    /** Shared across activity recreation. Never queue behind a slow request. */
    static final class Gate {
        private long next;
        private boolean running;

        synchronized boolean begin(long elapsedMillis) {
            if (running || elapsedMillis < next) return false;
            next = elapsedMillis + 10_000L;
            running = true;
            return true;
        }

        synchronized void finish() { running = false; }
    }
}
