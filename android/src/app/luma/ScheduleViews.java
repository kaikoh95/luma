package app.luma;

import static app.luma.Design.*;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.Dialog;
import android.app.TimePickerDialog;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Consumer;
import java.util.function.Function;
import org.json.JSONArray;
import org.json.JSONObject;

/** All recurrence and execution happens on the coordinator. This phone submits reviewed templates. */
final class ScheduleViews {
    interface Send { void post(JSONObject command, Runnable success); }

    private static final String[] MODES = {"once", "interval", "daily", "weekdays", "weekly"};
    private static final String[] LABELS = {"Once", "Interval in minutes", "Daily", "Weekdays", "Weekly"};
    private static final DateTimeFormatter ISO = new DateTimeFormatterBuilder().appendInstant(3).toFormatter();
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("EEE, d MMM uuuu");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm");
    private final Activity activity;
    private final Design d;
    private final Function<String,String> device;
    private final Send send;
    private final Runnable showSchedules;
    private final Consumer<String> openGoal;
    private Dialog picker;
    private JSONArray items = new JSONArray();

    ScheduleViews(Activity activity, Design d, Function<String,String> device, Send send,
                  Runnable showSchedules, Consumer<String> openGoal) {
        this.activity = activity;
        this.d = d;
        this.device = device;
        this.send = send;
        this.showSchedules = showSchedules;
        this.openGoal = openGoal;
    }

    void update(JSONObject state) {
        JSONArray schedules = state.optJSONArray("schedules");
        items = schedules == null ? new JSONArray() : schedules;
    }

    void close() { if (picker != null) picker.dismiss(); }
    int count() { return items.length(); }
    String signature() { return items.toString(); }

    void edit(LinearLayout page, JSONObject goal) {
        new Form(page, goal);
    }

    private static String cadence(String key, int minutes) {
        if ("interval".equals(key)) return "Every " + minutes + " minutes";
        for (int i = 0; i < MODES.length; i++) if (MODES[i].equals(key)) return LABELS[i];
        return key;
    }

    private static String when(String iso, String zone) {
        try {
            ZonedDateTime local = Instant.parse(iso).atZone(ZoneId.of(zone));
            return DAY.format(local) + " · " + TIME.format(local);
        } catch (Exception invalid) { return iso; }
    }

    private String plan(JSONObject goal) {
        boolean write = "write".equals(goal.optString("mode"));
        StringBuilder result = new StringBuilder();
        if (write) result.append(goal.optString("brief")).append("\n\n");
        JSONArray steps = goal.optJSONArray("steps");
        if (steps != null) for (int i = 0; i < steps.length(); i++) {
            JSONObject step = steps.optJSONObject(i);
            if (step == null) continue;
            result.append(i+1).append(". ").append(step.optString("title"));
            if (!write) result.append("  →  ").append(device.apply(step.optString("target", goal.optString("target"))));
            result.append("\n");
        }
        return result.append(write ? "\nWriting runs automatically. Check the draft in Goals." :
                "\nEach device action waits for approval on the receiving device.").toString();
    }

    private final class Form {
        private final ZoneId zone = ZoneId.systemDefault();
        private LocalDateTime local = LocalDateTime.now(zone).plusMinutes(15).withSecond(0).withNano(0);
        private final EditText title, minutes;
        private final Button repeat, day, time;
        private final JSONObject goal;
        private int mode;

        Form(LinearLayout page, JSONObject source) {
            goal = source;
            d.add(page, d.label("New schedule", 29, INK, true), 4);
            d.add(page, d.label("The coordinator saves a copy of this plan and runs it while Luma is open.", 15, MUTED, false), 9);
            LinearLayout form = d.card();
            d.add(form, d.label("Schedule name", 14, MUTED, true), 0);
            title = d.field("Morning planning", 60);
            title.setSingleLine();
            title.setText("write".equals(goal.optString("mode")) ? "Writing session" : "Routine on " + device.apply(goal.optString("target")));
            title.setSelectAllOnFocus(true);
            d.add(form, title, 0);
            d.add(form, d.label("First run · " + zone.getId(), 14, MUTED, true), 11);
            day = d.button(DAY.format(local), INK, SOFT, v -> date());
            time = d.button(TIME.format(local), INK, SOFT, v -> clock());
            LinearLayout row = d.layout(true);
            d.inline(row, day, 0, true);
            d.inline(row, time, 7, false);
            d.add(form, row, 8);
            d.add(form, d.label("Repeat", 14, MUTED, true), 16);
            repeat = d.button("Once  ▾", INK, SOFT, v -> choose());
            d.add(form, repeat, 8);
            minutes = d.field("Minutes between runs", 5);
            minutes.setInputType(InputType.TYPE_CLASS_NUMBER);
            minutes.setText("30");
            minutes.setSelectAllOnFocus(true);
            minutes.setContentDescription("Minutes between runs, from 5 to 10080");
            minutes.setVisibility(View.GONE);
            d.add(form, minutes, 6);
            d.add(page, form, 16);
            d.add(page, d.label("Plan", 19, INK, true), 23);
            d.add(page, d.label(plan(goal), 15, INK, false), 10);
            d.add(page, d.button("Review schedule", WHITE, TEAL, v -> preview()), 19);
        }

        private void date() {
            picker = new DatePickerDialog(activity, (v, year, month, date) -> {
                local = LocalDateTime.of(year, month + 1, date, local.getHour(), local.getMinute());
                day.setText(DAY.format(local));
            }, local.getYear(), local.getMonthValue()-1, local.getDayOfMonth());
            picker.show();
        }

        private void clock() {
            picker = new TimePickerDialog(activity, (v, hour, minute) -> {
                local = local.withHour(hour).withMinute(minute);
                time.setText(TIME.format(local));
            }, local.getHour(), local.getMinute(), true);
            picker.show();
        }

        private void choose() {
            picker = new AlertDialog.Builder(activity).setTitle("Repeat")
                .setSingleChoiceItems(LABELS, mode, (a, index) -> {
                    mode = index;
                    boolean interval = "interval".equals(MODES[mode]);
                    repeat.setText((interval ? "Interval in minutes" : LABELS[mode]) + "  ▾");
                    minutes.setVisibility(interval ? View.VISIBLE : View.GONE);
                    a.dismiss();
                }).setNegativeButton("Cancel", null).show();
        }

        private void preview() {
            String name = title.getText().toString().trim(), cadence = MODES[mode];
            if (name.isEmpty()) { title.setError("Enter a schedule name."); return; }
            if (name.contains("luma://pair")) { title.setError("Keep pairing links private."); return; }
            if (zone.getRules().getValidOffsets(local).isEmpty()) {
                toast("This time is skipped by a clock change. Pick another time."); return;
            }
            ZonedDateTime first = local.atZone(zone);
            if (!first.toInstant().isAfter(Instant.now())) { toast("Choose a future date and time."); return; }
            if ("weekdays".equals(cadence) && first.getDayOfWeek().getValue() > 5) {
                toast("Choose Monday through Friday for the first run."); return;
            }
            int interval = 0;
            if ("interval".equals(cadence)) {
                try { interval = Integer.parseInt(minutes.getText().toString().trim()); }
                catch (NumberFormatException ignored) { }
                if (interval < 5 || interval > 10080) { minutes.setError("Use 5 to 10,080 minutes."); return; }
            }
            Map<String,Object> command = new HashMap<>();
            command.put("op","create");
            command.put("goalId", goal.optString("id"));
            command.put("name", name);
            command.put("cadence", cadence);
            command.put("minutes", interval);
            command.put("autoRun", false);
            command.put("firstAt", ISO.format(first.toInstant()));
            command.put("timeZone", zone.getId());
            String summary = name + "\n" + cadence(cadence, interval) + "\n" + DAY.format(first)
                    + " · " + TIME.format(first) + "\n" + zone.getId() + "  " + first.getOffset() + "\n\n" + plan(goal);
            picker = new AlertDialog.Builder(activity).setTitle("Create this schedule?")
                .setMessage(summary)
                .setPositiveButton("Create", (a,w) -> send.post(new JSONObject(command), () -> {
                    toast("Schedule created");
                    showSchedules.run();
                }))
                .setNegativeButton("Edit", null).show();
        }
    }

    void list(LinearLayout page, JSONArray goals) {
        d.add(page, d.label("Schedules", 29, INK, true), 4);
        d.add(page, d.label("Keep Luma running on the coordinator. Runs appear in Goals. Finish active or blocked runs before starting another.", 15, MUTED, false), 10);
        if (items.length() == 0) {
            LinearLayout card = d.card();
            d.add(card, d.label("Schedule your first goal", 17, INK, true), 0);
            d.add(card, d.label("Open a saved preview, a goal ready for review or a completed goal and tap Schedule.", 15, MUTED, false), 8);
            d.add(page, card, 19);
        }
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String zone = item.optString("timeZone"), status = item.optString("status");
            boolean active = "active".equals(status), paused = "paused".equals(status);
            LinearLayout card = d.card();
            d.add(card, d.label((active ? "Active" : paused ? "Paused" : "Finished") + "  ·  " +
                    cadence(item.optString("cadence"), item.optInt("minutes")), 14, active ? TEAL : MUTED, true), 0);
            d.add(card, d.label(item.optString("name"), 19, INK, true), 7);
            if (active && !item.optString("nextAt").isEmpty())
                d.add(card, d.label("Next  ·  " + when(item.optString("nextAt"), zone), 14, INK, false), 9);
            if (!item.optString("lastAt").isEmpty())
                d.add(card, d.label("Last  ·  " + when(item.optString("lastAt"), zone), 14, MUTED, false), 5);
            d.add(card, d.label(zone, 13, MUTED, false), 4);
            if (!item.optString("lastResult").isEmpty())
                d.add(card, d.label(item.optString("lastResult"), 14, INK, false), 10);
            String lastGoal = item.optString("lastGoalId");
            boolean inProgress = false;
            for (int j = 0; j < goals.length(); j++) {
                JSONObject run = goals.optJSONObject(j);
                if (run == null || !lastGoal.equals(run.optString("id"))) continue;
                inProgress = "active".equals(run.optString("state")) || "blocked".equals(run.optString("state"));
                d.add(card, d.button(inProgress ? "Review current run" : "View last run", TEAL, MINT, v -> openGoal.accept(lastGoal)), 11);
                break;
            }
            LinearLayout row = d.layout(true);
            if (!inProgress) d.inline(row, d.button("Run now", WHITE, TEAL, v -> confirm(item, "run")), 0, true);
            if (active || paused) d.inline(row, d.button(active ? "Pause" : "Resume", INK, SOFT,
                    v -> action(item, active ? "pause" : "resume")), 8, true);
            if (row.getChildCount() > 0) d.add(card, row, 12);
            d.add(card, d.button("Delete schedule", RUST, SOFT, v -> confirm(item, "remove")), 8);
            d.add(page, card, 15);
        }
        if (items.length() > 0)
            d.add(page, d.label("Pausing or deleting a schedule does not stop work already in progress.", 14, MUTED, false), 13);
    }

    private void confirm(JSONObject item, String op) {
        boolean remove = "remove".equals(op);
        JSONObject template = item.optJSONObject("template");
        String summary = template == null ? "Writing runs automatically. Device actions still need approval." : plan(template);
        picker = new AlertDialog.Builder(activity)
            .setTitle(remove ? "Delete schedule?" : "Run saved plan now?")
            .setMessage(item.optString("name") + "\n\n" + (remove ?
                "Future runs will stop. Runs already started remain in Goals." :
                summary))
            .setPositiveButton(remove ? "Delete" : "Run now", (a,w) -> action(item,op))
            .setNegativeButton("Cancel", null).show();
    }

    private void action(JSONObject item, String op) {
        Map<String,String> command = new HashMap<>();
        command.put("id",item.optString("id"));
        command.put("op",op);
        send.post(new JSONObject(command), () -> toast("run".equals(op) ? "Check Goals for this run." : "Schedule updated"));
    }

    private void toast(String text) { Toast.makeText(activity, text, Toast.LENGTH_LONG).show(); }
}
