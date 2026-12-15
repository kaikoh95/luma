package app.luma;

import static app.luma.Design.*;
import static app.luma.ChatSession.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Live counts only. No request or clipboard contents are stored by this view. */
final class UsageScreen {
    private final Activity activity;
    private final Design d;
    private final Runnable newChat;
    final Button entry;
    private AlertDialog dialog;
    private LinearLayout content;
    private JSONObject metrics;
    private String chatId, signature, account = "";
    private int limit;
    private boolean loaded, offline;

    UsageScreen(Activity activity, Design d, String chatId, Runnable newChat) {
        this.activity = activity;
        this.d = d;
        this.chatId = chatId;
        this.newChat = newChat;
        entry = d.button("Chat usage", TEAL, PAPER, v -> open());
        entry.setTextSize(14);
    }

    void update(JSONObject state) {
        JSONObject user = state.optJSONObject("account");
        account = user == null ? "" : user.optString("name");
        metrics = state.optJSONObject("metrics");
        loaded = true;
        offline = false;
        refresh();
    }

    void offline() {
        offline = true;
        refresh();
    }

    void switchChat(String id) {
        chatId = id;
        close();
        refresh();
    }

    private JSONArray sessions() {
        JSONArray list = metrics == null ? null : metrics.optJSONArray("sessions");
        return list == null ? new JSONArray() : list;
    }

    private JSONObject current() {
        JSONArray list = sessions();
        for (int i = 0; i < list.length(); i++) {
            JSONObject row = list.optJSONObject(i);
            if (row != null && isCurrent(row)) return row;
        }
        return new JSONObject();
    }

    private boolean isCurrent(JSONObject row) {
        return row.optBoolean("here", true) && chatId.equals(row.optString("id"));
    }

    private static String requests(JSONObject row) {
        long requests = row.optLong("requests"), calls = row.optLong("calls");
        return count(requests) + (requests == 1 ? " request" : " requests") +
                "  ·  " + count(calls) + (calls == 1 ? " AI call" : " AI calls");
    }

    private static long tokens(JSONObject totals) {
        return totals.optLong("input") + totals.optLong("output");
    }

    private void refresh() {
        String next = chatId + account + offline + metrics;
        if (next.equals(signature)) return;
        signature = next;
        JSONObject chat = current();
        String summary = metrics == null ? "Chat usage"
                : "This chat  ·  " + count(tokens(chat)) + " tokens  ·  " + dollars(chat.optDouble("cost", 0));
        entry.setText(summary);
        entry.setContentDescription("Open usage. " + summary + ". Estimated tokens and cost in US dollars.");
        if (dialog != null && dialog.isShowing()) render();
    }

    void close() {
        if (dialog != null) dialog.dismiss();
    }

    void open() {
        if (dialog != null && dialog.isShowing()) return;
        limit = 8;
        ScrollView scroll = new ScrollView(activity);
        content = d.layout(false);
        d.pad(content, 17, 12);
        scroll.addView(content);
        dialog = new AlertDialog.Builder(activity).setTitle("Usage")
                .setView(scroll).setNegativeButton("Close", null).create();
        dialog.setOnDismissListener(previous -> {
            if (previous == dialog) { dialog = null; content = null; }
        });
        render();
        dialog.show();
    }

    private void summary(String title, JSONObject totals, boolean highlight) {
        LinearLayout card = d.card();
        if (highlight) card.setBackground(d.shape(MINT, 18, false));
        d.add(card, d.label(title, 15, TEAL, true), 0);
        d.add(card, d.label(count(tokens(totals)) + " tokens", 24, INK, true), 5);
        d.add(card, d.label(count(totals.optLong("input")) + " input  ·  "
                + count(totals.optLong("output")) + " output", 14, INK, false), 4);
        d.add(card, d.label(requests(totals), 14, INK, false), 4);
        if (totals.optLong("failed") > 0)
            d.add(card, d.label("Failed calls  ·  " + count(totals.optLong("failed")), 14, RUST, true), 4);
        d.add(card, d.label(dollars(totals.optDouble("cost", 0)) + " USD", 16, TEAL, true), 8);
        d.add(content, card, 10);
    }

    private void render() {
        content.removeAllViews();
        if (offline) d.add(content, d.label("Coordinator offline. Showing the latest available counts.", 14, RUST, false), 0);
        JSONObject total = metrics == null ? null : metrics.optJSONObject("total");
        if (total == null) {
            d.add(content, d.label(loaded ? "This coordinator hasn’t reported usage yet." : "Waiting for your coordinator…", 15, MUTED, false), 8);
        } else {
            summary("This chat", current(), true);
            summary(account.isEmpty() ? "Account total" : "Account total  ·  " + account, total, false);
        }
        d.add(content, d.button("New chat", WHITE, TEAL, v -> newChat.run()), 13);
        d.add(content, d.label("New chat starts a separate count. Your draft and activity stay here.", 14, MUTED, false), 7);
        d.add(content, d.label("Token counts are estimates. Local Apple AI has no per-token fee. A direct command may use no AI.", 14, MUTED, false), 9);
        JSONArray list = sessions();
        if (list.length() == 0) return;
        d.add(content, d.label("Recent sessions", 19, INK, true), 21);
        for (int i = 0; i < Math.min(limit, list.length()); i++) {
            JSONObject row = list.optJSONObject(i);
            if (row == null) continue;
            String category = row.optString("category", "Chat").trim().replace('_', ' ');
            if (category.isEmpty()) category = "Chat";
            String title = isCurrent(row) ? "This chat" :
                    category.substring(0, 1).toUpperCase(Locale.getDefault()) + category.substring(1);
            if (row.has("here") && !isCurrent(row))
                title += row.optBoolean("here") ? " · This phone" : " · Other device";
            String time = stamp(row.optString("updatedAt"));
            d.add(content, d.label(time.isEmpty() ? title : title + "  ·  " + time, 15, INK, true), 15);
            d.add(content, d.label(requests(row), 14, MUTED, false), 3);
            d.add(content, d.label(count(row.optLong("input")) + " in  ·  " +
                    count(row.optLong("output")) + " out  ·  " + dollars(row.optDouble("cost", 0)), 14, TEAL, false), 2);
        }
        if (list.length() > limit)
            d.add(content, d.button("Show more", TEAL, MINT, v -> { limit += 8; render(); }), 12);
    }
}
