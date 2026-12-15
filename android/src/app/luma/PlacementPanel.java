package app.luma;

import static app.luma.Design.*;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.function.Function;
import org.json.JSONArray;
import org.json.JSONObject;

/** A suggestion waits for the sender. It never changes the composer's default device. */
final class PlacementPanel {
    interface Choice {
        void accept(String id, String target, boolean approve);
    }

    final LinearLayout view;
    private final Design d;
    private final Function<String, String> name;
    private final Function<String, JSONObject> device;
    private final Choice choose;
    private String shown;

    PlacementPanel(Design d, Function<String, String> name, Function<String, JSONObject> device,
                   Choice choose) {
        this.d = d;
        this.name = name;
        this.device = device;
        this.choose = choose;
        view = d.layout(false);
        hide();
    }

    void hide() {
        shown = null;
        view.removeAllViews();
        view.setVisibility(View.GONE);
    }

    void update(JSONObject state) {
        JSONObject pool = state.optJSONObject("pool");
        JSONArray offers = pool == null ? null : pool.optJSONArray("offers");
        if (offers == null || offers.length() == 0) { hide(); return; }
        String key = offers.toString() + state.optJSONArray("devices");
        if (key.equals(shown)) return;
        shown = key;
        view.removeAllViews();
        for (int i = offers.length() - 1; i >= 0; --i) {
            JSONObject offer = offers.optJSONObject(i);
            if (offer == null) continue;
            String original = offer.optString("original"), id = offer.optString("id");
            if (original.isEmpty() || id.isEmpty()) continue;
            LinearLayout card = d.card();
            d.add(card, d.label("Choose a device", 14, TEAL, true), 0);
            d.add(card, d.label(offer.optString("summary"), 18, INK, true), 6);
            String alternative = offer.optString("alternative", "");
            JSONObject other = device.apply(alternative), account = state.optJSONObject("account");
            boolean canRun = Boolean.TRUE.equals(offer.opt("autoRun")) && other != null && !original.equals(alternative)
                    && other.optBoolean("online") && !other.optBoolean("shared") && account != null
                    && !account.optString("id").isEmpty() && account.optString("id").equals(other.optString("accountId"));
            String detail = canRun ? "Approve now to skip a second review, or send for approval on the receiving device."
                    : "The receiving device still needs to approve this request.";
            d.add(card, d.label(name.apply(original) + " is near its limit. " + detail, 14, MUTED, false), 6);
            if (canRun) {
                Button run = d.button("Approve & run on " + name.apply(alternative), WHITE, TEAL,
                        v -> choose.accept(id, alternative, true));
                run.setSingleLine(false);
                d.add(card, run, 10);
                Button manual = d.button("Send for review · " + name.apply(alternative), TEAL, MINT,
                        v -> choose.accept(id, alternative, false));
                manual.setSingleLine(false);
                d.add(card, manual, 10);
            } else if (!alternative.isEmpty()) destination(card, id, alternative, true);
            destination(card, id, original, false);
            LinearLayout footer = d.layout(true);
            String deadline = Instant.ofEpochMilli(offer.optLong("expires")).atZone(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("HH:mm:ss"));
            d.inline(footer, d.label("Expires at " + deadline, 13, MUTED, false), 0, true);
            d.inline(footer, d.button("Discard", RUST, WHITE, v -> choose.accept(id, null, false)), 4, false);
            d.add(card, footer, 7);
            d.add(view, card, 12);
        }
        view.setVisibility(View.VISIBLE);
    }

    private void destination(LinearLayout card, String id, String target, boolean alternate) {
        JSONObject machine = device.apply(target);
        if (machine == null) return;
        boolean online = machine.optBoolean("online");
        String prefix = !online ? "Offline" : alternate ? "Send instead to" : "Keep original";
        Button action = d.button(prefix + " · " + name.apply(target),
                alternate ? WHITE : INK, alternate ? TEAL : SOFT, v -> choose.accept(id, target, false));
        action.setSingleLine(false);
        action.setEnabled(online);
        action.setAlpha(online ? 1 : 0.55f);
        d.add(card, action, 10);
    }
}
