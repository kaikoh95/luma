package app.luma;

import static app.luma.Design.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewTreeObserver;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** The foreground activity owns consent. Only the visible native task strip can draw into a frame. */
final class TaskPreview {
    private static final String SHARE = "Share task previews";
    private static final String EXPLANATION = "Show the Luma task card and elapsed time in the chat that sent each task. "
            + "Commands, replies and other apps stay out of the image. This choice stays on for this pairing until you tap Stop.";
    private final Activity activity;
    private final Design d;
    private final ExecutorService sender = Executors.newSingleThreadExecutor();
    private final LinearLayout card;
    private final TextView status, title;
    private final LumaCharacter character;
    final LinearLayout band;
    private View offer;
    private Hub owner;
    private boolean enabled, running;
    private String job;
    private long started;
    private PinnedHttps.Cancellation pending;
    private final Runnable tick = this::update;
    private final Runnable reset = this::ready;
    private final ViewTreeObserver.OnPreDrawListener draw = this::capture;

    TaskPreview(Activity activity, Design d) {
        this.activity = activity;
        this.d = d;
        band = d.layout(true);
        band.setVisibility(View.GONE);
        band.setBackgroundColor(MINT);
        d.pad(band, 8, 3);
        card = d.layout(true);
        card.setBackgroundColor(MINT);
        d.pad(card, 2, 6);
        character = new LumaCharacter(activity);
        card.addView(character, new LinearLayout.LayoutParams(d.dp(42), d.dp(42)));
        LinearLayout labels = d.layout(false);
        status = d.label("", 13, TEAL, true);
        title = d.label("", 15, INK, true);
        title.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        d.add(labels, status, 0);
        d.add(labels, title, 1);
        d.inline(card, labels, 9, true);
        d.inline(band, card, 0, true);
        Button stop = d.button("Stop", RUST, WHITE, v -> disable());
        stop.setContentDescription("Stop sharing task previews");
        d.inline(band, stop, 8, false);
    }

    View offer() {
        LinearLayout panel = d.card();
        d.add(panel, d.label("Show phone tasks in chat?", 18, INK, true), 0);
        d.add(panel, d.label(EXPLANATION, 15, MUTED, false), 6);
        d.add(panel, d.button(SHARE, WHITE, TEAL, v -> accept(owner, true)), 12);
        d.add(panel, d.button("Not now", TEAL, SOFT, v -> accept(owner, false)), 6);
        panel.setVisibility(View.GONE);
        offer = panel;
        return panel;
    }

    void available(Hub current) {
        if (owner != current) stop();
        owner = current;
        if (owner != null && !enabled && owner.previewEnabled(activity)) enable();
        if (enabled) band.setVisibility(View.VISIBLE);
        if (offer != null) offer.setVisibility(owner != null && !owner.offeredPreview(activity) ? View.VISIBLE : View.GONE);
    }

    boolean sharing() { return enabled; }

    void choose() {
        if (enabled) { disable(); return; }
        Hub source = owner;
        new AlertDialog.Builder(activity).setTitle(SHARE + "?").setMessage(EXPLANATION)
            .setPositiveButton(SHARE, (dialog, which) -> accept(source, true))
            .setNegativeButton("Not now", (dialog, which) -> accept(source, false)).show();
    }

    private void accept(Hub source, boolean share) {
        if (owner == null || owner != source) return;
        owner.previewEnabled(activity, share);
        offer.setVisibility(View.GONE);
        if (share) enable();
    }

    private void enable() {
        enabled = true;
        ready();
        band.setVisibility(View.VISIBLE);
    }

    private void disable() {
        if (owner != null) owner.previewEnabled(activity, false);
        stop();
    }

    void begin(Hub source, JSONObject claim) {
        if (!enabled || source != owner || !Boolean.TRUE.equals(claim.opt("previewAllowed"))
                || !source.id.equals(claim.opt("target")) || !"running".equals(claim.opt("status"))
                || !ChatSession.valid(claim.optString("id"))) return;
        String action = Actions.title(claim.optString("action"));
        if (action == null) return;
        band.removeCallbacks(reset);
        if (pending != null) {
            pending.cancel();
            pending = null;
        }
        job = claim.optString("id");
        running = true;
        started = SystemClock.elapsedRealtime();
        title.setText(action);
        character.setBusy(true);
        update();
        // An Android handoff can pause the activity before its next draw.
        // Render the visible native card now if it already has a layout.
        if (card.isShown() && card.hasWindowFocus() && card.getWidth() > 0 && card.getHeight() > 0)
            capture();
    }

    private void update() {
        long seconds = (SystemClock.elapsedRealtime() - started) / 1000;
        status.setText("Sharing preview · " + seconds + "s");
        // Capture only after layout, including when a short task finishes before the first draw.
        if (pending == null && card.isShown()) {
            card.getViewTreeObserver().addOnPreDrawListener(draw);
            card.invalidate();
        }
        band.postDelayed(tick, owner.cloud() ? 1600 : 1050);
    }

    private boolean capture() {
        card.getViewTreeObserver().removeOnPreDrawListener(draw);
        if (!enabled || job == null || pending != null || !card.isShown() || !card.hasWindowFocus()
                || card.getWidth() < 1 || card.getHeight() < 1) return true;
        try {
            float scale = Math.min(1f, Math.min(384f / card.getWidth(), 320f / card.getHeight()));
            int w = Math.max(1, Math.round(scale * card.getWidth()));
            int h = Math.max(1, Math.round(scale * card.getHeight()));
            Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            canvas.scale(scale, scale);
            // No activity, dialog, workspace, task text or clipboard content is drawn.
            card.draw(canvas);
            PinnedHttps.Cancellation upload = pending = new PinnedHttps.Cancellation();
            Hub source = owner;
            String id = job;
            sender.execute(() -> send(source, id, bitmap, upload));
        } catch (RuntimeException unavailable) {
            pending = null;
            stop();
        }
        return true;
    }

    private void send(Hub source, String id, Bitmap bitmap, PinnedHttps.Cancellation upload) {
        try {
            ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
            for (int quality : new int[]{86, 65, 42}) {
                upload.check();
                jpeg.reset();
                if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality, jpeg) && jpeg.size() <= 15000) {
                    upload.check();
                    source.phoneFrame(id, jpeg.toByteArray(), upload);
                    return;
                }
            }
        } catch (Exception unavailable) {
            // A missing frame never retries or changes a device action.
        } finally {
            bitmap.recycle();
            activity.runOnUiThread(() -> { if (pending == upload) pending = null; });
        }
    }

    void finish() {
        if (!running) return;
        running = false;
        band.removeCallbacks(tick);
        character.setBusy(false);
        band.postDelayed(reset, 1200);
    }

    private void ready() {
        status.setText("Task previews on");
        title.setText("Waiting for a task");
    }

    void pause() {
        if (!enabled) return;
        // An already captured task card can complete its upload. Never capture in the background.
        running = false;
        band.removeCallbacks(tick);
        band.removeCallbacks(reset);
        if (card.getViewTreeObserver().isAlive()) card.getViewTreeObserver().removeOnPreDrawListener(draw);
        band.setVisibility(View.GONE);
        character.setBusy(false);
        ready();
    }

    private void stop() {
        if (!enabled) return;
        pause();
        enabled = false;
        if (pending != null) pending.cancel();
        pending = null;
        String id = job;
        Hub source = owner;
        job = null;
        if (id != null) sender.execute(() -> {
            try { source.phoneFrame(id, null, new PinnedHttps.Cancellation()); }
            catch (Exception unavailable) { /* The coordinator also expires the last frame. */ }
        });
    }

    void close() {
        stop();
        sender.shutdown();
    }
}
