package app.luma;

import android.app.ActivityManager;
import android.content.Context;
import android.os.StatFs;
import android.os.SystemClock;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Send readings only after this pairing completed an authenticated foreground refresh. */
final class ResourceReporter {
    private static final ExecutorService NETWORK = Executors.newSingleThreadExecutor();
    private static final ResourceReading.Gate GATE = new ResourceReading.Gate();
    private volatile Hub current;

    void pause() { current = null; }

    private JSONObject read(Context app, Hub hub) throws Exception {
        ResourceReading reading = new ResourceReading(Runtime.getRuntime().availableProcessors());
        try {
            ActivityManager manager = app.getSystemService(ActivityManager.class);
            if (manager != null) {
                ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
                manager.getMemoryInfo(info);
                reading.capacity("memory", info.totalMem, info.availMem);
            }
        } catch (RuntimeException unavailable) { /* Report other counters independently. */ }
        try {
            StatFs volume = new StatFs(app.getFilesDir().getAbsolutePath());
            reading.capacity("disk", volume.getTotalBytes(), volume.getAvailableBytes());
        } catch (RuntimeException unavailable) { /* The app volume may be unavailable. */ }
        if (reading.fields.isEmpty()) return null;
        JSONObject report = new JSONObject(reading.fields);
        Actions.discover(app, report);
        if (hub.autoRun(app)) report.put("autoRun", true);
        return current == hub ? report : null;
    }

    // Called from the state worker. Cloud clients use a single encrypted exchange.
    JSONObject forState(Context app, Hub hub) {
        if (!hub.cloud() || current != hub || !GATE.begin(SystemClock.elapsedRealtime())) return null;
        try { return read(app, hub); }
        catch (Exception ignored) { return null; }
        finally { GATE.finish(); }
    }

    void update(Context app, Hub hub) {
        current = hub;
        if (hub.cloud() || !GATE.begin(SystemClock.elapsedRealtime())) return;
        NETWORK.execute(() -> {
            try {
                if (hub != current) return;
                JSONObject report = read(app, hub);
                if (report != null) hub.reportResources(report);
            } catch (Exception ignored) {
                // Optional reporting must never delay a request or end a session.
            } finally {
                GATE.finish();
            }
        });
    }
}
