package app.luma;

import android.os.Handler;
import android.os.SystemClock;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

/** The UI thread owns the reader. A long poll never shares the action queue. */
final class ProgressWatch {
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    private final Handler ui;
    private final Consumer<AgentProgress> publish;
    private final Runnable finished;
    private final Runnable next = this::read;
    private Hub source;
    private AgentProgress current;
    private PinnedHttps.Cancellation pending;
    private boolean denied;
    private int failures;

    ProgressWatch(Handler ui, Consumer<AgentProgress> publish, Runnable finished) {
        this.ui = ui;
        this.publish = publish;
        this.finished = finished;
    }

    void follow(Hub hub, JSONObject row) {
        JSONObject agent = row == null ? null : row.optJSONObject("agent");
        long serial = agent == null ? -1 : AgentProgress.sequence(agent.opt("serial"));
        if (hub == null || serial < 0 || !Boolean.TRUE.equals(agent.opt("live")) ||
                !AgentProgress.running(row.optString("state")) || !ChatSession.valid(row.optString("chatId")) ||
                !ChatSession.valid(row.optString("turnId"))) {
            stop();
            return;
        }
        String chat = row.optString("chatId"), turn = row.optString("turnId");
        if (hub != source || current == null || !current.matches(chat, turn)) {
            stop();
            source = hub;
            current = new AgentProgress(chat, turn);
            ui.post(next);
        }
        current.observe(serial, agent.optString("startedAt"));
        current.observeCount(agent.opt("stepCount"));
        if (!denied) publish.accept(current);
    }

    void stop() {
        if (current == null) return;
        ui.removeCallbacks(next);
        if (pending != null) pending.cancel();
        pending = null;
        source = null;
        current = null;
        failures = 0;
        denied = false;
        publish.accept(null);
    }

    void close() { stop(); reader.shutdownNow(); }
    boolean active() { return current != null && !denied && !current.ended(); }

    private void read() {
        if (current == null || pending != null || denied || current.ended()) return;
        Hub hub = source;
        PinnedHttps.Cancellation call = pending = new PinnedHttps.Cancellation();
        JSONObject data = new JSONObject(current.request());
        long at = SystemClock.elapsedRealtime();
        reader.execute(() -> {
            try {
                JSONObject response = hub.watch(data, call);
                ui.post(() -> receive(call, at, response, null));
            } catch (Exception failed) {
                ui.post(() -> receive(call, at, null, failed));
            }
        });
    }

    private void receive(PinnedHttps.Cancellation call, long at, JSONObject packet, Exception failure) {
        if (pending != call) return; // A background transition, new pairing or chat superseded this read.
        pending = null;
        long wait = 0;
        try {
            if (failure != null) throw failure;
            JSONObject row = packet.getJSONObject("session"), agent = row.getJSONObject("agent");
            JSONArray events = packet.getJSONArray("events");
            if (events.length() > 128) throw new IllegalArgumentException();
            AgentProgress.Stage[] stages = new AgentProgress.Stage[events.length()];
            for (int i = 0; i < stages.length; i++) {
                JSONObject event = events.getJSONObject(i);
                stages[i] = new AgentProgress.Stage(event.get("seq"), event.get("kind"), event.get("text"),
                        event.get("state"), event.opt("target"));
            }
            boolean changed = current.accept(row.getString("chatId"), row.getString("turnId"), row.getString("state"),
                    agent.get("live"), agent.get("serial"), packet.get("cursor"), packet.get("ended"),
                    agent.optString("startedAt"), stages);
            failures = 0;
            if (changed) {
                current.observeCount(agent.opt("stepCount"));
                current.observePause(agent.opt("canPause"));
                publish.accept(current);
            }
            if (current.ended()) {
                finished.run(); // Only an exact status read can deliver a reply.
                return;
            }
        } catch (Exception error) {
            int status = error instanceof Hub.Error ? ((Hub.Error)error).status : 0;
            if (status == 400 || status == 401 || status == 403 || status == 404 || status == 410) {
                denied = true;
                publish.accept(null); // Normal state sync owns pairing invalidation.
                return;
            }
            wait = status == 429 ? 15000 : Math.min(12000, 1000L << Math.min(4, failures++));
        }
        // Leave headroom for regular sync, receipts and controls during rapid steps.
        long interval = source.cloud() ? 1600 : 850;
        ui.postDelayed(next, Math.max(wait, interval - (SystemClock.elapsedRealtime() - at)));
    }
}
