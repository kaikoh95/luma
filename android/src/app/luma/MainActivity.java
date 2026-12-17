package app.luma;

import static app.luma.Design.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import javax.net.ssl.SSLException;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ProgressWatch progress = new ProgressWatch(ui, this::showProgress, this::finishProgress);
    private boolean ownerSynced, checkpointPending;
    private final Runnable tick = this::refresh;
    private Design d;
    private Workspace workspace;
    private ScrollView scroll;
    private LinearLayout page, suggestions, feed;
    private TextView connection, reply;
    private Button targetButton, submit, chatButton, agentButton;
    private LinearLayout modeBar;
    private TextView agentHint;
    private ChatSession.Modes modes;
    private boolean modeLoaded, newConversation, agentEnabled, startInAgent, agentExternal;
    private String agentLabel = "", agentRevision = "";
    private String restoredDraftChat;
    private boolean restoredDraftAgent;
    private EditText invite, composer;
    private Hub hub;
    private final ResourceReporter resources = new ResourceReporter();
    private ClipboardHistory clipboard;
    private GoalsScreen goals;
    private UsageScreen usage;
    private ChatPanel chats;
    private String displayedTurn = "", readingTurn = "";
    private int turnRevision;
    private String chatId;
    private String accountId = "";
    private SharingScreen sharing;
    private PlacementPanel placement;
    private TextView targetContext;
    private AlertDialog approval, settingsMenu;
    private ScreenLink pendingScreen;
    private LumaCharacter character;
    private JSONArray devices = new JSONArray(), jobs = new JSONArray();
    private String target = "", invitation = "", draft = "", shownJobs, shownSuggestions;
    private String rememberedReply = "";
    private boolean ready, active, working, polling, composeOnOpen;
    private int historyLimit = 12;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        d = new Design(this);
        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        page = d.layout(false);
        page.setFocusableInTouchMode(true);
        scroll.addView(page, new ScrollView.LayoutParams(MATCH, WRAP));
        workspace = new Workspace(this, d, scroll);
        setContentView(workspace.root);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            workspace.root.setOnApplyWindowInsetsListener((v, w) -> {
                Insets i = w.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        scroll.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
            int gap = Math.max(d.dp(21), (r - l - d.dp(560)) / 2);
            page.setPadding(gap, d.dp(17), gap, d.dp(42));
        });
        if (state != null) {
            draft = state.getString("draft", "");
            target = state.getString("target", "");
            restoredDraftChat = state.getString("draftChat");
            restoredDraftAgent = state.getBoolean("draftAgent");
        }
        Intent intent = getIntent();
        boolean nativeEntry = Intent.ACTION_VIEW.equals(intent.getAction()) ||
                Intent.ACTION_SEND.equals(intent.getAction()) || LumaWidget.COMPOSE.equals(intent.getAction());
        workspace.select(!nativeEntry && (state == null || state.getBoolean("workspace", true)));
        readIntent(intent);
        IO.execute(() -> {
            ClipProvider.cleanUp(getApplicationContext());
            try {
                Hub saved = Hub.load(getApplicationContext());
                ui.post(() -> loaded(saved));
            } catch (Exception invalid) {
                Hub.clear(getApplicationContext());
                ClipProvider.clear(getApplicationContext());
                ui.post(() -> {
                    loaded(null);
                    toast("The saved connection is unavailable. Pair with your coordinator again.");
                });
            }
        });
    }

    @Override public boolean dispatchKeyEvent(android.view.KeyEvent event) {
        if (clipboard != null && !workspace.selected() && event.getKeyCode() == android.view.KeyEvent.KEYCODE_V
                && event.isAltPressed() && event.isShiftPressed() && !event.isCtrlPressed() && !event.isMetaPressed()) {
            if (event.getAction() == android.view.KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0)
                clipboard.openQuick();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("workspace", workspace.selected());
        state.putString("draft", composer == null ? draft : composer.getText().toString());
        state.putString("target", target);
        if (modeLoaded && composer != null && composer.length() > 0) {
            state.putString("draftChat", chatId);
            // A typed prefix is already in the draft. Remember the choice under it.
            state.putBoolean("draftAgent", modes.agent(""));
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (workspace.screen.result(requestCode, resultCode, data)) return;
        if (workspace.documentResult(requestCode, resultCode, data)) return;
        if (clipboard != null) clipboard.documentResult(requestCode, resultCode, data);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        workspace.screen.permission(requestCode);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        readIntent(intent);
    }

    private void readIntent(Intent intent) {
        if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            String raw = intent.getDataString();
            ScreenLink screen = ScreenLink.parse(raw);
            String universe = ScreenLink.universeNode(raw);
            if (screen != null) {
                dismissPanels();
                workspace.select(screen.workspace != null, screen);
                pendingScreen = screen;
                composeOnOpen = false;
                if (screen.workspace != null) pendingScreen = null;
                showPendingScreen();
            } else if (universe != null) {
                dismissPanels();
                workspace.openUniverseNode(universe);
                pendingScreen = null;
                composeOnOpen = false;
            } else if (raw != null && raw.startsWith("luma://pair?")) {
                workspace.select(false);
                // An invitation fills a field only. Pairing still requires two explicit taps.
                pendingScreen = null;
                if (hub != null) toast("Already paired. Disconnect before switching accounts or coordinators.");
                else {
                    try {
                        Pairing.parse(raw);
                        invitation = raw;
                        if (invite != null) invite.setText(invitation);
                    } catch (Exception badLink) { toast("Use a complete pairing invitation from your coordinator."); }
                }
            }
        }
        if (LumaWidget.COMPOSE.equals(intent.getAction()) || Intent.ACTION_SEND.equals(intent.getAction())) {
            // A widget opens a draft only. Leave any pending review for a later tap.
            workspace.select(false);
            pendingScreen = null;
            dismissPanels();
        }
        if (Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())) {
            CharSequence shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (shared != null) receiveText(shared.toString().trim());
        }
        if (LumaWidget.COMPOSE.equals(intent.getAction())) {
            composeOnOpen = true;
            focusIfRequested();
        }
        setIntent(new Intent(this, MainActivity.class));
    }

    private void dismissPanels() {
        if (settingsMenu != null) settingsMenu.dismiss();
        if (usage != null) usage.close();
        if (chats != null) chats.close();
        if (approval != null) approval.dismiss();
        if (goals != null) goals.close();
        if (clipboard != null) clipboard.dismiss();
        if (sharing != null) sharing.close();
    }

    /** Wait for connection restoration and the first account snapshot on a cold launch. */
    private void showPendingScreen() {
        ScreenLink screen = pendingScreen;
        if (screen == null || !ready || !active || working || isFinishing() || isDestroyed()) return;
        if (screen.needsState && hub != null && !goals.entry.isEnabled()) return;
        pendingScreen = null;
        if (screen == ScreenLink.PAIR && hub != null) {
            toast("Already paired. Disconnect before switching accounts or coordinators.");
            return;
        }
        dismissPanels();
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(page.getWindowToken(), 0);
        page.requestFocus();
        scroll.scrollTo(0, 0);
        if (screen.needsState && hub == null) {
            toast("Connect to your coordinator to open this screen.");
            return;
        }
        switch (screen) {
            case SETTINGS: settings(); break;
            case USAGE: usage.open(); break;
            case GOALS: goals.browse(false); break;
            case SCHEDULES: goals.browse(true); break;
            case CLIPBOARD:
                clipboard.open();
                break;
            case HOME:
            case PAIR: break;
        }
    }

    private void receiveText(String text) {
        if (text.isEmpty()) return;
        if (text.equalsIgnoreCase("Agent:")) { toast("Describe a task after Agent:"); focusComposer(); return; }
        if (text.contains("luma://pair")) {
            if (hub == null && text.startsWith("luma://pair?")) {
                invitation = text;
                if (invite != null) invite.setText(text);
            } else toast("Pairing links are private. Use one in the connection screen.");
            return;
        }
        if (text.length() > 1795) { toast("Share up to 1,795 characters at once."); return; }
        String prefix;
        try { Pairing.https(text); prefix = "Open "; }
        catch (Exception notLink) { prefix = "Note "; }
        String request = prefix + text;
        if (composer != null && composer.length() > 0) {
            new AlertDialog.Builder(this).setTitle("Replace the current draft?")
                .setMessage(request).setPositiveButton("Replace", (dialog, which) -> fillDraft(request))
                .setNegativeButton("Keep draft", null).show();
        } else fillDraft(request);
    }

    private void fillDraft(String text) {
        draft = text;
        composeOnOpen = true;
        if (composer != null) {
            composer.setText(text);
            composer.setSelection(composer.length());
            focusIfRequested();
        }
    }

    private void loaded(Hub saved) {
        if (isDestroyed() || isFinishing()) return;
        ready = true;
        hub = saved;
        if (hub == null) welcome();
        else home();
        showPendingScreen();
    }

    @Override protected void onResume() {
        super.onResume();
        workspace.resume();
        active = true;
        showPendingScreen();
        if (ready && hub != null) {
            refresh();
            focusIfRequested();
        }
    }

    @Override protected void onPause() {
        active = false;
        if (clipboard != null) clipboard.pause();
        workspace.preview.pause();
        workspace.pause();
        ownerSynced = false;
        if (chats != null) chats.busy(working, false);
        invalidateTurnRead();
        resources.pause();
        ui.removeCallbacks(tick);
        super.onPause();
    }

    private void header() {
        page.removeAllViews();
        scroll.scrollTo(0, 0);
        LinearLayout row = d.layout(true);
        character = new LumaCharacter(this);
        d.inline(row, d.label("Luma", 22, INK, true), 0, false);
        connection = d.label("", 13, TEAL, true);
        connection.setGravity(Gravity.END);
        d.inline(row, connection, 6, true);
        Button menu = d.button("•••", INK, SOFT, v -> settings());
        menu.setContentDescription("Notes and settings");
        d.inline(row, menu, 12, false);
        d.add(page, row, 0);
    }

    private void welcome() {
        composer = null;
        header();
        LinearLayout.LayoutParams art = new LinearLayout.LayoutParams(d.dp(120), d.dp(120));
        art.gravity = Gravity.CENTER_HORIZONTAL;
        page.addView(character, art);
        d.add(page, d.label("Pair this phone", 31, INK, true), 12);
        d.add(page, d.label("Pair to receive tasks here. Signing in to Workspace and connecting this phone are separate steps.", 16, MUTED, false), 9);
        LinearLayout card = d.card();
        d.add(card, d.label("Connect to your coordinator", 19, INK, true), 0);
        d.add(card, d.label("Use a Wi-Fi, Tailscale or Luma sync invitation. Scan your account’s QR with your camera or paste the link.", 15, MUTED, false), 6);
        invite = d.field("Paste pairing link", 2048);
        invite.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        invite.setSingleLine();
        invite.setSaveEnabled(false);
        invite.setText(invitation);
        invite.setBackground(d.shape(PAPER, 13, true));
        d.pad(invite, 13, 12);
        d.add(card, invite, 20);
        EditText phoneName = d.field("Name this phone", 40);
        phoneName.setText(Build.MODEL);
        phoneName.setSingleLine();
        phoneName.setBackground(d.shape(PAPER, 13, true));
        d.pad(phoneName, 13, 12);
        phoneName.setContentDescription("Phone name");
        d.add(card, phoneName, 10);
        submit = d.button("Connect", WHITE, TEAL, v -> pair(phoneName.getText().toString().trim()));
        d.add(card, submit, 15);
        d.add(page, card, 25);
        reply = d.label("Only use a private invitation for your account.", 14, MUTED, false);
        reply.setGravity(Gravity.CENTER);
        d.add(page, reply, 14);
        d.add(page, d.button("Review phone access", TEAL, SOFT, v -> phoneAccess()), 12);
        d.add(page, d.button("Check on-device AI", TEAL, MINT, v -> checkModel(false)), 8);
        page.requestFocus();
    }

    private void pair(String name) {
        if (working || hub != null) return;
        if (name.isEmpty()) { message("Give your phone a name first."); return; }
        final Pairing link;
        try { link = Pairing.parse(invite.getText().toString()); }
        catch (Exception invalid) { message("Paste the complete luma://pair link from your coordinator."); return; }
        String details = link.cloud()
                ? "The Luma sync relay can see routing and connection details. Content is encrypted between this phone and your coordinator.\n\n" : "";
        String access = "\n\nAccess on this phone\nLuma connects over the internet or your private network. Clock, maps and browser apps handle requests when available. The owner can send text to Gemini Nano when available. Replies return to the coordinator. You can skip widgets and decline requests from other accounts."
                + " Clipboard history and automatic sharing of copied items start off. Screen sharing requires approval on this phone.";
        new AlertDialog.Builder(this).setTitle(link.cloud() ? "Pair with Luma sync?" : "Pair with this coordinator?")
            .setMessage(link.origin + "\n\n" + details + "Confirm the address and account with the coordinator owner. The coordinator stores requests. While Luma is open, this phone shares core count, memory and storage readings. Supported requests from your account can run automatically, including clipboard writes." + access)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Pair", (dialog, which) -> work(() ->
                Hub.pair(getApplicationContext(), link, name), result -> {
                    hub = result;
                    home();
                })).show();
    }

    private void home() {
        invite = null;
        invitation = "";
        header();
        connection.setText("Connecting");
        d.add(page, workspace.preview.offer(), 8);
        LinearLayout greeting = d.layout(true);
        d.inline(greeting, d.label("What can I do?", 29, INK, true), 0, true);
        greeting.addView(character, new LinearLayout.LayoutParams(d.dp(84), d.dp(84)));
        d.add(page, greeting, 12);
        LinearLayout card = d.card();
        newConversation = !Hub.hasChat(this);
        chatId = Hub.chatId(getApplicationContext(), false);
        modes = Hub.chatModes(this);
        if (chatId.equals(restoredDraftChat) && !draft.isEmpty()) modes.restoreDraft(restoredDraftAgent);
        restoredDraftChat = null;
        modeLoaded = false;
        if (target.isEmpty()) target = Hub.chatTarget(getApplicationContext());
        if (target.isEmpty()) target = hub.id;
        usage = new UsageScreen(this, d, chatId, this::newChat);
        chats = new ChatPanel(this, d, chatId, this::name, this::openChat, this::newChat,
                this::stopTurn, this::pauseTurn, this::reviewTurn, () -> { if (goals != null) goals.browse(false); });
        d.add(card, chats.card, 0);
        modeBar = d.layout(true);
        modeBar.setBackground(d.shape(SOFT, 18, false));
        d.pad(modeBar, 3, 3);
        chatButton = modeButton("Chat", false);
        agentButton = modeButton("Agent", true);
        d.inline(modeBar, chatButton, 0, true);
        d.inline(modeBar, agentButton, 3, true);
        modeBar.setVisibility(View.GONE);
        d.add(card, modeBar, 8);
        d.add(card, usage.provider, 10);
        agentHint = d.label("", 14, TEAL, true);
        agentHint.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        agentHint.setVisibility(View.GONE);
        d.add(card, agentHint, 10);
        composer = d.field("Ask Luma anything…", 0);
        composer.setMinLines(2);
        composer.setGravity(Gravity.TOP | Gravity.START);
        composer.setText(draft);
        composer.setSelection(composer.length());
        composer.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence text, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence text, int start, int before, int count) { }
            @Override public void afterTextChanged(Editable text) { showMode(); }
        });
        d.add(card, composer, 8);
        LinearLayout commands = d.layout(true);
        targetButton = d.button("This phone  ▾", INK, SOFT, v -> chooseDevice());
        targetButton.setContentDescription("Choose a device");
        submit = d.button("Send  ↑", WHITE, TEAL, v -> ask());
        d.inline(commands, targetButton, 0, true);
        d.inline(commands, submit, 10, false);
        d.add(card, commands, 13);
        targetContext = d.label("", 13, TEAL, false);
        targetContext.setVisibility(View.GONE);
        d.add(card, targetContext, 11);
        d.add(page, card, 8);
        HorizontalScrollView scroller = new HorizontalScrollView(this);
        scroller.setHorizontalScrollBarEnabled(false);
        suggestions = d.layout(true);
        scroller.addView(suggestions);
        d.add(page, scroller, 12);
        placement = new PlacementPanel(d, this::name, this::device, this::choosePlacement);
        d.add(page, placement.view, 0);
        sharing = new SharingScreen(this, d, hub.origin, (accountId, caps, done) -> {
            Hub current = hub;
            if (current != null) work(() -> { current.share(accountId, caps); return true; }, ignored -> done.run());
        });
        connection.setMinHeight(d.dp(48));
        connection.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        connection.setMaxLines(2);
        connection.setEllipsize(android.text.TextUtils.TruncateAt.END);
        connection.setOnClickListener(v -> { if (sharing != null) sharing.open(); });
        goals = new GoalsScreen(this, d, () -> target, this::name, this::review, (op, id, mode, brief, device, done) -> {
            Hub current = hub;
            if (current != null) work(() -> current.goal(op, id, mode, brief, device), done);
        }, (command, done) -> {
            Hub current = hub;
            if (current != null) work(() -> { current.schedule(command); return true; }, ignored -> done.run());
        });
        clipboard = new ClipboardHistory(this, d, hub, this::refresh, (key, value, done) -> {
            Hub current = hub;
            if (current != null) work(() -> current.clipboard(key, value), response -> done.run());
        }, this::name, goals::fromClip, new ClipFiles.Worker() {
            @Override public <T> void perform(ClipFiles.Task<T> task, Consumer<T> success) {
                Hub current = hub;
                if (current == null || working) { toast("Finish the current task first."); return; }
                work(() -> task.run(current), success);
            }
        });
        LinearLayout shortcuts = d.layout(true);
        d.inline(shortcuts, goals.entry, 0, true);
        d.inline(shortcuts, clipboard.entry, 9, true);
        d.add(page, shortcuts, 12);
        LinearLayout chatLinks = d.layout(true);
        d.inline(chatLinks, usage.entry, 0, true);
        d.inline(chatLinks, chats.entry, 7, false);
        Button history = d.button("History", TEAL, MINT, v -> clipboard.openQuick());
        history.setContentDescription("Clipboard history");
        d.inline(chatLinks, history, 7, false);
        d.add(page, chatLinks, 8);
        reply = d.label("", 15, TEAL, false);
        reply.setBackground(d.shape(MINT, 17, false));
        d.pad(reply, 15, 12);
        reply.setVisibility(View.GONE);
        d.add(page, reply, 12);
        feed = d.layout(false);
        d.add(page, feed, 23);
        shownJobs = shownSuggestions = null;
        historyLimit = 12;
        page.requestFocus();
        refresh();
        focusIfRequested();
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (clipboard != null) clipboard.focus();
        if (hasFocus) followProgress();
        else progress.stop();
        if (hasFocus) focusIfRequested();
    }

    @Override protected void onDestroy() {
        if (clipboard != null) clipboard.close();
        workspace.screen.clear();
        workspace.preview.close();
        progress.close();
        workspace.destroy();
        ui.removeCallbacks(tick);
        dismissPanels();
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        if (!workspace.back()) super.onBackPressed();
    }

    private void focusIfRequested() {
        if (!active || !composeOnOpen || composer == null || !hasWindowFocus() || workspace.selected()) return;
        composeOnOpen = false;
        focusComposer();
    }

    private void focusComposer() {
        scroll.smoothScrollTo(0, 0);
        composer.requestFocus();
        composer.post(() -> { if (composer != null) getSystemService(InputMethodManager.class).showSoftInput(composer, 0); });
    }

    private void chooseDevice() {
        if (devices.length() == 0) { toast("Waiting for your coordinator."); return; }
        String[] labels = new String[devices.length()];
        int selected = -1;
        for (int i = 0; i < labels.length; i++) {
            JSONObject device = devices.optJSONObject(i);
            String id = device.optString("id");
            labels[i] = name(id) + (device.optBoolean("online") ? "" : "  ·  Offline");
            if (target.equals(id)) selected = i;
        }
        JSONArray snapshot = devices;
        new AlertDialog.Builder(this).setTitle("Send to")
            .setSingleChoiceItems(labels, selected, (dialog, which) -> {
                target = snapshot.optJSONObject(which).optString("id");
                Hub.selectChat(getApplicationContext(), chatId, target);
                updateTarget();
                dialog.dismiss();
            }).setNegativeButton("Cancel", null).show();
    }

    private JSONObject device(String id) {
        for (int i = 0; i < devices.length(); i++) {
            JSONObject obj = devices.optJSONObject(i);
            if (obj != null && id.equals(obj.optString("id"))) return obj;
        }
        return null;
    }

    private String name(String id) {
        if (hub != null && hub.id.equals(id)) return "This phone";
        JSONObject device = device(id);
        if (device == null) return "Unavailable device";
        String label = device.optString("name", "Device");
        return device.optBoolean("shared") ? device.optString("accountName") + " · " + label : label;
    }

    private String sender(JSONObject job) {
        if (hub != null && hub.id.equals(job.optString("from"))) return "This phone";
        String person = job.optString("fromAccountName"), device = job.optString("fromDeviceName");
        if (device.isEmpty()) return name(job.optString("from"));
        if (person.isEmpty()) return device;
        return person + " · " + ("This Mac".equals(device) ? "Mac" : device);
    }

    private void updateTarget() {
        JSONObject selected = device(target);
        if (selected == null) {
            targetButton.setText("Choose device  ▾");
            targetButton.setContentDescription("Previous device unavailable. Choose device.");
            targetContext.setVisibility(View.GONE);
            suggestions.removeAllViews();
            shownSuggestions = null;
            return;
        }
        targetContext.setVisibility(selected.optBoolean("shared") ? View.VISIBLE : View.GONE);
        targetContext.setText("Shared by " + selected.optString("accountName") + "  ·  " + selected.optString("name")
                + "\n" + Actions.capabilityList(selected.optJSONArray("capabilities")));
        targetButton.setText(name(target) + (selected.optBoolean("online") ? "" : " · Offline") + "  ▾");
        targetButton.setContentDescription("Send to " + name(target) + ". Choose device.");
        JSONArray caps = selected.optJSONArray("capabilities");
        String key = target + caps;
        if (key.equals(shownSuggestions)) return;
        shownSuggestions = key;
        suggestions.removeAllViews();
        if (caps != null) for (int i = 0; i < caps.length(); i++) {
            switch (caps.optString(i)) {
                case "ask_ai": chip("Ask device AI", "Ask device AI "); break;
                case "note": chip("New note", "Note "); break;
                case "timer": chip("5 min timer", "Set a 5 minute timer"); break;
                case "launch":
                    if ("windows".equals(selected.optString("platform"))) chip("Notepad", "Open Notepad");
                    else chip("Safari", "Open Safari");
                    break;
                case "volume": chip("Volume", "Set volume to 30%"); break;
                case "maps": chip("Maps", "Map "); break;
                case "open_url": chip("Open link", "Open https://"); break;
                case "browse": chip("Open in browser", "Open Safari and go to https://example.com"); break;
                case "clipboard": chip("Copy", "Copy "); break;
                case "reminder": chip("Reminder", "Remind me to "); break;
                case "window": chip("Tile left", "Tile window left"); break;
                case "shortcut": chip("Shortcut", "Run shortcut "); break;
            }
        }
        chip("More ideas", "What can you do?");
    }

    private void chip(String label, String example) {
        Button chip = d.button(label, TEAL, MINT, v -> {
            composer.setText(example);
            composer.setSelection(example.length());
            focusComposer();
        });
        d.inline(suggestions, chip, suggestions.getChildCount() == 0 ? 0 : 7, false);
    }

    private Button modeButton(String name, boolean agent) {
        Button button = d.button(name, INK, SOFT, v -> {
            if (working || !modeLoaded) return;
            if (!agent && ChatSession.prefixed(composer.getText())) {
                toast("Remove Agent: from the draft to switch to Chat.");
                return;
            }
            if (agent && !agentEnabled) return;
            Hub.saveModes(this, modes.choose(chatId, agent));
            showMode();
        });
        int[][] states = {{android.R.attr.state_selected}, {}};
        button.setBackgroundTintList(new ColorStateList(states, new int[]{TEAL, SOFT}));
        button.setTextColor(new ColorStateList(states, new int[]{WHITE, INK}));
        button.setContentDescription(name + " mode");
        return button;
    }

    private void openMode() {
        JSONObject prior = chats.selectedTurn();
        modes.open(chatId, newConversation && prior == null, composer.length() > 0,
                prior != null && prior.optJSONObject("agent") != null, startInAgent);
        modeLoaded = true;
    }

    private void showMode() {
        if (!modeLoaded || modes == null || composer == null) return;
        boolean agent = modes.agent(composer.getText());
        modeBar.setVisibility(agent || agentEnabled ? View.VISIBLE : View.GONE);
        agentButton.setEnabled(!working && agentEnabled);
        chatButton.setEnabled(!working);
        agentButton.setSelected(agent);
        chatButton.setSelected(!agent);
        usage.provider.setVisibility(!agent && usage.provider.length() > 0 ? View.VISIBLE : View.GONE);
        agentHint.setVisibility(agent ? View.VISIBLE : View.GONE);
        if (agent) {
            String label = !agentEnabled ? "Agent unavailable. Choose Chat or check Luma intelligence on the coordinator."
                    : !ownerSynced ? "Reconnect to verify the Agent provider." : chats.selectedTurn() == null
                    ? agentLabel : agentLabel.split("\\n", 2)[0];
            if (!label.contentEquals(agentHint.getText())) agentHint.setText(label);
            agentHint.setTextColor(!agentEnabled || !ownerSynced || agentExternal ? RUST : TEAL);
        }
    }

    private void newChat() {
        if (working) { toast("Wait for the current request to finish."); return; }
        if (hub == null || usage == null) return;
        switchChat(Hub.chatId(getApplicationContext(), true), target, true);
        focusComposer();
    }

    private void openChat(JSONObject summary) {
        if (hub == null || chats == null || working || !active) return;
        String id = summary.optString("chatId");
        if (chatId.equals(id)) { focusComposer(); return; }
        Runnable open = () -> {
            if (chats == null || working || !active) return;
            JSONObject latest = chats.find(id);
            if (latest == null) { toast("That chat is unavailable."); return; }
            switchChat(id, latest.optString("target"), false);
            scroll.smoothScrollTo(0, 0);
        };
        if (composer.length() == 0) open.run();
        else new AlertDialog.Builder(this).setTitle("Move your draft to this chat?")
                .setMessage("Review the destination and any active task before sending.")
                .setPositiveButton("Move draft", (dialog, which) -> open.run())
                .setNegativeButton("Stay here", null).show();
    }

    private void switchChat(String id, String destination, boolean fresh) {
        invalidateTurnRead();
        chatId = id;
        newConversation = fresh;
        target = destination;
        Hub.selectChat(getApplicationContext(), id, target);
        displayedTurn = "";
        usage.switchChat(id);
        chats.select(id);
        if (modeLoaded) openMode();
        message("");
        updateTarget();
        updateComposer();
        followProgress();
        recoverTurn();
    }

    private void ask() {
        if (working || hub == null) return;
        String text = composer.getText().toString().trim();
        if (text.isEmpty()) { focusComposer(); return; }
        if (ChatSession.emptyTask(text)) { toast("Describe a task after Agent:"); focusComposer(); return; }
        if (text.contains("luma://pair")) { message("Keep your pairing invitation private."); return; }
        if (device(target) == null) { chooseDevice(); return; }
        boolean agent = modes.agent(text);
        if (agent && (!agentEnabled || !ownerSynced)) {
            toast("Check the Agent connection and provider before sending.");
            return;
        }
        String chosen = target, session = chatId;
        String previous = chats.active() ? chats.id() : null;
        String disclosure = disclosure(agent), revision = agentRevision;
        if (previous != null) {
            new AlertDialog.Builder(this).setTitle("Steer this task?")
                    .setMessage(disclosure + "\n\nReplace the current instructions with your message to " + name(chosen)
                            + "? Actions already running can still finish.")
                    .setPositiveButton("Steer", (dialog, which) -> send(text, chosen, session, previous, agent, disclosure, revision))
                    .setNegativeButton("Keep working", null).show();
        } else send(text, chosen, session, null, agent, disclosure, revision);
    }

    private String disclosure(boolean agent) {
        return agent ? agentLabel : usage.provider.length() == 0 ? "Chat" : "Chat · " + usage.provider.getText();
    }

    private void send(String text, String chosen, String session, String previous,
                      boolean agent, String disclosure, String revision) {
        if (!active || hub == null || working || !session.equals(chatId) || !chosen.equals(target) || device(chosen) == null ||
                !text.equals(composer.getText().toString().trim()) || agent != modes.agent(text) ||
                !disclosure.equals(disclosure(agent)) || (agent && (!ownerSynced || !agentEnabled || !revision.equals(agentRevision))) ||
                (previous == null ? chats.active() : !chats.active() || !previous.equals(chats.id()))) {
            toast("The task or provider changed. Review it before sending.");
            return;
        }
        Hub current = hub;
        String turn = chats.supported() ? ChatSession.restore(null) : null;
        Hub.selectChat(getApplicationContext(), session, chosen);
        invalidateTurnRead();
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(composer.getWindowToken(), 0);
        message("");
        work(() -> current.ask(text, chosen, session, turn, previous, agent), response -> {
            if (text.equals(composer.getText().toString().trim())) {
                if (turn != null) Hub.saveModes(this, modes.choose(session, agent));
                composer.setText("");
                draft = "";
            }
            if (turn == null) handleRequest(response);
            else if (chats.accept(response.optJSONObject("session"), turn)) {
                displayedTurn = chats.signature();
                if (!response.optBoolean("background")) handleRequest(response);
                updateComposer();
                followProgress();
            } else message("Check this chat before sending again.");
        });
    }

    private void stopTurn(String turn) {
        if (hub == null || working || !active || !chats.active() || !turn.equals(chats.id())) return;
        Hub current = hub;
        String session = chatId;
        invalidateTurnRead();
        work(() -> current.task(session, turn, true), response -> showTurn(response, turn));
    }

    private boolean checkpointAllowed() {
        return active && hub != null && ownerSynced && agentEnabled && !checkpointPending;
    }

    private void pauseTurn(String turn) {
        if (working || !checkpointAllowed() || !chats.canPause() || !turn.equals(chats.id())) return;
        Hub current = hub;
        String chat = chatId;
        checkpointPending = true;
        invalidateTurnRead();
        work(() -> current.pause(chat, turn), reply -> {
            if (active && ownerSynced && chat.equals(chatId) && turn.equals(chats.id())) showTurn(reply, turn);
        });
    }

    private static String requestedMachine(JSONObject turn) {
        return turn.optString("requestedTarget", turn.optString("target"));
    }

    private void reviewTurn(String turn) {
        if (working || !checkpointAllowed() || !chats.canResume() || !turn.equals(chats.id())) return;
        Hub current = hub;
        JSONObject latest = chats.selectedTurn();
        String chat = chatId, machine = requestedMachine(latest), original = name(machine);
        String updated = latest.optString("updatedAt"), provider = agentLabel, revision = agentRevision;
        if (device(machine) == null || !device(machine).optBoolean("online")) {
            toast("Reconnect the original machine to continue this task.");
            return;
        }
        java.util.function.BooleanSupplier unchanged = () -> checkpointAllowed() && hub == current && chat.equals(chatId)
                && turn.equals(chats.id()) && chats.canResume() && updated.equals(chats.selectedTurn().optString("updatedAt"))
                && machine.equals(requestedMachine(chats.selectedTurn())) && original.equals(name(machine))
                && device(machine) != null && device(machine).optBoolean("online")
                && revision.equals(agentRevision) && provider.equals(agentLabel);
        // Full receipts and the original task are only supplied on an exact status read.
        invalidateTurnRead();
        int reviewRead = turnRevision;
        work(() -> current.task(chat, turn, false), reply -> {
            if (reviewRead != turnRevision) return;
            JSONObject status = reply.optJSONObject("session"), result = reply.optJSONObject("result");
            JSONObject checkpoint = status == null ? null : status.optJSONObject("agent");
            Object goal = checkpoint == null ? null : checkpoint.opt("goal");
            if (!unchanged.getAsBoolean() || !ChatPanel.resumable(status) || !chat.equals(status.optString("chatId"))
                    || !turn.equals(status.optString("turnId")) || !updated.equals(status.optString("updatedAt"))
                    || !machine.equals(requestedMachine(status)) || !chats.phase().equals(status.optString("state"))
                    || (!revision.isEmpty() && (!(goal instanceof String) || ((String)goal).trim().isEmpty()))
                    || result == null || !(result.opt("reply") instanceof String) || result.optString("reply").isEmpty()) {
                if (active) toast("This task changed. Check the latest chat before continuing.");
                return;
            }
            chats.review(status, original, provider, agentExternal, unchanged, followUp -> {
                if (working || !unchanged.getAsBoolean()) return;
                String next = ChatSession.restore(null);
                checkpointPending = true;
                invalidateTurnRead();
                work(() -> current.resume(chat, turn, machine, next, followUp, revision), response -> {
                    if (!active || !ownerSynced || !chat.equals(chatId) || !turn.equals(chats.id())) return;
                    if (!chats.accept(response.optJSONObject("session"), next)) {
                        message("Check the latest turn before sending another request.");
                        return;
                    }
                    displayedTurn = chats.signature();
                    message(response.optBoolean("background") ? "" : response.optString("reply"));
                    updateComposer();
                    followProgress();
                });
            });
        });
    }

    private void invalidateTurnRead() {
        progress.stop();
        turnRevision++;
        readingTurn = "";
    }

    private void followProgress() {
        if (!active || !hasWindowFocus() || working || !ownerSynced || hub == null || chats == null ||
                isFinishing() || isDestroyed()) {
            progress.stop();
            return;
        }
        progress.follow(hub, chats.selectedTurn());
    }

    private void showProgress(AgentProgress update) {
        if (chats != null) chats.progress(update);
    }

    private void finishProgress() {
        displayedTurn = "";
        recoverTurn();
    }

    // State carries summaries only. Fetch the exact reply once per transition,
    // including after process death. A failed read never re-submits a request.
    private void recoverTurn() {
        if (!active || hub == null || working || chats == null || progress.active()) return;
        String key = chats.signature();
        if (key.isEmpty() || key.equals(displayedTurn) || key.equals(readingTurn)) return;
        Hub current = hub;
        String session = chatId, turn = chats.id();
        int revision = ++turnRevision;
        readingTurn = key;
        IO.execute(() -> {
            try {
                JSONObject response = current.task(session, turn, false);
                ui.post(() -> {
                    if (revision != turnRevision || hub != current || isDestroyed() || isFinishing()) return;
                    readingTurn = "";
                    if (active && !working && key.equals(chats.signature())) showTurn(response, turn);
                });
            } catch (Exception e) {
                ui.post(() -> {
                    if (revision != turnRevision || hub != current || isDestroyed() || isFinishing()) return;
                    readingTurn = "";
                    if (unauthorized(e) || working || !active || !key.equals(chats.signature())) return;
                    if (e instanceof Hub.Error && ((Hub.Error)e).status == 404) {
                        displayedTurn = key;
                        message("This result is no longer available.");
                    }
                });
            }
        });
    }

    private void showTurn(JSONObject response, String turn) {
        if (!chats.accept(response.optJSONObject("session"), turn)) return;
        followProgress();
        displayedTurn = chats.signature();
        JSONObject result = response.optJSONObject("result");
        // A recovered receipt is informational. Never open or execute an action from it.
        if (result != null && !result.has("offerId")) {
            JSONObject job = result.optJSONObject("job");
            if (job == null && !"stopped".equals(chats.phase())) message(result.optString("reply"));
            else message("");
        }
        updateComposer();
    }

    private void handleRequest(JSONObject response) {
        JSONObject created = response.optJSONObject("job");
        message(created == null && !response.has("offerId") ? response.optString("reply") : "");
        if (created != null && hub.id.equals(created.optString("target")) && active && !authorized(created)) review(created);
    }

    private void choosePlacement(String id, String destination, boolean approve) {
        if (working || hub == null || !active) return;
        Hub current = hub;
        work(() -> current.choose(id, destination, approve), response -> {
            placement.hide();
            if (destination == null) message("Request discarded.");
            else handleRequest(response);
        });
    }

    private void renderFeed() {
        String key = jobs.toString() + devices.toString() + historyLimit;
        if (key.equals(shownJobs)) return;
        boolean alreadyShowing = shownJobs != null;
        shownJobs = key;
        feed.removeAllViews();
        ArrayList<JSONObject> pending = new ArrayList<>(), recent = new ArrayList<>();
        for (int i = 0; i < jobs.length(); i++) {
            JSONObject job = jobs.optJSONObject(i);
            if (job == null) continue;
            String status = job.optString("status");
            if ("pending".equals(status) || "running".equals(status)) pending.add(job);
            else recent.add(job);
        }
        if (!pending.isEmpty()) {
            JSONObject latest = pending.get(0);
            if (alreadyShowing && hub.id.equals(latest.optString("target")) &&
                    !hub.id.equals(latest.optString("from")) && "pending".equals(latest.optString("status")))
                character.greet();
            d.add(feed, d.label("In progress", 20, INK, true), 0);
            for (JSONObject job : pending) card(job);
        }
        d.add(feed, d.label("Recent activity", 20, INK, true), pending.isEmpty() ? 0 : 23);
        if (recent.isEmpty()) {
            d.add(feed, d.label("Completed requests will appear here.", 15, MUTED, false), 9);
        } else {
            for (int i = 0; i < Math.min(historyLimit, recent.size()); i++) card(recent.get(i));
            if (recent.size() > historyLimit)
                d.add(feed, d.button("Show more", TEAL, MINT, v -> { historyLimit += 12; renderFeed(); }), 10);
        }
    }

    private String stamp(JSONObject job) {
        try {
            return Instant.parse(job.getString("createdAt")).atZone(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("MMM d · HH:mm"));
        } catch (Exception ignored) { return ""; }
    }

    private void card(JSONObject job) {
        String status = job.optString("status");
        boolean incoming = hub.id.equals(job.optString("target"));
        String route = job.optString("from").equals(job.optString("target")) ? name(job.optString("target")) :
                sender(job) + "  →  " + name(job.optString("target"));
        LinearLayout card = d.card();
        String state = "pending".equals(status) ? (job.optLong("approvedUntil") > System.currentTimeMillis()
                ? "Approved remotely" : incoming ? "For review" : "Awaiting approval")
                : status.isEmpty() ? "Unknown" : Character.toUpperCase(status.charAt(0)) + status.substring(1);
        LinearLayout line = d.layout(true);
        d.inline(line, d.label(state, 13, "failed".equals(status) ? RUST : TEAL, true), 0, true);
        d.inline(line, d.label(stamp(job), 12, MUTED, false), 9, false);
        d.add(card, line, 0);
        TextView text = d.label(job.optString("summary"), 17, INK, true);
        text.setMaxLines(4);
        text.setEllipsize(android.text.TextUtils.TruncateAt.END);
        d.add(card, text, 7);
        d.add(card, d.label(route, 14, MUTED, false), 4);
        if (!job.optString("result").isEmpty()) d.add(card, d.label(job.optString("result"), 14, INK, false), 9);
        if ("pending".equals(status)) {
            if (incoming) d.add(card, d.button("Review", WHITE, TEAL, v -> review(job)), 13);
            else d.add(card, d.button("Cancel request", INK, SOFT, v -> resolve(job, "cancelled")), 13);
        }
        card.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle(route)
                .setMessage(job.optString("text") + "\n\n" + job.optString("summary") + "\n\n" + state
                        + "\n" + job.optString("result")).setPositiveButton("Close", null).show());
        d.add(feed, card, 11);
    }

    private void review(JSONObject job) {
        if (working || hub == null || !"pending".equals(job.optString("status")) ||
                !hub.id.equals(job.optString("target"))) return;
        String action = job.optString("action"), title = Actions.title(action);
        String value = job.optString("value") + ("timer".equals(action) ? " seconds" : "");
        AlertDialog.Builder dialog = new AlertDialog.Builder(this)
            .setTitle(title == null ? "Unavailable action" : title)
            .setMessage("From " + sender(job) + "\n\n" + value)
            .setNegativeButton("Decline", (a, w) -> resolve(job, "declined"))
            .setNeutralButton("Later", null);
        if (title != null && (!"ask_ai".equals(action) || authorized(job)))
            dialog.setPositiveButton("Approve", (a, w) -> resolve(job, "running"));
        if (approval != null && approval.isShowing()) return;
        approval = dialog.show();
        approval.setOnDismissListener(closed -> { if (approval == closed) approval = null; });
    }

    private boolean authorized(JSONObject job) {
        if (hub == null || !hub.id.equals(job.opt("target")) || job.optString("from").isEmpty()
                || !(job.opt("value") instanceof String) || !(job.opt("fromAccountId") instanceof String)) return false;
        JSONObject mine = device(hub.id), sender = device(job.optString("from"));
        if (mine == null || mine.optBoolean("shared") || !accountId.equals(mine.optString("accountId"))) return false;
        if (job.optBoolean("capacityRun") && !hub.autoRun(this)) return false;
        JSONArray caps = mine.optJSONArray("capabilities");
        boolean available = false;
        for (int i = 0; caps != null && i < caps.length(); i++)
            if (job.optString("action").equals(caps.opt(i))) { available = true; break; }
        if (!available) return false;
        // Browser senders aren't listed in devices. Their signed-in account is still required.
        if (sender != null && (sender.optBoolean("shared") || !accountId.equals(sender.optString("accountId")))) return false;
        return RemoteApproval.allowed(hub.autoRun(this), Boolean.TRUE.equals(job.opt("accountRun")), accountId, job.optString("fromAccountId"),
                job.optString("action"), job.optString("value"), job.opt("approvedUntil"), System.currentTimeMillis());
    }

    private void runApproved() {
        if (working || !active || hub == null || approval != null || settingsMenu != null) return;
        for (int i = jobs.length() - 1; i >= 0; --i) {
            JSONObject job = jobs.optJSONObject(i);
            if (job == null || !"pending".equals(job.opt("status")) || !authorized(job)) continue;
            String id = job.optString("id");
            if (!id.matches("[A-Za-z0-9_-]+") || hub.attempted(this, id)) continue;
            resolve(job, "running", true);
            return;
        }
    }

    private void resolve(JSONObject original, String status) {
        resolve(original, status, false);
    }

    private void resolve(JSONObject original, String status, boolean automatic) {
        if (hub == null || working) return;
        Hub current = hub;
        boolean localAI = "running".equals(status) && "ask_ai".equals(original.optString("action"));
        if (localAI && !authorized(original)) {
            message("Ask the owner to send a fresh on-device AI request.");
            return;
        }
        work(() -> {
            if (automatic) current.rememberAttempt(getApplicationContext(),
                    original.getString("id"), original.getLong("approvedUntil"), Boolean.TRUE.equals(original.opt("accountRun")));
            return current.resolve(original.getString("id"), status, null,
                    automatic || localAI ? original.getLong("approvedUntil") : null, null);
        }, claimed -> {
            if (!"running".equals(status)) { message(""); return; }
            // A claim cannot authorize a different action from the one shown in the dialog.
            for (String key : new String[] {"id", "target", "from", "fromAccountName", "fromDeviceName", "action", "value"}) {
                if (!original.optString(key).equals(claimed.optString(key))) {
                    message("The request changed. Nothing was run.");
                    return;
                }
            }
            if (!current.id.equals(claimed.optString("target")) || !"running".equals(claimed.optString("status"))) {
                message("Couldn’t verify approval. Nothing was run.");
                return;
            }
            if (!active) {
                receipt(current, claimed, "failed", "Luma was in the background. Nothing was run.");
                return;
            }
            if ((automatic || localAI) && (!authorized(claimed)
                    || Boolean.TRUE.equals(original.opt("accountRun")) != Boolean.TRUE.equals(claimed.opt("accountRun"))
                    || original.optLong("approvedUntil") != claimed.optLong("approvedUntil"))) {
                receipt(current, claimed, "failed", "Remote approval expired or changed. Nothing was run.");
                return;
            }
            workspace.preview.begin(current, claimed);
            if (localAI) {
                String prompt = claimed.optString("value");
                work(() -> {
                    PhoneAI answer;
                    try { answer = OnDeviceModel.generate(prompt); }
                    catch (Exception | LinkageError unavailable) {
                        return current.resolve(claimed.getString("id"), "failed", AccessGuide.failure("ask_ai"));
                    }
                    return current.resolve(claimed.getString("id"), "done", answer.text, null, answer);
                }, job -> message(job.optString("result")));
                return;
            }
            try { receipt(current, claimed, "done", Actions.run(this, claimed)); }
            catch (Exception failed) {
                receipt(current, claimed, "failed", AccessGuide.failure(claimed.optString("action")));
            }
        });
    }

    private void receipt(Hub current, JSONObject job, String status, String result) {
        message(result);
        work(() -> current.resolve(job.getString("id"), status, result), updated -> message(result));
    }

    private void phoneAccess() {
        JSONArray features = Actions.capabilities(this);
        boolean timers = false, maps = false, web = false;
        for (int i = 0; i < features.length(); i++) {
            switch (features.optString(i)) {
                case "timer": timers = true; break;
                case "maps": maps = true; break;
                case "open_url": web = true; break;
            }
        }
        settingsMenu = new AlertDialog.Builder(this).setTitle("Access on this phone")
                .setMessage(AccessGuide.describe(hub != null && hub.cloud(), timers, maps, web))
                .setPositiveButton("Done", null)
                .setNeutralButton("Check on-device AI", (dialog, which) -> checkModel(false)).show();
        settingsMenu.setOnDismissListener(menu -> { if (settingsMenu == menu) settingsMenu = null; });
    }

    private void checkModel(boolean download) {
        AlertDialog panel = new AlertDialog.Builder(this).setTitle("On-device AI")
                .setMessage(download ? "Android AICore is preparing Gemini Nano…" : "Checking for Gemini Nano…")
                .setPositiveButton("Done", null)
                .setNeutralButton("Check again", null).show();
        settingsMenu = panel;
        panel.setOnDismissListener(closed -> { if (settingsMenu == closed) settingsMenu = null; });
        Button action = panel.getButton(AlertDialog.BUTTON_NEUTRAL);
        action.setVisibility(View.GONE);
        new Thread(() -> {
            PhoneAI.State state = OnDeviceModel.check(download);
            ui.post(() -> {
                if (settingsMenu != panel || !panel.isShowing() || isDestroyed() || isFinishing()) return;
                panel.setMessage(AccessGuide.model(state));
                if (state == PhoneAI.State.AVAILABLE || state == PhoneAI.State.OMITTED) return;
                boolean install = state == PhoneAI.State.DOWNLOADABLE;
                action.setText(install ? "Download Gemini Nano" : "Check again");
                action.setVisibility(View.VISIBLE);
                action.setOnClickListener(v -> { panel.dismiss(); checkModel(install); });
            });
        }, "Luma model discovery").start();
    }

    private void settings() {
        ArrayList<String> entries = new ArrayList<>();
        java.util.Collections.addAll(entries, "Saved notes", "Add home widget", "Phone access");
        if (hub != null) {
            java.util.Collections.addAll(entries, "Account & sharing", "Usage",
                    "Remote approval · " + (hub.autoRun(this) ? "On" : "Off"), "Disconnect phone");
            if (ownerSynced) entries.add(workspace.preview.sharing() ? "Stop sharing task previews" : "Share task previews");
        }
        settingsMenu = new AlertDialog.Builder(this).setTitle("Luma")
            .setItems(entries.toArray(new String[0]), (dialog, which) -> {
                if (which == 0) notes();
                if (which == 1) pinWidget();
                if (which == 2) phoneAccess();
                if (which == 3 && sharing != null) sharing.open();
                if (which == 4 && usage != null) usage.open();
                if (which == 5) remoteApproval();
                if (which == 6) disconnect();
                if (which == 7 && ownerSynced) workspace.preview.choose();
            }).setNegativeButton("Close", null).show();
        settingsMenu.setOnDismissListener(menu -> { if (settingsMenu == menu) settingsMenu = null; });
    }

    private void remoteApproval() {
        if (working || hub == null) return;
        Hub current = hub;
        boolean enable = !current.autoRun(this);
        settingsMenu = new AlertDialog.Builder(this)
                .setTitle("Remote approval")
                .setMessage("Allow Approve & run for notes and timers when Luma suggests this phone as an alternative. Direct requests from your account already run automatically. Keep Luma open. Other accounts always need your approval.")
                .setPositiveButton(enable ? "Turn on" : "Turn off", (dialog, which) -> {
                    if (hub != current || working) return;
                    work(() -> {
                        if (!current.setAutoRun(getApplicationContext(), enable))
                            throw new Hub.Error(0, "Couldn’t save the remote approval setting.");
                        return enable;
                    }, on -> toast(on ? "Remote approval enabled for this pairing." : "Remote approval off."));
                }).setNegativeButton("Cancel", null).show();
        settingsMenu.setOnDismissListener(menu -> { if (settingsMenu == menu) settingsMenu = null; });
    }

    private void notes() {
        JSONArray records = Actions.notes(this);
        String[] items = new String[records.length()];
        for (int i = 0; i < items.length; i++) items[i] = records.optString(items.length - 1 - i);
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("Saved on this phone")
                .setPositiveButton("Close", null);
        if (items.length == 0) dialog.setMessage("Your Luma notes will appear here.");
        else {
            dialog.setItems(items, (a, i) -> new AlertDialog.Builder(this).setTitle("Note")
                    .setMessage(items[i]).setPositiveButton("Copy", (b, w) -> Actions.copy(this, items[i]))
                    .setNegativeButton("Close", null).show());
            dialog.setNeutralButton("Clear notes", (a, w) ->
                new AlertDialog.Builder(this).setTitle("Delete all local notes?")
                    .setMessage("This keeps the coordinator’s request history.")
                    .setPositiveButton("Delete", (b, i) -> Actions.clearNotes(this))
                    .setNegativeButton("Cancel", null).show());
        }
        dialog.show();
    }

    private void pinWidget() {
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        try {
            if (manager.isRequestPinAppWidgetSupported() &&
                    manager.requestPinAppWidget(new ComponentName(this, LumaWidget.class), null, null)) return;
        } catch (RuntimeException unavailable) { /* Use the launcher's widget picker. */ }
        toast("Press and hold your home screen, choose Widgets, then Ask Luma.");
    }

    private void disconnect() {
        if (working || hub == null) return;
        Hub current = hub;
        new AlertDialog.Builder(this).setTitle("Disconnect this phone?")
            .setMessage(current.origin + "\n\nCopy any goal drafts you need first. Unpairing removes this phone’s goals. Saved notes stay here. If offline, forget locally and remove the phone on the coordinator later.")
            .setNegativeButton("Cancel", null)
            .setNeutralButton("Forget locally", (a, w) -> forget())
            .setPositiveButton("Unpair", (a, w) -> work(() -> { current.unpair(); return true; }, ok -> forget()))
            .show();
    }

    private void forget() {
        workspace.screen.clear();
        workspace.preview.available(null);
        Hub.clear(getApplicationContext());
        ClipProvider.clear(getApplicationContext());
        ui.removeCallbacks(tick);
        resources.pause();
        hub = null;
        ownerSynced = false;
        pendingScreen = null;
        if (settingsMenu != null) settingsMenu.dismiss();
        if (usage != null) usage.close();
        if (chats != null) chats.close();
        invalidateTurnRead();
        chats = null;
        displayedTurn = "";
        if (approval != null) approval.dismiss();
        if (clipboard != null) clipboard.close();
        if (sharing != null) sharing.close();
        clipboard = null;
        sharing = null;
        placement = null;
        usage = null;
        chatId = null;
        modes = null;
        checkpointPending = false;
        restoredDraftChat = null;
        modeLoaded = agentEnabled = startInAgent = false;
        agentLabel = agentRevision = "";
        if (goals != null) goals.close();
        goals = null;
        devices = new JSONArray();
        jobs = new JSONArray();
        accountId = "";
        draft = target = rememberedReply = "";
        setWorking(false);
        welcome();
    }

    private void message(String text) {
        if (reply == null) return;
        reply.setText(text);
        reply.setVisibility(text.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void toast(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    private String error(Exception e) {
        if (e instanceof Hub.Error) return e.getMessage();
        if (e instanceof SSLException) return "The coordinator’s identity could not be verified. Check the pairing link.";
        if (hub != null && hub.cloud()) return "Luma sync was interrupted. Check activity before sending again.";
        return "Couldn’t reach your coordinator. Check your Wi-Fi or Tailscale connection and open Luma on the coordinator.";
    }

    private boolean unauthorized(Exception e) {
        if (hub == null || !(e instanceof Hub.Error) || ((Hub.Error)e).status != 401) return false;
        forget();
        message("This phone was disconnected. Pair again with a new link.");
        return true;
    }

    private void setWorking(boolean busy) {
        working = busy;
        if (busy) progress.stop();
        else workspace.preview.finish();
        if (goals != null) goals.setBusy(busy);
        if (clipboard != null) clipboard.setBusy(busy);
        updateComposer();
    }

    private void updateComposer() {
        boolean steer = chats != null && chats.active();
        if (chats != null) chats.busy(working, checkpointAllowed());
        showMode();
        if (composer != null) composer.setHint(steer ? "What should I change?" : "Ask Luma anything…");
        if (character != null) character.setBusy(working || steer);
        if (submit == null) return;
        submit.setEnabled(!working);
        submit.setAlpha(working ? 0.6f : 1);
        submit.setText(working ? "Working…" : hub == null ? "Connect" : steer ? "Steer  ↑" : "Send  ↑");
    }

    private interface Operation<T> { T run() throws Exception; }

    private <T> void work(Operation<T> operation, Consumer<T> success) {
        if (working) return;
        Hub previous = hub;
        setWorking(true);
        ui.removeCallbacks(tick);
        IO.execute(() -> {
            try {
                T result = operation.run();
                ui.post(() -> {
                    if (hub != previous || isDestroyed() || isFinishing()) return;
                    setWorking(false);
                    success.accept(result);
                    showPendingScreen();
                    refresh();
                });
            } catch (Exception e) {
                ui.post(() -> {
                    if (hub != previous || isDestroyed() || isFinishing()) return;
                    setWorking(false);
                    if (unauthorized(e)) return;
                    message(error(e));
                    toast(error(e));
                    if (goals != null) goals.status(error(e));
                    if (sharing != null) sharing.status(error(e));
                    showPendingScreen();
                    refresh();
                });
            }
        });
    }

    private void refresh() {
        ui.removeCallbacks(tick);
        if (!active || hub == null || working || polling || isDestroyed() || isFinishing()) return;
        Hub current = hub;
        polling = true;
        IO.execute(() -> {
            try {
                JSONObject state = current.state(resources.forState(getApplicationContext(), current));
                ui.post(() -> {
                    polling = false;
                    if (hub != current || isDestroyed() || isFinishing()) { refresh(); return; }
                    if (active) resources.update(getApplicationContext(), current);
                    devices = state.optJSONArray("devices");
                    jobs = state.optJSONArray("jobs");
                    JSONObject identity = state.optJSONObject("account");
                    accountId = identity == null ? "" : identity.optString("id");
                    ownerSynced = active && "owner".equals(accountId) && "owner".equals(identity.optString("role"));
                    if (active) {
                        workspace.screen.update(ownerSynced ? current : null, state.optJSONObject("phoneScreen"));
                        workspace.preview.available(ownerSynced ? current : null);
                    }
                    placement.update(state);
                    sharing.update(state);
                    clipboard.update(state, active);
                    goals.update(state);
                    usage.update(state);
                    JSONObject agent = state.optJSONObject("agent");
                    JSONArray sessions = state.optJSONArray("chatSessions");
                    agentEnabled = "owner".equals(accountId) && "owner".equals(identity.optString("role"))
                            && sessions != null && agent != null && Boolean.TRUE.equals(agent.opt("enabled"));
                    startInAgent = agentEnabled && Boolean.TRUE.equals(agent.opt("startInAgent"));
                    agentExternal = agentEnabled && !Boolean.FALSE.equals(agent.opt("external"));
                    agentRevision = agentEnabled && agent.opt("runRevision") instanceof String ? agent.optString("runRevision") : "";
                    agentLabel = agentEnabled ? ChatSession.agentLabel(agent.optString("name"), agentExternal) : "";
                    connection.setTextColor(TEAL);
                    String account = sharing.accountName();
                    connection.setText(account.isEmpty() ? "●  Connected" : "●  " + account);
                    connection.setContentDescription("Connected as " + account + ". Account and sharing");
                    if (!rememberedReply.isEmpty() && rememberedReply.contentEquals(reply.getText())) message("");
                    rememberedReply = "";
                    updateTarget();
                    if (!working) {
                        // After a lost response only a fresh list may offer a new review.
                        checkpointPending = false;
                        chats.update(chatId, sessions);
                        if (!modeLoaded) openMode();
                        updateComposer();
                        followProgress();
                    } else showMode();
                    renderFeed();
                    showPendingScreen();
                    runApproved();
                    recoverTurn();
                    if (active) ui.postDelayed(tick, current.cloud() ? 8000 : 3000);
                });
            } catch (Exception e) {
                ui.post(() -> {
                    polling = false;
                    if (hub != current || isDestroyed() || isFinishing()) { refresh(); return; }
                    if (unauthorized(e)) return;
                    ownerSynced = false;
                    if (clipboard != null) clipboard.pause();
                    if (active) workspace.screen.clear();
                    workspace.preview.available(null);
                    progress.stop();
                    if (chats != null) chats.busy(working, false);
                    showMode();
                    goals.offline();
                    usage.offline();
                    placement.hide();
                    sharing.offline();
                    if (pendingScreen != null && pendingScreen.needsState && !goals.entry.isEnabled()) {
                        pendingScreen = null;
                        toast("Reconnect to your coordinator and open the link again.");
                    }
                    connection.setTextColor(RUST);
                    connection.setText("●  Offline");
                    connection.setContentDescription("Offline. Account and sharing");
                    if (shownJobs == null && !working) {
                        rememberedReply = error(e);
                        message(rememberedReply);
                    }
                    if (active) ui.postDelayed(tick, current.cloud() ? 8000 : 3000);
                });
            }
        });
    }
}
