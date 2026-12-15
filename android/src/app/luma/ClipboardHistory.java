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

/** A shared list of deliberately posted text and attachments. No clipboard observers or automatic reads. */
final class ClipboardHistory {
    interface Send { void request(String key, Object value, Runnable onSuccess); }
    private final Activity activity;
    private final Design d;
    private final Send send;
    private final ClipFiles files;
    private TextView activityLabel;
    private final Consumer<String> write;
    private final Function<String, String> deviceName;
    private boolean enabled;
    private JSONArray clips = new JSONArray();
    private String displayed;
    private AlertDialog dialog;
    private LinearLayout content, history;
    private int limit = 12;
    final Button entry;

    ClipboardHistory(Activity activity, Design style, Send send, Function<String, String> name, Consumer<String> write, ClipFiles.Worker worker) {
        this.activity = activity;
        d = style;
        this.send = send;
        this.write = write;
        files = new ClipFiles(activity, worker);
        deviceName = name;
        entry = d.button("Clipboard", INK, SOFT, v -> open());
    }

    void update(JSONObject state) {
        boolean next = state.optBoolean("clipSync", false);
        JSONArray data = state.optJSONArray("clips");
        clips = next && data != null ? data : new JSONArray();
        entry.setText(next && clips.length() > 0 ? "Clipboard · " + clips.length() : "Clipboard");
        entry.setContentDescription("Shared clipboard. " + (next ? clips.length() + " items" : "Off"));
        boolean changed = next != enabled;
        if (enabled && !next) { files.close(); ClipProvider.clear(activity); }
        enabled = next;
        if (dialog != null && dialog.isShowing()) {
            if (changed) panel();
            else if (enabled) renderClips();
        }
    }

    void setBusy(boolean active) {
        if (activityLabel != null)
            activityLabel.setVisibility(active ? android.view.View.VISIBLE : android.view.View.GONE);
    }

    void documentResult(int request, int result, android.content.Intent data) {
        if (enabled) files.result(request, result, data);
    }

    void dismiss() {
        files.close();
        if (dialog != null) dialog.dismiss();
    }

    void close() {
        dismiss();
        clips = new JSONArray();
        enabled = false;
    }

    void open() {
        if (dialog != null && dialog.isShowing()) return;
        ScrollView scroll = new ScrollView(activity);
        content = d.layout(false);
        d.pad(content, 20, 12);
        scroll.addView(content);
        dialog = new AlertDialog.Builder(activity).setTitle("Shared clipboard")
            .setView(scroll).setPositiveButton("Close", null).create();
        dialog.setOnDismissListener(x -> {
            if (x == dialog) { history = content = null; dialog = null; displayed = null; }
        });
        panel();
        dialog.show();
        // The initial consent panel has no text field. Its replacement needs the keyboard.
        if (dialog.getWindow() != null)
            dialog.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM);
    }

    private void panel() {
        content.removeAllViews();
        activityLabel = d.label("Working…", 14, TEAL, true);
        d.add(content, activityLabel, 4);
        setBusy(false);
        displayed = null;
        limit = 12;
        if (!enabled) {
            d.add(content, d.label("Share text and files", 18, INK, true), 4);
            d.add(content, d.label("Only devices with sharing enabled on your account see this history. The coordinator stores up to 50 entries for 24 hours. This phone only shares items you send.", 15, MUTED, false), 10);
            d.add(content, d.button("Enable on this phone", WHITE, TEAL,
                    v -> send.request("enabled", true, () -> {})), 19);
            return;
        }
        d.add(content, d.label("Visible on your account’s enabled devices. Keep passwords and private codes out of history.", 14, MUTED, false), 0);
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
        d.inline(row, d.button("Paste", INK, SOFT, v -> files.paste(input)), 0, true);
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
        d.add(content, d.button("Choose file or media", WHITE, TEAL, v -> files.pick()), 9);
        d.add(content, d.label("Up to 32 MiB per item · 256 MiB per account", 12, MUTED, false), 6);
        d.add(content, d.button("Disable on this phone", TEAL, MINT,
                v -> send.request("enabled", false, () -> {})), 9);
        history = d.layout(false);
        d.add(content, history, 10);
        renderClips();
    }

    private void renderClips() {
        String key = clips.toString() + limit;
        if (history == null || key.equals(displayed)) return;
        displayed = key;
        history.removeAllViews();
        if (clips.length() == 0)
            d.add(history, d.label("Your shared history is empty.", 15, MUTED, false), 12);
        for (int i = 0; i < Math.min(limit, clips.length()); i++) {
            JSONObject clip = clips.optJSONObject(i);
            if (clip == null) continue;
            String text = clip.optString("text"), id = clip.optString("id");
            String from = deviceName.apply(clip.optString("from"));
            try {
                from += "  ·  " + Instant.parse(clip.getString("createdAt")).atZone(ZoneId.systemDefault())
                        .format(DateTimeFormatter.ofPattern("MMM d · HH:mm"));
            } catch (Exception ignored) { }
            LinearLayout card = d.card();
            d.add(card, d.label(from, 13, MUTED, true), 0);
            boolean file = !"text".equals(clip.optString("kind", "text"));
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
            d.inline(controls, d.button("Delete", RUST, SOFT, v ->
                    new AlertDialog.Builder(activity).setTitle("Delete for your account?")
                        .setMessage("This removes the item from shared history across your account.")
                        .setPositiveButton("Delete", (a, w) -> send.request("delete", id, () -> {}))
                        .setNegativeButton("Cancel", null).show()), 6, true);
            d.add(card, controls, 10);
            if (file) {
                d.add(card, d.button("Save as…", INK, SOFT, v -> files.saveAs(clip)), 7);
                if ("image".equals(clip.optString("kind")))
                    d.add(card, d.button("Preview image", TEAL, MINT, v -> files.preview(clip)), 7);
            } else d.add(card, d.button("Use in AI writing", TEAL, MINT, v -> {
                if (!enabled) return;
                dismiss();
                write.accept(text);
            }), 7);
            d.add(history, card, 11);
        }
        if (clips.length() > limit)
            d.add(history, d.button("Show more", TEAL, MINT, v -> { limit += 12; renderClips(); }), 11);
    }

    private void copy(String text) {
        if (!enabled) return;
        Actions.copy(activity, text);
        if (android.os.Build.VERSION.SDK_INT < 33)
            Toast.makeText(activity, "Copied", Toast.LENGTH_SHORT).show();
    }
}
