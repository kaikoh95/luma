package app.luma;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.AlarmClock;
import java.io.IOException;
import org.json.JSONArray;
import org.json.JSONObject;

/** Deliberately small native action set. Requests never supply an intent action or package. */
final class Actions {
    // Pairing and authenticated foreground reports run on a worker thread.
    static void discover(Context context, JSONObject report) throws Exception {
        JSONArray features = capabilities(context);
        boolean gemini = OnDeviceModel.check(false) == PhoneAI.State.AVAILABLE;
        if (gemini) features.put("ask_ai");
        report.put("capabilities", features).put("mobileAI", new JSONObject().put("gemini", gemini))
                .put("phoneScreen", context.getSystemService(android.media.projection.MediaProjectionManager.class) != null);
    }

    static JSONArray capabilities(Context context) {
        JSONArray result = new JSONArray().put("note").put("clipboard");
        if (canOpen(context, timer(60))) result.put("timer");
        if (canOpen(context, maps("park"))) result.put("maps");
        if (canOpen(context, browser("https://example.com"))) result.put("open_url");
        return result;
    }

    private static boolean canOpen(Context context, Intent intent) {
        try { return intent.resolveActivity(context.getPackageManager()) != null; }
        catch (SecurityException restricted) { return false; }
    }

    private static Intent timer(int seconds) {
        return new Intent(AlarmClock.ACTION_SET_TIMER)
                .putExtra(AlarmClock.EXTRA_LENGTH, seconds)
                .putExtra(AlarmClock.EXTRA_SKIP_UI, false);
    }

    private static Intent browser(String address) {
        return new Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE);
    }

    private static Intent maps(String query) {
        return new Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=" + Uri.encode(query)));
    }

    private static SharedPreferences notebook(Context context) {
        return context.getSharedPreferences("local_notes", Context.MODE_PRIVATE);
    }

    static JSONArray notes(Context context) {
        try { return new JSONArray(notebook(context).getString("notes", "[]")); }
        catch (Exception invalid) { return new JSONArray(); }
    }

    static void clearNotes(Context context) { notebook(context).edit().clear().apply(); }

    static void copy(Context context, String value) {
        context.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Luma", value));
    }

    /** Remote action labels stay separate from the local execution allowlist. */
    static String capabilityList(JSONArray capabilities) {
        StringBuilder labels = new StringBuilder();
        if (capabilities == null) return "";
        for (int i = 0; i < capabilities.length(); i++) {
            String label;
            switch (capabilities.optString(i)) {
                case "note": label = "Notes"; break;
                case "timer": label = "Timers"; break;
                case "clipboard": label = "Clipboard writes"; break;
                case "open_url": label = "Open links"; break;
                case "browse": label = "Open in browser"; break;
                case "maps": label = "Maps"; break;
                case "ask_ai": label = "On-device AI"; break;
                case "launch": label = "Open apps"; break;
                case "reminder": label = "Reminders"; break;
                case "volume": label = "Volume"; break;
                case "window": label = "Windows"; break;
                case "shortcut": label = "Shortcuts"; break;
                default: continue;
            }
            if (labels.length() > 0) labels.append(" · ");
            labels.append(label);
        }
        return labels.toString();
    }

    static String title(String action) {
        switch (action) {
            case "note": return "Save a note in Luma";
            case "clipboard": return "Replace the clipboard";
            case "timer": return "Send timer to Clock";
            case "maps": return "Search in Maps";
            case "open_url": return "Open an HTTPS link";
            case "ask_ai": return "Ask Gemini Nano on this phone";
            default: return null;
        }
    }

    static String run(Activity activity, JSONObject job) throws Exception {
        String value = job.getString("value");
        if (value.trim().isEmpty()) throw new IllegalArgumentException();
        switch (job.getString("action")) {
            case "note":
                JSONArray notes = notes(activity).put(value);
                if (!notebook(activity).edit().putString("notes", notes.toString()).commit())
                    throw new IOException();
                return "Saved in Luma notes on this phone.";
            case "clipboard":
                copy(activity, value);
                return "Copied to this phone’s clipboard.";
            case "timer":
                int seconds = Integer.parseInt(value);
                if (seconds < 1 || seconds > 86400) throw new IllegalArgumentException();
                activity.startActivity(timer(seconds).putExtra(AlarmClock.EXTRA_SKIP_UI, Boolean.TRUE.equals(job.opt("accountRun"))));
                return "Sent to Clock. Check Clock to confirm the timer.";
            case "maps":
                activity.startActivity(maps(value));
                return "Handed the search to a maps app.";
            case "open_url":
                Pairing.https(value);
                activity.startActivity(browser(value));
                return "Handed the link to Android.";
            default: throw new IllegalArgumentException();
        }
    }
}
