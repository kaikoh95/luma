package app.luma;

import static app.luma.Design.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.function.Consumer;
import java.util.function.Function;
import org.json.JSONArray;
import org.json.JSONObject;

/** Only the current device's server summaries are shown. No local transcript. */
final class ChatPanel {
    final LinearLayout card;
    final Button entry;
    private final Activity activity;
    private final Function<String,String> device;
    private final Consumer<JSONObject> select;
    private final Runnable newChat;
    private final Button stop, goal, usage;
    private final TextView headline, detail, hint, steps, usageDetail;
    private String usageTurn = "", usageStamp;
    private AgentUsage receipt;
    private boolean expanded;
    private JSONArray sessions;
    private JSONObject turn;
    private AgentProgress live;
    private String chatId;
    private AlertDialog chooser;

    ChatPanel(Activity a, Design d, String chatId, Function<String,String> device, Consumer<JSONObject> select,
              Runnable newChat, Consumer<String> cancel, Runnable goals) {
        this.activity = a;
        this.chatId = chatId;
        this.device = device;
        this.select = select;
        this.newChat = newChat;
        card = d.layout(false);
        d.pad(card, 13, 11);
        card.setBackground(d.shape(MINT, 16, false));
        LinearLayout top = d.layout(true);
        headline = d.label("", 15, TEAL, true);
        headline.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        stop = d.button("Stop", RUST, WHITE, v -> {
            if (active()) cancel.accept(id());
        });
        stop.setContentDescription("Stop this chat task");
        d.inline(top, headline, 0, true);
        d.inline(top, stop, 8, false);
        d.add(card, top, 0);
        detail = d.label("", 14, INK, false);
        detail.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        d.add(card, detail, 2);
        steps = d.label("", 14, INK, false);
        steps.setTextIsSelectable(true);
        d.add(card, steps, 8);
        usage = d.button("", TEAL, WHITE, v -> {
            expanded = !expanded;
            showUsage();
        });
        usage.setSingleLine(false);
        usage.setEllipsize(null);
        usage.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        usage.setTextSize(14);
        d.pad(usage, 13, 10);
        d.add(card, usage, 9);
        usageDetail = d.label("", 14, INK, false);
        usageDetail.setTextIsSelectable(true);
        usageDetail.setBackground(d.shape(WHITE, 14, false));
        d.pad(usageDetail, 13, 11);
        d.add(card, usageDetail, 4);
        hint = d.label("Steer replaces this task. Actions already running can still finish.", 13, MUTED, false);
        d.add(card, hint, 6);
        goal = d.button("View goals", TEAL, WHITE, v -> goals.run());
        d.add(card, goal, 9);
        entry = d.button("Chats", TEAL, MINT, v -> open());
        render();
    }

    boolean supported() { return sessions != null; }
    boolean active() { return turn != null && ChatSession.active(phase()); }
    String id() { return turn == null ? "" : turn.optString("turnId"); }
    String phase() { return turn == null ? "" : turn.optString("state"); }
    String signature() { return turn == null ? "" : chatId + "/" + id() + "/" + phase(); }
    JSONObject selectedTurn() { return turn; }

    void progress(AgentProgress update) {
        live = update;
        if (turn != null) renderStage(turn.optJSONObject("agent"));
    }

    private boolean valid(JSONObject s) {
        return s != null && ChatSession.valid(s.optString("chatId")) && ChatSession.valid(s.optString("turnId"));
    }

    void update(String selected, JSONArray list) {
        chatId = selected;
        sessions = list;
        turn = find(selected);
        render();
    }

    void select(String selected) { update(selected, sessions); }

    JSONObject find(String id) {
        if (sessions != null) for (int i = 0; i < sessions.length(); i++) {
            JSONObject s = sessions.optJSONObject(i);
            if (valid(s) && id.equals(s.optString("chatId"))) return s;
        }
        return null;
    }

    boolean accept(JSONObject summary, String expected) {
        if (!valid(summary) || !chatId.equals(summary.optString("chatId")) || !expected.equals(summary.optString("turnId"))) return false;
        turn = summary;
        JSONArray updated = new JSONArray().put(turn);
        if (sessions != null) for (int i = 0; i < sessions.length(); i++) {
            JSONObject other = sessions.optJSONObject(i);
            if (valid(other) && !chatId.equals(other.optString("chatId"))) updated.put(other);
        }
        sessions = updated;
        render();
        return true;
    }

    void busy(boolean working) {
        stop.setEnabled(!working);
        entry.setEnabled(!working);
    }

    private static String title(JSONObject summary) {
        switch (summary.optString("state")) {
            case "running": return "Working";
            case "queued": return "Queued";
            case "waiting": return "Waiting";
            case "review": return "Ready for review";
            case "complete": return "Complete";
            case "stopped": return "Stopped";
            case "failed": return "Needs attention";
            default: return "Chat";
        }
    }

    private void render() {
        int count = 0;
        if (sessions != null) for (int i = 0; i < sessions.length(); i++) {
            JSONObject s = sessions.optJSONObject(i);
            if (valid(s) && ChatSession.active(s.optString("state"))) count++;
        }
        entry.setVisibility(supported() ? View.VISIBLE : View.GONE);
        entry.setText(count > 0 ? "Chats · " + count : "Chats");
        entry.setContentDescription("Chats, " + count + " active. Switch or start a new chat.");
        JSONObject agent = turn == null ? null : turn.optJSONObject("agent");
        card.setVisibility(turn != null && (agent != null || !"complete".equals(phase())) ? View.VISIBLE : View.GONE);
        updateUsage(agent);
        if (turn == null) return;
        renderStage(agent);
        stop.setVisibility(active() ? View.VISIBLE : View.GONE);
        hint.setVisibility(active() ? View.VISIBLE : View.GONE);
        goal.setVisibility(turn.optString("goalId").isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void renderStage(JSONObject agent) {
        boolean watching = live != null && agent != null && live.matches(chatId, id()) && AgentProgress.running(phase());
        String machine = watching && !live.target().isEmpty() ? live.target() : turn.optString("target");
        String status = title(turn) + "  ·  " + device.apply(machine);
        if (!status.contentEquals(headline.getText())) headline.setText(status);
        headline.setTextColor("failed".equals(phase()) ? RUST : TEAL);
        String note = watching && !live.label().isEmpty() ? live.label() : turn.optString("detail");
        if (!note.contentEquals(detail.getText())) detail.setText(note);
        detail.setVisibility(note.isEmpty() ? View.GONE : View.VISIBLE);
        // The clock is deliberately outside both polite announcement regions.
        String progress = agent == null ? "" : agentProgress(agent, watching ? live : null);
        if (!progress.contentEquals(steps.getText())) steps.setText(progress);
        steps.setVisibility(progress.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void updateUsage(JSONObject agent) {
        JSONObject counters = agent == null ? null : agent.optJSONObject("usage");
        String key = counters == null ? "" : chatId + "/" + id();
        // Keep the disclosure open across progress and completion updates,
        // but never carry another turn's receipt into the selected chat.
        if (!key.equals(usageTurn)) expanded = false;
        usageTurn = key;
        String stamp = counters == null ? "" : key + "/" + phase() + "/" + agent.optLong("rounds")
                + "/" + agent.optBoolean("autoSteps") + "/" + agent.optInt("maxSteps")
                + "/" + agent.optBoolean("modelLed") + "/" + counters;
        if (stamp.equals(usageStamp)) return;
        usageStamp = stamp;
        receipt = counters == null ? null : AgentUsage.from(counters::opt, phase(),
                agent.optLong("rounds"), agent.optBoolean("autoSteps"), agent.optInt("maxSteps"), agent.optBoolean("modelLed"));
        showUsage();
    }

    private void showUsage() {
        usage.setVisibility(receipt == null ? View.GONE : View.VISIBLE);
        usageDetail.setVisibility(receipt != null && expanded ? View.VISIBLE : View.GONE);
        if (receipt == null) {
            usage.setText("");
            usage.setContentDescription(null);
            usageDetail.setText("");
            return;
        }
        String label = receipt.title + (expanded ? "  ▴" : "  ▾") + "\n" + receipt.summary;
        if (!label.contentEquals(usage.getText())) usage.setText(label);
        usage.setContentDescription(receipt.title + ". " + receipt.summary.replace("≈ ", "Estimated ")
                + ". Costs in US dollars. " + (expanded ? "Hide details." : "Show details."));
        String rows = expanded ? receipt.details : "";
        if (!rows.contentEquals(usageDetail.getText())) usageDetail.setText(rows);
    }

    private String agentProgress(JSONObject agent, AgentProgress watching) {
        StringBuilder summary = new StringBuilder("Agent · ").append(ChatSession.agentName(agent.optString("provider")));
        String elapsed = watching != null ? watching.elapsed(System.currentTimeMillis()) :
                active() ? "" : AgentProgress.totalTime(agent.opt("elapsedMs"));
        if (!elapsed.isEmpty()) summary.append("  ·  ").append(elapsed);
        JSONArray history = agent.optJSONArray("steps");
        int size = history == null ? 0 : history.length();
        String count = AgentProgress.steps(agent.opt("stepCount"), watching, size);
        if (!count.isEmpty()) summary.append("\n").append(count);
        JSONObject checks = agent.optJSONObject("checks");
        if (checks != null) {
            String proof = AgentProgress.checks(checks.opt("total"), checks.opt("verified"));
            if (!proof.isEmpty()) summary.append("\n").append(proof);
        }
        for (int i = Math.max(0, size - 3); i < size; i++) {
            JSONObject step = history.optJSONObject(i);
            if (step == null) continue;
            String status = step.optString("state");
            summary.append("\n").append("done".equals(status) ? "✓  " : "failed".equals(status) ? "!  " : "…  ")
                    .append(step.optString("title", "Step"));
            String detail = step.optString("detail");
            if (!detail.isEmpty()) summary.append(" · ").append(detail);
        }
        return summary.toString();
    }

    void close() { if (chooser != null) chooser.dismiss(); }

    private void open() {
        if (!supported() || (chooser != null && chooser.isShowing())) return;
        ArrayList<String> labels = new ArrayList<>();
        ArrayList<JSONObject> choices = new ArrayList<>();
        int checked = -1;
        for (int i = 0; i < sessions.length(); i++) {
            JSONObject s = sessions.optJSONObject(i);
            if (!valid(s)) continue;
            if (chatId.equals(s.optString("chatId"))) checked = choices.size();
            choices.add(s);
            labels.add(title(s) + "  ·  " + device.apply(s.optString("target")) + "\n"
                    + ChatSession.stamp(s.optString("updatedAt")) + "  ·  " + s.optString("chatId").substring(0, 6));
        }
        AlertDialog.Builder builder = new AlertDialog.Builder(activity).setTitle("Chats on this phone")
                .setPositiveButton("New chat", (dialog, which) -> newChat.run())
                .setNegativeButton("Close", null);
        if (choices.isEmpty()) builder.setMessage("Send a request to start your first chat.");
        else builder.setSingleChoiceItems(labels.toArray(new String[0]), checked, (dialog, which) -> {
            dialog.dismiss();
            select.accept(choices.get(which));
        });
        chooser = builder.show();
    }
}
