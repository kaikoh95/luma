package app.luma;

import static app.luma.Design.*;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONObject;

/** A receiving phone always starts screen sharing through the Android picker. */
final class PhoneScreen {
    private static final int NOTICES = 7161, PICK = 7162;
    final LinearLayout panel;
    private final Activity activity;
    private final TextView title, explanation;
    private final Button accept, decline;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable expire = this::decline;
    private final Runnable check = this::checkRunning;
    private Hub owner;
    private ScreenRequest offer, picking;
    private String dismissed;

    PhoneScreen(Activity activity, Design d) {
        this.activity = activity;
        panel = d.layout(false);
        d.pad(panel, 14, 8);
        panel.setBackgroundColor(MINT);
        panel.setVisibility(View.GONE);
        title = d.label("", 16, INK, true);
        title.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        d.add(panel, title, 0);
        explanation = d.label("Android will ask what to share. The viewer can see what you share across apps until you stop. "
                + "Turn on notifications to keep Stop available. No audio or remote input.", 14, INK, false);
        d.add(panel, explanation, 3);
        LinearLayout buttons = d.layout(true);
        accept = d.button("Share screen", WHITE, TEAL, v -> choose());
        decline = d.button("Decline", INK, WHITE, v -> decline());
        d.inline(buttons, accept, 0, true);
        d.inline(buttons, decline, 8, true);
        d.add(panel, buttons, 6);
    }

    void update(Hub hub, JSONObject request) {
        if (owner != hub) {
            clear();
            owner = hub;
        }
        if (hub == null) return;
        if (PhoneScreenService.running(hub)) { checkRunning(); return; }
        ScreenRequest incoming = request == null ? null : ScreenRequest.parse(request.optString("id"),
                request.optString("jobId"), request.optString("viewer"), request.opt("expiresAt"),
                request.opt("state"), System.currentTimeMillis());
        if (offer != null && offer.same(incoming)) return;
        hide();
        if (incoming == null || incoming.id.equals(dismissed)) return;
        offer = incoming;
        title.setText(incoming.viewer + " wants to see your screen");
        explanation.setVisibility(View.VISIBLE);
        accept.setVisibility(View.VISIBLE);
        accept.setEnabled(picking == null);
        decline.setText("Decline");
        panel.setVisibility(View.VISIBLE);
        main.postDelayed(expire, Math.max(1L, offer.expiry - System.currentTimeMillis()));
    }

    private void checkRunning() {
        main.removeCallbacks(check);
        if (owner == null || !PhoneScreenService.running(owner)) { hide(); return; }
        main.removeCallbacks(expire);
        offer = null;
        title.setText("Sharing screen with " + PhoneScreenService.viewer());
        explanation.setVisibility(View.GONE);
        accept.setVisibility(View.GONE);
        decline.setText("Stop sharing");
        panel.setVisibility(View.VISIBLE);
        main.postDelayed(check, 700);
    }

    private void hide() {
        main.removeCallbacks(expire);
        main.removeCallbacks(check);
        offer = null;
        panel.setVisibility(View.GONE);
    }

    private boolean current() {
        return owner != null && picking != null && picking == offer && picking.expiry > System.currentTimeMillis();
    }

    private void choose() {
        if (offer == null || picking != null) return;
        picking = offer;
        accept.setEnabled(false);
        if (Build.VERSION.SDK_INT >= 33 &&
                activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTICES);
        else pick();
    }

    void permission(int code) {
        if (code == NOTICES) pick();
    }

    private void pick() {
        if (!current()) { release(); return; }
        if (!activity.getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            failed("Turn on Luma notifications in Android Settings to keep Stop available while sharing.");
            return;
        }
        try {
            activity.startActivityForResult(activity.getSystemService(MediaProjectionManager.class)
                    .createScreenCaptureIntent(), PICK);
        } catch (RuntimeException unavailable) { failed("Android screen sharing is unavailable."); }
    }

    boolean result(int code, int result, Intent data) {
        if (code != PICK) return false;
        if (current()) {
            if (result != Activity.RESULT_OK || data == null) decline();
            else {
                dismissed = offer.id;
                if (PhoneScreenService.begin(activity, owner, offer, data)) checkRunning();
                else failed("Couldn’t start sharing. Request a new preview from chat.");
            }
        }
        release();
        return true;
    }

    private void release() {
        if (picking != null && picking == offer) decline();
        picking = null;
        accept.setEnabled(true);
    }

    private void failed(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
        release();
    }

    private void decline() {
        if (owner != null && PhoneScreenService.running(owner)) PhoneScreenService.stop(owner);
        else if (offer != null) {
            dismissed = offer.id;
            PhoneScreenService.decline(owner, dismissed);
        }
        hide();
    }

    void clear() {
        decline();
        owner = null;
    }
}
