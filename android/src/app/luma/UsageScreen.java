package app.luma;

import static app.luma.Design.*;
import static app.luma.ChatSession.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.view.View;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Live counts only. No request or clipboard contents are stored by this view. */
final class UsageScreen {
    private final Activity activity;
    private final Design d;
    private final Runnable newChat;
    final Button entry;
    final TextView provider;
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
        entry.setSingleLine(false);
        entry.setMaxLines(3);
        provider = d.label("", 14, TEAL, true);
        provider.setVisibility(View.GONE);
    }

    static String service(JSONObject info) {
        return info == null ? "" : providerLabel(info.optString("provider"), info.optString("model"),
                info.optBoolean("enabled"), info.optBoolean("local"));
    }

    void update(JSONObject state) {
        JSONObject info = state.optJSONObject("intelligence");
        provider.setVisibility(info == null ? View.GONE : View.VISIBLE);
        provider.setText(service(info));
        provider.setTextColor(info != null && info.optBoolean("enabled") && !info.optBoolean("local") ? RUST : TEAL);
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

    private static String tokens(JSONObject row) {
        return tokenLabel(row.optLong("input") + row.optLong("output"), row.optLong("calls"),
                row.optLong("measured"), row.optLong("missingUsage"), row.optLong("unavailable"));
    }

    private static String amount(JSONObject row) {
        return cost(row.optDouble("cost", 0), row.optLong("unpriced"), row.optLong("external"));
    }

    private void reports(LinearLayout panel, JSONObject row) {
        if (row.optLong("calls") > 0 && row.has("measured"))
            d.add(panel, d.label("Calls with measured tokens  ·  " + count(row.optLong("measured")), 14, MUTED, false), 4);
        if (row.optLong("missingUsage") > 0)
            d.add(panel, d.label("Missing token reports  ·  " + count(row.optLong("missingUsage")), 14, RUST, false), 4);
    }

    private void refresh() {
        String next = chatId + account + offline + provider.getText() + metrics;
        if (next.equals(signature)) return;
        signature = next;
        JSONObject chat = current();
        String summary = metrics == null ? "Chat usage"
                : "This chat  ·  " + tokens(chat) + "  ·  " + amount(chat);
        entry.setText(summary);
        entry.setContentDescription("Open usage. " + summary + ". Costs in US dollars.");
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
        d.add(card, d.label(tokens(totals), 22, INK, true), 5);
        d.add(card, d.label(count(totals.optLong("input")) + " input  ·  "
                + count(totals.optLong("output")) + " output", 14, INK, false), 4);
        d.add(card, d.label(requests(totals), 14, INK, false), 4);
        reports(card, totals);
        if (totals.optLong("failed") > 0)
            d.add(card, d.label("Failed calls  ·  " + count(totals.optLong("failed")), 14, RUST, true), 4);
        d.add(card, d.label("Cost in USD  ·  " + amount(totals), 16, TEAL, true), 8);
        d.add(content, card, 10);
    }

    private void render() {
        content.removeAllViews();
        if (provider.getText().length() > 0)
            d.add(content, d.label(provider.getText().toString(), 14, provider.getCurrentTextColor(), true), 0);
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
        d.add(content, d.label("≈ marks estimated token counts. Partial totals have missing reports. External costs use configured rates and may differ from the provider’s bill.", 14, MUTED, false), 9);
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
            d.add(content, d.label(tokens(row) + "  ·  " + amount(row), 14, TEAL, true), 3);
            d.add(content, d.label(count(row.optLong("input")) + " in  ·  " +
                    count(row.optLong("output")) + " out", 14, MUTED, false), 2);
            reports(content, row);
        }
        if (list.length() > limit)
            d.add(content, d.button("Show more", TEAL, MINT, v -> { limit += 8; render(); }), 12);
    }
}
