package app.luma;

import static app.luma.Design.*;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.graphics.Insets;
import android.os.Build;
import android.text.Editable;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import org.json.JSONArray;
import org.json.JSONObject;

/** An editor and live view over this phone's goals. The hub owns all transitions. */
final class GoalsScreen {
    interface Send {
        void run(String op, String id, String mode, String brief, String target, Consumer<JSONObject> success);
    }
    private enum Page { LIST, EDIT, DETAIL, SCHEDULES, SCHEDULE_EDIT }
    private final Activity activity;
    private final Design d;
    private final Supplier<String> selectedDevice;
    private final Function<String,String> deviceName;
    private final Consumer<JSONObject> review;
    private final Send send;
    private final ScheduleViews schedules;
    final Button entry;

    private JSONArray goals = new JSONArray(), jobs = new JSONArray(), devices = new JSONArray();
    private String self = "", target = "", detailId = "", rendering = "", writeDraft = "", routineDraft = "";
    private boolean canThink, writing, busy, offline;
    private String provider = "";
    private int limit = 10;
    private Dialog dialog;
    private ScrollView scroll;
    private LinearLayout content;
    private Button back, deviceButton, preview;
    private TextView notice, hint;
    private EditText editor;
    private Page page = Page.LIST;

    GoalsScreen(Activity activity, Design style, Supplier<String> selectedDevice,
                Function<String,String> name, Consumer<JSONObject> review, Send send, ScheduleViews.Send scheduleSend) {
        this.activity = activity;
        this.d = style;
        this.selectedDevice = selectedDevice;
        deviceName = name;
        this.review = review;
        this.send = send;
        schedules = new ScheduleViews(activity, d, name, (command, done) -> {
            if (offline) { status("Reconnect to manage schedules."); return; }
            if (!busy && showing()) scheduleSend.post(command, done);
        }, () -> {
            if (page == Page.SCHEDULE_EDIT) change(Page.SCHEDULES);
        }, id -> {
            detailId = id;
            change(Page.DETAIL);
        });
        entry = d.button("Goals", TEAL, MINT, v -> open(Page.LIST));
        entry.setEnabled(false);
    }

    void update(JSONObject state) {
        self = state.optString("self");
        schedules.update(state);
        devices = state.optJSONArray("devices");
        if (find(devices, target) == null) target = self;
        jobs = state.optJSONArray("jobs");
        goals = state.optJSONArray("goals");
        if (goals == null) goals = new JSONArray();
        canThink = state.optBoolean("canThink", false);
        provider = UsageScreen.service(state.optJSONObject("intelligence"));
        entry.setEnabled(true);
        if (offline) { offline = false; status(""); }
        count();
        if (!showing()) return;
        if (page == Page.EDIT) editAvailability();
        else display(false);
    }

    void offline() {
        offline = true;
        status("Coordinator offline. Showing the last update.");
        if (page == Page.EDIT && showing()) editAvailability();
    }

    void setBusy(boolean active) {
        busy = active;
        status(active ? "Updating…" : offline ? "Coordinator offline. Showing the last update." : "");
        if (page == Page.EDIT && showing()) editAvailability();
    }

    void status(String message) {
        if (!showing()) return;
        notice.setText(message);
        notice.setVisibility(message.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private boolean showing() { return dialog != null && dialog.isShowing(); }

    void close() {
        schedules.close();
        if (showing()) dialog.dismiss();
    }

    void fromClip(String text) {
        if (!writeDraft.isEmpty()) {
            new AlertDialog.Builder(activity).setTitle("Replace your writing brief?")
                    .setMessage("Your saved goals will stay the same.")
                    .setPositiveButton("Replace", (a, w) -> useClip(text))
                    .setNegativeButton("Keep brief", null).show();
        } else useClip(text);
    }

    private void useClip(String text) {
        writeDraft = "Summarize these notes in three points.\n\n" + text;
        writing = true;
        open(Page.EDIT);
    }

    private void count() {
        int open = 0;
        for (int i = 0; i < goals.length(); i++) {
            JSONObject goal = goals.optJSONObject(i);
            if (goal == null) continue;
            String state = goal.optString("state");
            if (!"cancelled".equals(state) && !"complete".equals(state)) open++;
        }
        entry.setText(open > 0 ? "Goals  ·  " + open : "Goals");
    }

    void browse(boolean showSchedules) {
        open(showSchedules ? Page.SCHEDULES : Page.LIST);
    }

    private void open(Page initial) {
        if (showing()) return;
        if (target.isEmpty() || find(devices, target) == null) target = selectedDevice.get();
        dialog = new Dialog(activity, R.style.LumaTheme);
        LinearLayout base = d.layout(false);
        base.setBackgroundColor(PAPER);
        LinearLayout header = d.layout(true);
        back = d.button("Goals", INK, SOFT, v -> {
            if (page == Page.LIST) close();
            else if (page == Page.SCHEDULE_EDIT) change(Page.DETAIL);
            else change(Page.LIST);
        });
        d.inline(header, back, 0, false);
        d.inline(header, d.label("", 14, MUTED, false), 0, true);
        d.inline(header, d.button("Close", TEAL, MINT, v -> close()), 6, false);
        d.pad(header, 20, 12);
        d.add(base, header, 0);
        notice = d.label("", 14, RUST, false);
        notice.setGravity(Gravity.CENTER);
        d.pad(notice, 20, 4);
        d.add(base, notice, 0);
        scroll = new ScrollView(activity);
        scroll.setVerticalScrollBarEnabled(false);
        content = d.layout(false);
        content.setFocusableInTouchMode(true);
        scroll.addView(content, new ScrollView.LayoutParams(MATCH, WRAP));
        scroll.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob) -> {
            int gap = Math.max(d.dp(20), (r - l - d.dp(560)) / 2);
            content.setPadding(gap, d.dp(8), gap, d.dp(44));
        });
        base.addView(scroll, new LinearLayout.LayoutParams(MATCH, 0, 1));
        dialog.setContentView(base);
        dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT >= 30) {
            dialog.getWindow().setDecorFitsSystemWindows(false);
            base.setOnApplyWindowInsetsListener((v,w) -> {
                Insets i = w.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return w;
            });
        }
        dialog.setOnDismissListener(evt -> {
            if (dialog == evt) { editor = null; content = null; dialog = null; }
        });
        dialog.show();
        dialog.getWindow().setLayout(MATCH, MATCH);
        change(initial);
    }

    private void change(Page next) {
        if (!showing()) return;
        activity.getSystemService(InputMethodManager.class).hideSoftInputFromWindow(content.getWindowToken(), 0);
        editor = null;
        page = next;
        back.setVisibility(next == Page.LIST ? View.INVISIBLE : View.VISIBLE);
        back.setText(next == Page.SCHEDULE_EDIT ? "‹  Goal" : "‹  All goals");
        status(offline ? "Coordinator offline. Showing the last update." : "");
        display(true);
        content.requestFocus();
        scroll.scrollTo(0,0);
    }

    private void display(boolean force) {
        JSONObject goal = find(goals, detailId);
        if ((page == Page.DETAIL || page == Page.SCHEDULE_EDIT) && goal == null) {
            schedules.close();
            change(Page.LIST);
            return;
        }
        if (page == Page.SCHEDULE_EDIT && !force) return;
        String signature = page == Page.LIST ? goals.toString() + limit + canThink + "/" + schedules.count() :
                page == Page.SCHEDULES ? schedules.signature() + goals.length() :
                page == Page.DETAIL ? goal.toString() + currentJob(goal) : "";
        if (!force && signature.equals(rendering)) return;
        rendering = signature;
        content.removeAllViews();
        if (page == Page.LIST) list();
        else if (page == Page.EDIT) edit();
        else if (page == Page.SCHEDULES) schedules.list(content, goals);
        else if (page == Page.SCHEDULE_EDIT) schedules.edit(content, goal);
        else detail(goal);
    }

    private static JSONObject find(JSONArray objects, String id) {
        if (objects == null || id.isEmpty()) return null;
        for (int i = 0; i < objects.length(); i++) {
            JSONObject item = objects.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) return item;
        }
        return null;
    }

    private static JSONArray steps(JSONObject goal) {
        JSONArray steps = goal.optJSONArray("steps");
        return steps == null ? new JSONArray() : steps;
    }

    private JSONObject currentJob(JSONObject goal) {
        JSONObject step = steps(goal).optJSONObject(goal.optInt("index"));
        return step == null ? null : find(jobs, step.optString("jobId"));
    }

    private String stateName(String state) {
        switch (state) {
            case "planned": return "Preview";
            case "active": return "In progress";
            case "blocked": return "Needs attention";
            case "review": return "Ready for review";
            case "complete": return "Complete";
            case "cancelled": return "Stopped";
            case "running": return "Working";
            case "queued": return "Waiting";
            case "done": return "Done";
            default: return state;
        }
    }

    private void list() {
        LinearLayout hero = d.layout(true);
        d.inline(hero, d.label("Goals", 32, INK, true), 0, true);
        hero.addView(new LumaCharacter(activity), new LinearLayout.LayoutParams(d.dp(82), d.dp(82)));
        d.add(content, hero, 0);
        d.add(content, d.label("Write and refine a draft, or run a series of actions on one device.", 16, MUTED, false), 2);
        d.add(content, d.button("New goal", WHITE, TEAL, v -> {
            writing = !writeDraft.isEmpty() || (canThink && routineDraft.isEmpty());
            if (routineDraft.isEmpty()) target = selectedDevice.get();
            change(Page.EDIT);
        }), 17);
        String scheduleLabel = schedules.count() == 0 ? "Schedules" : "Schedules  ·  " + schedules.count();
        d.add(content, d.button(scheduleLabel, TEAL, MINT, v -> change(Page.SCHEDULES)), 9);
        d.add(content, d.label("Your goals", 20, INK, true), 26);
        if (goals.length() == 0) {
            d.add(content, d.label("Saved plans and finished work will appear here.", 15, MUTED, false), 9);
            return;
        }
        for (int i = 0; i < Math.min(goals.length(), limit); i++) {
            JSONObject goal = goals.optJSONObject(i);
            if (goal == null) continue;
            LinearLayout card = d.card();
            String state = goal.optString("state");
            LinearLayout row = d.layout(true);
            d.inline(row, d.label(category(goal), 13, MUTED, true), 0, true);
            d.inline(row, d.label(stateName(state), 13, "blocked".equals(state) ? RUST : TEAL, true), 6, false);
            d.add(card, row, 0);
            if (!goal.optString("scheduleName").isEmpty())
                d.add(card, d.label(runLabel(goal), 14, TEAL, true), 8);
            TextView text = d.label(goal.optString("brief"), 17, INK, true);
            text.setMaxLines(3);
            text.setEllipsize(TextUtils.TruncateAt.END);
            d.add(card, text, 10);
            progress(card, goal);
            card.setOnClickListener(v -> {
                detailId = goal.optString("id");
                change(Page.DETAIL);
            });
            card.setFocusable(true);
            d.add(content, card, 12);
        }
        if (goals.length() > limit)
            d.add(content, d.button("More goals", TEAL, MINT, v -> { limit += 10; display(true); }), 12);
    }

    private String runLabel(JSONObject goal) {
        String label = goal.optString("scheduleName");
        try {
            return label + "  ·  " + Instant.parse(goal.optString("createdAt")).atZone(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("MMM d · HH:mm"));
        } catch (Exception ignored) { return label; }
    }

    private String category(JSONObject goal) {
        return "write".equals(goal.optString("mode")) ? "AI writing" : "Routine · " + deviceName.apply(goal.optString("target"));
    }

    private void progress(LinearLayout parent, JSONObject goal) {
        LinearLayout bar = d.layout(true);
        JSONArray items = steps(goal);
        for (int i = 0; i < items.length(); i++) {
            View segment = new View(activity);
            JSONObject step = items.optJSONObject(i);
            String state = step == null ? "" : step.optString("state");
            int color = "done".equals(state) ? TEAL : "running".equals(state) ? 0xff6ac6af :
                    "blocked".equals(state) ? RUST : BORDER;
            segment.setBackground(d.shape(color, 4, false));
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, d.dp(5), 1);
            if (i > 0) p.setMarginStart(d.dp(5));
            bar.addView(segment, p);
        }
        d.add(parent, bar, 15);
        d.add(parent, d.label(goal.optInt("index") + " of " + items.length() + " steps complete", 13, MUTED, false), 6);
    }

    private void edit() {
        d.add(content, d.label("New goal", 30, INK, true), 5);
        LinearLayout tabs = d.layout(true);
        d.inline(tabs, modeButton("AI writing", true), 0, true);
        d.inline(tabs, modeButton("Routine", false), 8, true);
        d.add(content, tabs, 19);
        hint = d.label("", 15, MUTED, false);
        d.add(content, hint, 15);
        deviceButton = d.button("", INK, SOFT, v -> pickDevice());
        if (!writing) d.add(content, deviceButton, 15);
        LinearLayout form = d.card();
        d.add(form, d.label(writing ? "Your brief" : "Actions in order", 17, INK, true), 0);
        editor = d.field(writing ? "Draft a friendly update for the team about…" :
                "Note afternoon planning\nSet a 5 minute timer", 3000);
        editor.setMinLines(5);
        editor.setMaxLines(12);
        editor.setGravity(Gravity.TOP | Gravity.START);
        d.add(form, editor, 4);
        TextView count = d.label("", 13, MUTED, false);
        count.setGravity(Gravity.END);
        d.add(form, count, 5);
        d.add(content, form, 16);
        preview = d.button("Save preview", WHITE, TEAL, v -> create());
        d.add(content, preview, 14);
        d.add(content, d.label("You can check the plan before starting. Nothing runs when you save a preview.", 14, MUTED, false), 11);
        editor.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int offset, int removed, int added) {}
            public void onTextChanged(CharSequence s, int offset, int removed, int added) {}
            public void afterTextChanged(Editable s) {
                if (writing) writeDraft = s.toString();
                else routineDraft = s.toString();
                count.setText(s.length() > 1500 ? "Shorten by " + (s.length() - 1500) + " characters" : s.length() + " / 1,500");
                count.setTextColor(s.length() > 1500 ? RUST : MUTED);
                editAvailability();
            }
        });
        editor.setText(writing ? writeDraft : routineDraft);
        editAvailability();
    }

    private Button modeButton(String title, boolean write) {
        boolean picked = writing == write;
        Button choice = d.button(title, picked ? WHITE : INK, picked ? TEAL : SOFT, v -> {
            if (!busy && writing != write) { writing = write; change(Page.EDIT); }
        });
        choice.setSelected(picked);
        return choice;
    }

    private void editAvailability() {
        if (editor == null) return;
        if (writing) {
            hint.setText(canThink ? (provider.isEmpty() ? "" : provider + "\n\n") +
                    "The selected AI drafts, checks and revises the text. The result stays with this goal." :
                "AI writing needs a coordinator with AI enabled. You can still edit your brief or choose Routine.");
        } else {
            JSONObject device = find(devices, target);
            String guidance = "Add up to eight actions, one per line. After you start, eligible routines run automatically on your devices.";
            if (device != null && device.optBoolean("shared")) {
                JSONArray caps = device.optJSONArray("capabilities");
                guidance += "\n\n" + deviceName.apply(target) + "\n" + Actions.capabilityList(caps);
            }
            hint.setText(guidance);
            deviceButton.setText(device == null ? "Choose a device  ▾" :
                deviceName.apply(target) + (device.optBoolean("online") ? "" : " · Offline") + "  ▾");
        }
        boolean allowed = !busy && !offline && editor.length() <= 1500 &&
                !editor.getText().toString().trim().isEmpty() && (writing ? canThink : find(devices, target) != null);
        preview.setEnabled(allowed);
        preview.setAlpha(allowed ? 1 : .5f);
    }

    private void pickDevice() {
        JSONArray choices = devices;
        String[] names = new String[choices.length()];
        int checked = -1;
        for (int i = 0; i < names.length; i++) {
            JSONObject item = choices.optJSONObject(i);
            String id = item.optString("id");
            names[i] = deviceName.apply(id) + (item.optBoolean("online") ? "" : " · Offline");
            if (target.equals(id)) checked = i;
        }
        new AlertDialog.Builder(activity).setTitle("Run actions on")
            .setSingleChoiceItems(names, checked, (a, index) -> {
                target = choices.optJSONObject(index).optString("id");
                editAvailability();
                a.dismiss();
            }).setNegativeButton("Cancel", null).show();
    }

    private void create() {
        if (busy || offline) return;
        String brief = editor.getText().toString().trim();
        if (brief.contains("luma://pair")) { editor.setError("Keep pairing links private."); return; }
        boolean write = writing;
        send.run("create", null, write ? "write" : "routine", brief, write ? self : target, goal -> {
            boolean unchanged = brief.equals((write ? writeDraft : routineDraft).trim());
            if (unchanged) {
                if (write) writeDraft = "";
                else routineDraft = "";
            }
            store(goal, false);
            if (showing() && page == Page.EDIT && unchanged) {
                detailId = goal.optString("id");
                change(Page.DETAIL);
            } else if (showing()) displayUnlessEditing();
        });
    }

    private void displayUnlessEditing() {
        if (page != Page.EDIT) display(false);
    }

    private void store(JSONObject goal, boolean remove) {
        JSONArray next = new JSONArray();
        String id = goal.optString("id");
        if (!remove && find(goals, id) == null) next.put(goal);
        for (int i = 0; i < goals.length(); i++) {
            JSONObject old = goals.optJSONObject(i);
            if (old == null) continue;
            if (!id.equals(old.optString("id"))) next.put(old);
            else if (!remove) next.put(goal);
        }
        goals = next;
        count();
    }

    private void transition(JSONObject goal, String op) {
        if (offline || busy) return;
        String id = goal.optString("id");
        send.run(op, id, null, null, null, updated -> {
            boolean removed = "remove".equals(op);
            store(updated, removed);
            if (!showing()) return;
            if (removed && page == Page.DETAIL && id.equals(detailId)) change(Page.LIST);
            else displayUnlessEditing();
        });
    }

    private void confirm(JSONObject goal, String op, String title, String message, String label) {
        if (offline || busy) return;
        new AlertDialog.Builder(activity).setTitle(title).setMessage(message)
            .setPositiveButton(label, (dialog, which) -> transition(goal, op))
            .setNegativeButton("Go back", null).show();
    }

    private void detail(JSONObject goal) {
        String state = goal.optString("state");
        boolean write = "write".equals(goal.optString("mode"));
        d.add(content, d.label(category(goal), 14, TEAL, true), 0);
        d.add(content, d.label(stateName(state), 28, INK, true), 6);
        if (!goal.optString("scheduleName").isEmpty())
            d.add(content, d.label(runLabel(goal), 15, TEAL, true), 8);
        TextView brief = d.label(goal.optString("brief"), 16, MUTED, false);
        brief.setTextIsSelectable(true);
        d.add(content, brief, 11);
        progress(content, goal);
        if ("planned".equals(state) || "review".equals(state) || "complete".equals(state)) {
            d.add(content, d.button("Schedule", TEAL, MINT, v -> {
                if (!busy) change(Page.SCHEDULE_EDIT);
            }), 15);
        }

        JSONObject job = currentJob(goal);
        if ("active".equals(state) && job != null && "pending".equals(job.optString("status"))) {
            if (self.equals(job.optString("target")))
                d.add(content, d.button("Review action", WHITE, TEAL, v -> {
                    if (!busy && !offline) review.accept(job);
                }), 18);
            else d.add(content, d.label("Waiting for " + deviceName.apply(job.optString("target")) + ".", 15, TEAL, true), 16);
        }
        if ("active".equals(state) || "blocked".equals(state)) stopButton(goal);
        String finalDraft = "";
        JSONArray items = steps(goal);
        for (int i = 0; i < items.length(); i++) {
            JSONObject step = items.optJSONObject(i);
            if (step != null && "revise".equals(step.optString("kind")) && "done".equals(step.optString("state")))
                finalDraft = step.optString("detail");
        }
        if (!finalDraft.isEmpty()) {
            LinearLayout result = d.card();
            d.add(result, d.label("Final draft", 18, INK, true), 0);
            String output = finalDraft;
            TextView text = d.label(output, 16, INK, false);
            text.setTextIsSelectable(true);
            d.add(result, text, 12);
            d.add(result, d.button("Copy draft", TEAL, MINT, v -> copy(output)), 14);
            d.add(content, result, 22);
        }
        d.add(content, d.label("Steps", 19, INK, true), 23);
        for (int i = 0; i < items.length(); i++) {
            JSONObject step = items.optJSONObject(i);
            if (step == null) continue;
            LinearLayout card = d.card();
            String phase = step.optString("state");
            d.add(card, d.label((i+1) + "  ·  " + stateName(phase), 13, "blocked".equals(phase) ? RUST : TEAL, true), 0);
            d.add(card, d.label(step.optString("title"), 16, INK, true), 5);
            String detail = step.optString("detail");
            if (!detail.isEmpty() && !detail.equals(finalDraft)) {
                if (write && "done".equals(phase) && !"save".equals(step.optString("kind"))) {
                    d.add(card, d.button("View text", TEAL, MINT, v -> new AlertDialog.Builder(activity)
                            .setTitle(step.optString("title")).setMessage(detail)
                            .setPositiveButton("Copy", (a, w) -> copy(detail))
                            .setNegativeButton("Close", null).show()), 10);
                } else d.add(card, d.label(detail, 15, MUTED, false), 8);
            }
            if ("blocked".equals(state) && "blocked".equals(phase))
                d.add(card, d.button("Retry step", WHITE, TEAL, v -> confirm(goal, "retry", "Retry this step?",
                        write ? "Luma will retry the unfinished writing step." :
                            "Check the receiving device first. Retrying may repeat an action that already ran.", "Retry")), 13);
            d.add(content, card, 10);
        }
        if ("planned".equals(state)) {
            d.add(content, d.button("Start goal", WHITE, TEAL, v -> transition(goal, "start")), 20);
            stopButton(goal);
        } else if ("review".equals(state)) {
            d.add(content, d.button(write ? "Accept draft" : "Accept result", WHITE, TEAL, v -> transition(goal, "accept")), 20);
            stopButton(goal);
        } else if ("cancelled".equals(state) || "complete".equals(state)) {
            d.add(content, d.button("Remove goal", RUST, SOFT, v -> confirm(goal, "remove", "Remove this goal?",
                    "Its plan and writing will be deleted. Completed device actions will stay in effect.", "Remove")), 20);
        }
    }

    private void stopButton(JSONObject goal) {
        d.add(content, d.button("Stop goal", RUST, SOFT, v -> confirm(goal, "cancel", "Stop this goal?",
                "Pending steps will stop. Actions already running may still finish.", "Stop")), 12);
    }

    private void copy(String text) {
        Actions.copy(activity, text);
        if (Build.VERSION.SDK_INT < 33) Toast.makeText(activity, "Copied", Toast.LENGTH_SHORT).show();
    }
}
