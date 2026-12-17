package app.luma;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.net.Uri;
import android.widget.Toast;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Predicate;

/** Observe only an opted-in, focused phone, after the coordinator confirms history is enabled. */
final class ClipboardSync {
    private final Activity activity;
    private final Hub hub;
    private final ClipFiles files;
    private final ClipboardManager clipboard;
    private final Runnable refresh;
    private final Predicate<String> inHistory;
    private final ExecutorService sender = Executors.newSingleThreadExecutor();
    private final ClipboardManager.OnPrimaryClipChangedListener changed = this::inspect;
    private boolean active, listening;
    private PinnedHttps.Cancellation call;

    ClipboardSync(Activity activity, Hub hub, ClipFiles files, Runnable refresh, Predicate<String> inHistory) {
        this.activity = activity;
        this.hub = hub;
        this.files = files;
        this.refresh = refresh;
        this.inHistory = inHistory;
        clipboard = activity.getSystemService(ClipboardManager.class);
    }

    boolean enabled(boolean media) { return hub.copiedAfter(activity, media) > 0; }

    void choose(boolean media, boolean enable) {
        if (!enable && call != null) { call.cancel(); call = null; }
        hub.copiedAfter(activity, media, enable ? System.currentTimeMillis() : 0);
        focus();
    }

    void active(boolean available) {
        active = available;
        focus();
    }

    void close() { active(false); sender.shutdown(); }

    private boolean ready() {
        return active && clipboard != null && (enabled(false) || enabled(true)) && activity.hasWindowFocus() && !activity.isDestroyed()
                && !activity.isFinishing() && !activity.getSystemService(KeyguardManager.class).isKeyguardLocked();
    }

    void focus() {
        if (!ready()) {
            if (listening) try { clipboard.removePrimaryClipChangedListener(changed); }
            catch (RuntimeException denied) { /* Focus was withdrawn. */ }
            listening = false;
            if (call != null) call.cancel();
            call = null;
        } else if (!listening) {
            try { clipboard.addPrimaryClipChangedListener(changed); }
            catch (RuntimeException denied) { return; }
            listening = true;
            inspect();
        }
    }

    private boolean permitted(ClipDescription description) {
        return description != null && description.getMimeTypeCount() > 0
                && !"Luma".equals(String.valueOf(description.getLabel()))
                && (description.getExtras() == null
                    || !description.getExtras().getBoolean("android.content.extra.IS_SENSITIVE"));
    }

    private void inspect() {
        if (!ready() || call != null) return;
        try {
            ClipDescription description = clipboard.getPrimaryClipDescription();
            if (!permitted(description)) return;
            boolean media = !description.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN);
            if (!media && description.getMimeTypeCount() != 1) return;
            long time = description.getTimestamp();
            if (!CopyPolicy.fresh(time, hub.copiedAfter(activity, media), System.currentTimeMillis())) return;
            // A timestamp is the only local history. Never replay a clip after a lost acknowledgement.
            hub.copiedAfter(activity, media, time);
            ClipData clip = clipboard.getPrimaryClip();
            if (clip == null || clip.getItemCount() != 1 || clip.getDescription().getTimestamp() != time
                    || !permitted(clip.getDescription())) return;
            ClipData.Item item = clip.getItemAt(0);
            if (item.getIntent() != null || item.getHtmlText() != null || !ready()) return;
            Uri uri = item.getUri();
            if (media) {
                if (uri == null || item.getText() != null || !CopyPolicy.content(uri.getScheme(),
                        uri.getEncodedAuthority(), uri.getPath(), uri.getQuery(), uri.getFragment())) return;
            } else if (uri != null || item.getText() == null || item.getText().length() > 1800) return;
            String text = media ? null : item.getText().toString();
            if (!media && (!CopyPolicy.eligible(text) || inHistory.test(text))) return;
            PinnedHttps.Cancellation request = call = new PinnedHttps.Cancellation();
            sender.execute(() -> {
                boolean ok = false;
                try {
                    if (media) files.copied(hub, uri, request);
                    else hub.copiedText(text, request);
                    ok = true;
                }
                catch (Exception ignored) { /* Never automatically retry. */ }
                boolean sent = ok;
                activity.runOnUiThread(() -> {
                    if (call != request) return;
                    call = null;
                    if (!ready()) return;
                    if (sent) refresh.run();
                    else Toast.makeText(activity, media ? "Couldn’t sync this attachment. Use Choose file or media." :
                            "Couldn’t sync copied text. Use Paste to share it manually.", Toast.LENGTH_SHORT).show();
                    inspect();
                });
            });
        } catch (RuntimeException denied) { /* Android can withdraw clipboard focus at any point. */ }
    }
}
