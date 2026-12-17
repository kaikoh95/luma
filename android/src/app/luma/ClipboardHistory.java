package app.luma;

import static app.luma.Design.*;
import android.app.Activity;
import android.app.AlertDialog;
import android.text.InputType;
import android.view.WindowManager;
import android.text.Editable;
import android.text.TextWatcher;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.function.Function;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

/** History access, automatic text and automatic attachments each require a separate opt-in. */
final class ClipboardHistory {
    interface Send { void request(String key, Object value, Runnable onSuccess); }
    private final Activity activity;
    private final Design d;
    private final Send send;
    private final ClipFiles files;
    private final ClipboardSync copies;
    private final boolean direct;
    private boolean supported, media;
    private int retention;
    private TextView activityLabel;
    private final Consumer<String> write;
    private final Function<String, String> deviceName;
    private boolean enabled;
    private JSONArray clips = new JSONArray();
    private String displayed;
    private AlertDialog dialog;
    private LinearLayout content, history;
    private int limit = 12;
    private boolean quick;
    private String query = "", filter = "all";
    final Button entry;

    ClipboardHistory(Activity activity, Design style, Hub hub, Runnable refresh, Send send,
                     Function<String, String> name, Consumer<String> write, ClipFiles.Worker worker) {
        this.activity = activity;
        d = style;
        this.send = send;
        this.write = write;
        files = new ClipFiles(activity, worker);
        direct = supported = media = !hub.cloud();
        copies = new ClipboardSync(activity, hub, files, refresh, this::inHistory);
        deviceName = name;
        entry = d.button("Clipboard", INK, SOFT, v -> open());
    }

    private boolean inHistory(String text) {
        for (int i = 0; i < clips.length(); i++) {
            JSONObject item = clips.optJSONObject(i);
            if (item != null && text.equals(item.opt("text"))) return true;
        }
        return false;
    }

    void update(JSONObject state, boolean active) {
        boolean available = direct || Boolean.TRUE.equals(state.opt("clipSyncV1"));
        boolean next = available && Boolean.TRUE.equals(state.opt("clipSync"));
        JSONArray data = state.optJSONArray("clips");
        clips = next && data != null ? data : new JSONArray();
        entry.setText(next && clips.length() > 0 ? "Clipboard · " + clips.length() : "Clipboard");
        entry.setContentDescription("Shared clipboard. " + (next ? clips.length() + " items" : "Off"));
        boolean attachments = direct || Boolean.TRUE.equals(state.opt("clipFilesV1"));
        boolean changed = next != enabled || supported != available || media != attachments;
        supported = available;
        media = attachments;
        retention = state.optInt("clipRetentionDays", -1);
        if (!next || (!media && copies.enabled(true))) copies.active(false);
        if (!next && copies.enabled(false)) copies.choose(false, false);
        if ((!next || !media) && copies.enabled(true)) copies.choose(true, false);
        copies.active(active && next);
        if (enabled && !next) { files.close(); ClipProvider.clear(activity); }
        enabled = next;
        if (dialog != null && dialog.isShowing()) {
            if (changed) panel();
            else if (enabled) renderClips();
        }
    }

    void pause() { copies.active(false); }
    void focus() { copies.focus(); }

    void setBusy(boolean active) {
        if (activityLabel != null)
            activityLabel.setVisibility(active ? android.view.View.VISIBLE : android.view.View.GONE);
    }

    void documentResult(int request, int result, android.content.Intent data) {
        if (enabled && media) files.result(request, result, data);
    }

    void dismiss() {
        files.close();
        if (dialog != null) dialog.dismiss();
    }

    void close() {
        copies.close();
        dismiss();
        clips = new JSONArray();
        enabled = false;
    }

    void open() { open(false); }
    void openQuick() { open(true); }

    private void open(boolean compact) {
        if (dialog != null && dialog.isShowing()) return;
        quick = compact;
        query = "";
        filter = "all";
        ScrollView scroll = new ScrollView(activity);
        content = d.layout(false);
        d.pad(content, 20, 12);
        scroll.addView(content);
        dialog = new AlertDialog.Builder(activity).setTitle(quick ? "Clipboard history" : "Shared clipboard")
            .setView(scroll).setPositiveButton("Close", null).create();
        dialog.setOnDismissListener(x -> {
            if (x == dialog) { history = content = null; dialog = null; displayed = null; }
        });
        panel();
        dialog.show();
        // The initial consent panel has no text field. Its replacement needs the keyboard.
        if (dialog.getWindow() != null) {
            dialog.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM);
            if (quick) dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        }
    }

    private void syncOption(boolean attachments) {
        String title = attachments ? "Sync copied images and files" : "Sync copied text";
        String items = attachments ? "newly copied files and images up to 32 MiB with Android access" : "new plain text";
        Button toggle = d.button("", TEAL, MINT, null);
        Runnable label = () -> toggle.setText(title + " · " + (copies.enabled(attachments) ? "On" : "Off"));
        label.run();
        toggle.setOnClickListener(v -> {
            if (copies.enabled(attachments)) { copies.choose(attachments, false); label.run(); return; }
            new AlertDialog.Builder(activity).setTitle(title + "?")
                .setMessage("When Luma has focus, including when you return from another app, Luma shares " +
                    items + " with your enabled devices. Luma skips items marked sensitive, but private content can still be shared. You can turn this off here.")
                .setPositiveButton("Turn on", (dialog, which) -> {
                    if (enabled && toggle.isAttachedToWindow()) { copies.choose(attachments, true); label.run(); }
                }).setNegativeButton("Not now", null).show();
        });
        d.add(content, toggle, 10);
    }

    private void panel() {
        content.removeAllViews();
        activityLabel = d.label("Working…", 14, TEAL, true);
        d.add(content, activityLabel, 4);
        setBusy(false);
        displayed = null;
        limit = 12;
        if (quick) {
            d.add(content, d.button("Open full Clipboard", TEAL, MINT, v -> {
                dismiss();
                open();
            }), 5);
            if (!enabled) {
                d.add(content, d.label("Enable shared history in Clipboard to see your clips.", 15, MUTED, false), 10);
                return;
            }
            EditText search = d.field("Search clipboard history", 1800);
            search.setSingleLine(true);
            search.setText(query);
            d.add(content, search, 8);
            android.widget.HorizontalScrollView scroller = new android.widget.HorizontalScrollView(activity);
            scroller.setHorizontalScrollBarEnabled(false);
            LinearLayout filters = d.layout(true);
            String[] kinds = {"all", "text", "image", "audio", "video", "file"};
            String[] names = {"All", "Text", "Images", "Audio", "Video", "Files"};
            for (int i = 0; i < kinds.length; i++) {
                String kind = kinds[i];
                Button choice = d.button(names[i], TEAL, filter.equals(kind) ? MINT : SOFT, v -> {
                    filter = kind;
                    limit = 12;
                    for (int index = 0; index < kinds.length; index++) {
                        android.view.View child = filters.getChildAt(index);
                        boolean selected = filter.equals(kinds[index]);
                        child.setSelected(selected);
                        child.setBackground(d.shape(selected ? MINT : SOFT, 12, false));
                    }
                    renderClips();
                });
                choice.setSelected(filter.equals(kind));
                d.inline(filters, choice, i == 0 ? 0 : 5, false);
            }
            scroller.addView(filters);
            d.add(content, scroller, 8);
            search.addTextChangedListener(new TextWatcher() {
                public void beforeTextChanged(CharSequence value, int start, int removed, int added) {}
                public void onTextChanged(CharSequence value, int start, int before, int added) {
                    query = value.toString();
                    limit = 12;
                    renderClips();
                }
                public void afterTextChanged(Editable value) {}
            });
            history = d.layout(false);
            d.add(content, history, 10);
            renderClips();
            return;
        }
        if (!supported) {
            d.add(content, d.label("Update your coordinator to share clipboard text over Luma sync.", 15, MUTED, false), 4);
            return;
        }
        String keep = retention == 0 ? "History stays until deleted." :
                retention > 0 ? "Your account keeps history for up to " + retention + " days." :
                "Your coordinator controls how long history is kept.";
        if (!enabled) {
            d.add(content, d.label(media ? "Share text and files" : "Share text", 18, INK, true), 4);
            d.add(content, d.label("Only enabled devices on your account see this history. " + keep +
                    " Syncing copied items is a separate choice.", 15, MUTED, false), 10);
            d.add(content, d.button("Enable on this phone", WHITE, TEAL,
                    v -> send.request("enabled", true, () -> {})), 19);
            return;
        }
        d.add(content, d.label(keep + " Keep passwords and private codes out of history.", 14, MUTED, false), 0);
        syncOption(false);
        if (media) syncOption(true);
        EditText input = d.field("Paste or type text", 1800);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setBackground(d.shape(PAPER, 14, true));
        d.pad(input, 12, 10);
        d.add(content, input, 14);
        TextView count = d.label("0 / 1,800", 12, MUTED, false);
        count.setGravity(android.view.Gravity.END);
        d.add(content, count, 3);
        input.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence value, int start, int removed, int added) {}
            public void onTextChanged(CharSequence value, int start, int removed, int added) {}
            public void afterTextChanged(Editable value) {
                count.setText(value.length() + " / 1,800");
                count.setTextColor(value.length() == 1800 ? RUST : MUTED);
            }
        });
        LinearLayout row = d.layout(true);
        d.inline(row, d.button("Paste", INK, SOFT, v -> files.paste(input, media)), 0, true);
        d.inline(row, d.button("Share", WHITE, TEAL, v -> {
            String text = input.getText().toString();
            if (text.trim().isEmpty()) { input.setError("Enter text to share."); return; }
            if (text.contains("luma://pair")) { input.setError("Keep your pairing link private."); return; }
            send.request("text", text, () -> {
                if (text.contentEquals(input.getText())) input.setText("");
                Toast.makeText(activity, "Text shared", Toast.LENGTH_SHORT).show();
            });
        }), 8, true);
        d.add(content, row, 8);
        if (media) {
            d.add(content, d.button("Choose file or media", WHITE, TEAL, v -> files.pick()), 9);
            d.add(content, d.label("Up to 32 MiB per item · 256 MiB per account", 12, MUTED, false), 6);
        } else d.add(content, d.label("Update your coordinator to share files and media.", 13, MUTED, false), 8);
        d.add(content, d.button("Disable on this phone", TEAL, MINT,
                v -> {
                    copies.active(false);
                    copies.choose(false, false);
                    copies.choose(true, false);
                    panel();
                    send.request("enabled", false, () -> {});
                }), 9);
        history = d.layout(false);
        d.add(content, history, 10);
        renderClips();
    }

    private void renderClips() {
        String key = clips.toString() + limit + "|" + filter + "|" + query;
        if (history == null || key.equals(displayed)) return;
        displayed = key;
        history.removeAllViews();
        int matches = 0;
        String term = query.trim().toLowerCase(java.util.Locale.ROOT);
        for (int i = 0; i < clips.length(); i++) {
            JSONObject clip = clips.optJSONObject(i);
            if (clip == null) continue;
            String text = clip.optString("text"), id = clip.optString("id");
            String from = deviceName.apply(clip.optString("from"));
            String kind = clip.optString("kind", "text");
            if (!media && !"text".equals(kind)) continue;
            if (quick && ((!filter.equals("all") && !filter.equals(kind)) ||
                !(text + " " + clip.optString("name") + " " + from).toLowerCase(java.util.Locale.ROOT).contains(term))) continue;
            if (++matches > limit) break;
            try {
                from += "  ·  " + Instant.parse(clip.getString("createdAt")).atZone(ZoneId.systemDefault())
                        .format(DateTimeFormatter.ofPattern("MMM d · HH:mm"));
            } catch (Exception ignored) { }
            LinearLayout card = d.card();
            d.add(card, d.label(from, 13, MUTED, true), 0);
            boolean file = !"text".equals(clip.optString("kind", "text"));
            if (file && !media) continue;
            if (file) d.add(card, d.label(ClipFiles.description(clip), 13, TEAL, true), 8);
            TextView value = d.label(file ? clip.optString("name", text) : text, 16, INK, file);
            value.setMaxLines(5);
            value.setEllipsize(android.text.TextUtils.TruncateAt.END);
            if (!file) value.setOnClickListener(v -> new AlertDialog.Builder(activity).setTitle("Shared text")
                    .setMessage(text).setPositiveButton("Copy", (a, w) -> copy(text))
                    .setNegativeButton("Close", null).show());
            d.add(card, value, 8);
            LinearLayout controls = d.layout(true);
            d.inline(controls, d.button("Copy", TEAL, MINT, v -> {
                if (file) files.copy(clip);
                else copy(text);
            }), 0, true);
            if (!quick) d.inline(controls, d.button("Delete", RUST, SOFT, v ->
                    new AlertDialog.Builder(activity).setTitle("Delete for your account?")
                        .setMessage("This removes the item from shared history across your account.")
                        .setPositiveButton("Delete", (a, w) -> send.request("delete", id, () -> {}))
                        .setNegativeButton("Cancel", null).show()), 6, true);
            d.add(card, controls, 10);
            if (file) {
                d.add(card, d.button("Save as…", INK, SOFT, v -> files.saveAs(clip)), 7);
                if ("image".equals(clip.optString("kind")))
                    d.add(card, d.button("Preview image", TEAL, MINT, v -> files.preview(clip)), 7);
            } else if (!quick) d.add(card, d.button("Use in AI writing", TEAL, MINT, v -> {
                if (!enabled) return;
                dismiss();
                write.accept(text);
            }), 7);
            d.add(history, card, 11);
        }
        if (matches == 0)
            d.add(history, d.label(clips.length() == 0 ? "Your shared history is empty." : "No matching clips.", 15, MUTED, false), 12);
        if (matches > limit)
            d.add(history, d.button("Show more", TEAL, MINT, v -> { limit += 12; renderClips(); }), 11);
    }

    private void copy(String text) {
        if (!enabled) return;
        Actions.copy(activity, text);
        if (android.os.Build.VERSION.SDK_INT < 33)
            Toast.makeText(activity, "Copied", Toast.LENGTH_SHORT).show();
    }
}
