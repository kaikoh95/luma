package app.luma;

import static app.luma.Design.*;
import android.app.Activity;
import android.app.AlertDialog;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import java.util.LinkedHashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Manage only the current installation. A grant allows requests, never execution. */
final class SharingScreen {
    interface Save { void post(String accountId, JSONArray permissions, Runnable success); }
    private final Activity activity;
    private final Design d;
    private final Save save;
    private final String origin;
    private final boolean tailnet;
    private JSONObject me, phone;
    private JSONArray accounts, shares;
    private String editing = "", revision = "";
    private AlertDialog dialog, confirmation;
    private LinearLayout body;
    private ScrollView scroll;
    private boolean offline;
    private TextView notice;

    SharingScreen(Activity activity, Design d, String origin, Save save) {
        this.activity = activity;
        this.d = d;
        this.origin = origin;
        this.save = save;
        tailnet = Pairing.isTailnet(java.net.URI.create(origin).getHost());
    }

    void update(JSONObject state) {
        me = state.optJSONObject("account");
        accounts = state.optJSONArray("accounts");
        shares = state.optJSONArray("shares");
        phone = find(state.optJSONArray("devices"), state.optString("self"));
        if (offline) { offline = false; status(""); }
        if (!available()) { close(); return; }
        String next = me.toString() + accounts + shares + phone.optJSONArray("capabilities");
        if (next.equals(revision)) return;
        revision = next;
        if (dialog == null || !dialog.isShowing()) return;
        if (confirmation != null) confirmation.dismiss();
        boolean editingChanged = !editing.isEmpty();
        list();
        if (editingChanged) status("The account list or permissions changed. Review the current access.");
    }

    void offline() {
        offline = true;
        status("Coordinator offline. Reconnect to change access.");
    }

    void status(String text) {
        if (notice == null) return;
        notice.setText(text);
        notice.setVisibility(text.isEmpty() ? android.view.View.GONE : android.view.View.VISIBLE);
    }

    private boolean available() {
        return me != null && phone != null && accounts != null && shares != null;
    }

    String accountName() { return me == null ? "" : me.optString("name"); }

    void close() {
        if (confirmation != null) confirmation.dismiss();
        if (dialog != null) dialog.dismiss();
    }

    void open() {
        if (!available()) { toast("Connect to your coordinator to load your account."); return; }
        scroll = new ScrollView(activity);
        body = d.layout(false);
        d.pad(body, 20, 10);
        scroll.addView(body);
        dialog = new AlertDialog.Builder(activity).setTitle("Account & sharing")
            .setView(scroll).setPositiveButton("Done", null).create();
        dialog.setOnDismissListener(evt -> {
            if (evt == dialog) { dialog = null; notice = null; body = null; scroll = null; }
        });
        list();
        dialog.show();
    }

    private static JSONObject find(JSONArray items, String id) {
        if (items == null) return null;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) return item;
        }
        return null;
    }

    private Set<String> grant(String accountId) {
        Set<String> enabled = new LinkedHashSet<>();
        for (int i = 0; i < shares.length(); i++) {
            JSONObject grant = shares.optJSONObject(i);
            if (grant == null || !phone.optString("id").equals(grant.optString("deviceId"))
                    || !accountId.equals(grant.optString("accountId"))) continue;
            JSONArray caps = grant.optJSONArray("capabilities");
            if (caps != null) for (int j = 0; j < caps.length(); j++) enabled.add(caps.optString(j));
        }
        return enabled;
    }

    private void reset() {
        body.removeAllViews();
        notice = d.label("", 14, RUST, false);
        d.add(body, notice, 0);
        status(offline ? "Coordinator offline. Reconnect to change access." : "");
        scroll.scrollTo(0, 0);
    }

    private void list() {
        reset();
        editing = "";
        LinearLayout identity = d.card();
        identity.setBackground(d.shape(MINT, 20, false));
        d.add(identity, d.label("owner".equals(me.optString("role")) ? "Owner account" : "Member account", 13, TEAL, true), 0);
        d.add(identity, d.label(accountName(), 22, INK, true), 5);
        d.add(identity, d.label(phone.optString("name") + "  ·  " + (Pairing.CLOUD.equals(origin) ? "Luma sync" : tailnet ? "Tailscale" : "Local network"), 14, MUTED, false), 5);
        d.add(identity, d.label(origin, 13, MUTED, false), 3);
        if (Pairing.CLOUD.equals(origin)) {
            d.add(identity, d.label("Luma sync excludes shared clipboard history, file transfers and screen control. Unpair and use a Wi-Fi or Tailscale invitation for a direct connection.", 14, MUTED, false), 9);
        }
        d.add(body, identity, 7);
        d.add(body, d.label("Share this phone", 20, INK, true), 21);
        d.add(body, d.label("Choose which actions another account can request. This phone always asks you to approve. Clipboard history stays within your account.", 14, MUTED, false), 7);
        int others = 0;
        for (int i = 0; i < accounts.length(); i++) {
            JSONObject account = accounts.optJSONObject(i);
            if (account == null || account.optString("id").equals(me.optString("id"))) continue;
            others++;
            int count = grant(account.optString("id")).size();
            LinearLayout row = d.card();
            d.add(row, d.label(account.optString("name"), 18, INK, true), 0);
            d.add(row, d.label(count == 0 ? "No access" : count + (count == 1 ? " allowed action" : " allowed actions"), 14, MUTED, false), 3);
            d.add(row, d.button(count > 0 ? "Manage access" : "Choose actions", TEAL, MINT, v -> edit(account)), 11);
            d.add(body, row, 12);
        }
        if (others == 0) d.add(body, d.label("Create another account on the coordinator to share this device.", 15, TEAL, true), 17);
        d.add(body, d.label("Manage account names and pairing invitations on the coordinator.", 13, MUTED, false), 14);
    }

    private void edit(JSONObject account) {
        reset();
        editing = account.optString("id");
        String recipient = account.optString("name");
        d.add(body, d.button("‹  All accounts", TEAL, MINT, v -> list()), 6);
        d.add(body, d.label("Requests from " + recipient, 20, INK, true), 18);
        d.add(body, d.label("Any device on this account can request the actions you choose. You review each request before it runs.", 14, MUTED, false), 6);
        Set<String> current = grant(editing);
        Set<String> chosen = new LinkedHashSet<>();
        JSONArray caps = phone.optJSONArray("capabilities");
        LinearLayout options = d.card();
        if (caps != null) for (int i = 0; i < caps.length(); i++) {
            String key = caps.optString(i);
            if ("ask_ai".equals(key)) continue; // Local inference is owner-only.
            String title = Actions.title(key);
            if (title == null) continue;
            Switch toggle = new Switch(activity);
            toggle.setText(title);
            toggle.setTextColor(INK);
            toggle.setTextSize(15);
            toggle.setMinHeight(d.dp(54));
            toggle.setSwitchPadding(d.dp(9));
            toggle.setChecked(current.contains(key));
            if (toggle.isChecked()) chosen.add(key);
            toggle.setOnCheckedChangeListener((v, enabled) -> {
                if (enabled) chosen.add(key);
                else chosen.remove(key);
            });
            d.add(options, toggle, 0);
        }
        d.add(body, options, 14);
        d.add(body, d.button("Save access", WHITE, TEAL, v -> {
            if (chosen.isEmpty() && current.isEmpty()) { status("Choose at least one action."); return; }
            if (chosen.equals(current)) { list(); return; }
            if (chosen.isEmpty()) revoke(recipient);
            else submit(new JSONArray(chosen));
        }), 14);
        if (!current.isEmpty()) d.add(body, d.button("Revoke access", RUST, SOFT, v -> revoke(recipient)), 8);
    }

    private void revoke(String recipient) {
        confirmation = new AlertDialog.Builder(activity).setTitle("Revoke access?")
                .setMessage(recipient + " will no longer be able to send requests to this phone.")
                .setNegativeButton("Keep access", null)
                .setPositiveButton("Revoke", (a,w) -> submit(new JSONArray())).show();
    }

    private void submit(JSONArray caps) {
        if (offline || editing.isEmpty()) { toast("Reconnect before changing access."); return; }
        save.post(editing, caps, () -> {
            close();
            toast(caps.length() == 0 ? "Access revoked" : "Access saved");
        });
    }

    private void toast(String msg) { Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show(); }
}
