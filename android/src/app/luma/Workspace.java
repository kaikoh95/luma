package app.luma;

import static app.luma.Design.*;
import static app.luma.WorkspacePolicy.Destination;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.ConsoleMessage;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.util.ArrayList;

/** A single isolated web tab. The phone remains a native action target while either view is open. */
final class Workspace {
    private static final int PICK_DOCUMENT = 7130;
    final LinearLayout root;
    final TaskPreview preview;
    final PhoneScreen screen;
    private final Activity activity;
    private final View phone;
    private final LinearLayout pane, fallback;
    private final TextView notice;
    private final Button workspaceTab, phoneTab, browser, loginHelp;
    private final ProgressBar progress;
    private WebView web;
    // Only an exact ScreenLink or validated Universe node can change the entry point. Do not forward
    // the current web view address, which may contain a sign-in callback.
    private String entry = WorkspacePolicy.HOME;
    private WorkspaceDownload download;
    private ValueCallback<Uri[]> files;

    Workspace(Activity activity, Design d, View phone) {
        this.activity = activity;
        this.phone = phone;
        root = d.layout(false);
        root.setBackgroundColor(PAPER);
        LinearLayout bar = d.layout(true);
        d.pad(bar, 8, 5);
        workspaceTab = d.button("Workspace", TEAL, MINT, v -> select(true));
        phoneTab = d.button("This phone", TEAL, PAPER, v -> select(false));
        browser = d.button("↗", TEAL, MINT, v -> external(entry));
        browser.setContentDescription("Open workspace in your browser");
        browser.setTooltipText("Open workspace in your browser");
        d.inline(bar, workspaceTab, 0, true);
        d.inline(bar, phoneTab, 4, true);
        d.inline(bar, browser, 4, false);
        d.add(root, bar, 0);
        screen = new PhoneScreen(activity, d);
        d.add(root, screen.panel, 0);
        preview = new TaskPreview(activity, d);
        d.add(root, preview.band, 0);
        pane = d.layout(false);
        loginHelp = d.button("Use Google or a passkey in browser ↗", TEAL, MINT, v -> browserLogin());
        loginHelp.setSingleLine(false);
        loginHelp.setVisibility(View.GONE);
        d.add(pane, loginHelp, 0);
        progress = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
        pane.addView(progress, new LinearLayout.LayoutParams(MATCH, d.dp(2)));
        fallback = d.layout(false);
        fallback.setGravity(Gravity.CENTER);
        d.pad(fallback, 24, 12);
        notice = d.label("", 17, INK, false);
        notice.setGravity(Gravity.CENTER);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        d.add(fallback, notice, 0);
        d.add(fallback, d.button("Retry workspace", WHITE, TEAL, v -> open()), 20);
        d.add(fallback, d.button("Open in browser", TEAL, MINT, v -> external(entry)), 8);
        fallback.setVisibility(View.GONE);
        pane.addView(fallback, new LinearLayout.LayoutParams(MATCH, 0, 1));
        root.addView(pane, new LinearLayout.LayoutParams(MATCH, 0, 1));
        root.addView(phone, new LinearLayout.LayoutParams(MATCH, 0, 1));
    }

    boolean selected() { return pane.getVisibility() == View.VISIBLE; }

    void select(boolean workspace) { select(workspace, null); }

    void select(boolean workspace, ScreenLink link) {
        selectAt(workspace, link == null ? null : link.workspace);
    }

    void openUniverseNode(String target) {
        selectAt(true, target);
    }

    private void selectAt(boolean workspace, String target) {
        if (selected() != workspace) {
            activity.getSystemService(InputMethodManager.class).hideSoftInputFromWindow(root.getWindowToken(), 0);
        }
        pane.setVisibility(workspace ? View.VISIBLE : View.GONE);
        phone.setVisibility(workspace ? View.GONE : View.VISIBLE);
        workspaceTab.setSelected(workspace);
        phoneTab.setSelected(!workspace);
        workspaceTab.setBackgroundTintList(android.content.res.ColorStateList.valueOf(workspace ? MINT : PAPER));
        phoneTab.setBackgroundTintList(android.content.res.ColorStateList.valueOf(workspace ? PAPER : MINT));
        if (workspace) {
            if (target != null) entry = target;
            if (web == null || target != null && (!entry.equals(web.getUrl()) || fallback.isShown())) open();
        }
        if (web != null) {
            if (workspace) web.onResume();
            else web.onPause();
        }
    }

    private void open() {
        if (!WorkspacePolicy.workspace(entry)) return;
        if (web == null) {
            try {
                web = new WebView(activity);
            } catch (RuntimeException unavailable) {
                fail("Update Android System WebView or open your workspace in a browser.");
                return;
            }
            configure(web);
            pane.addView(web, new LinearLayout.LayoutParams(MATCH, 0, 1));
        }
        fallback.setVisibility(View.GONE);
        progress.setVisibility(View.VISIBLE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(entry);
    }

    private void fail(String message) {
        if (web != null) web.setVisibility(View.GONE);
        progress.setVisibility(View.INVISIBLE);
        notice.setText(message);
        fallback.setVisibility(View.VISIBLE);
    }

    private void external(String url) {
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            Toast.makeText(activity, "No browser available.", Toast.LENGTH_SHORT).show();
        }
    }

    private void browserLogin() {
        // Never forward an OAuth request, authorization code or private URL to another browser.
        new AlertDialog.Builder(activity).setTitle("Continue in your browser?")
                .setMessage("For Google or a passkey, sign in and use the workspace in your browser. Return to Luma to receive tasks on this phone.")
                .setPositiveButton("Open workspace", (dialog, which) -> external(entry))
                .setNegativeButton("Cancel", null).show();
    }

    @SuppressWarnings("deprecation")
    private void configure(WebView tab) {
        WebSettings settings = tab.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setGeolocationEnabled(false);
        settings.setSafeBrowsingEnabled(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        WebView.setWebContentsDebuggingEnabled(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(tab, false);
        tab.setSaveEnabled(false);
        tab.setDownloadListener((url, agent, disposition, mime, length) -> {
            if (!selected() || download != null || !WorkspacePolicy.export(tab.getUrl(), url)) return;
            WorkspaceDownload current = new WorkspaceDownload(activity, tab);
            download = current;
            current.start(url, () -> { if (download == current) download = null; });
        });
        tab.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String address = request.getUrl().toString();
                Destination target = WorkspacePolicy.destination(address);
                if (target == Destination.IN_APP) return false;
                if (!request.isForMainFrame() || !selected()) return true;
                if (target == Destination.BROWSER_LOGIN) browserLogin();
                else if (target == Destination.EXTERNAL && request.hasGesture() && !request.isRedirect()) {
                    new AlertDialog.Builder(activity).setTitle("Open in your browser?")
                            .setMessage(request.getUrl().getHost())
                            .setPositiveButton("Open", (dialog, which) -> external(address))
                            .setNegativeButton("Cancel", null).show();
                }
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // Main-frame POSTs can bypass shouldOverrideUrlLoading.
                if (request.isForMainFrame() && WorkspacePolicy.destination(request.getUrl().toString()) != Destination.IN_APP)
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
                return null;
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                cancelFiles();
                if (WorkspacePolicy.destination(url) != Destination.IN_APP) {
                    view.stopLoading();
                    fail("Open this page in your browser.");
                    return;
                }
                loginHelp.setVisibility(url.startsWith("https://kaikoh.io/") ? View.VISIBLE : View.GONE);
                progress.setVisibility(View.VISIBLE);
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail("Couldn’t open your workspace. Check your connection and try again.");
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) fail("Workspace unavailable. Try again or continue in your browser.");
            }

            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                destroy();
                fail("Your workspace closed. Reopen it to continue.");
                return true;
            }
        });
        tab.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) { return true; }

            @Override public void onProgressChanged(WebView view, int percent) {
                progress.setProgress(percent);
                if (percent == 100) progress.setVisibility(View.INVISIBLE);
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams options) {
                if (!selected() || !inWorkspace() || files != null || options.getMode() == FileChooserParams.MODE_SAVE)
                    return false;
                files = callback;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, options.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    activity.startActivityForResult(pick, PICK_DOCUMENT);
                } catch (ActivityNotFoundException | SecurityException unavailable) {
                    cancelFiles();
                    Toast.makeText(activity, "No document picker available.", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
    }

    private boolean inWorkspace() {
        return web != null && WorkspacePolicy.workspace(web.getUrl());
    }

    private void cancelFiles() {
        if (download != null) {
            download.cancel();
            download = null;
        }
        ValueCallback<Uri[]> callback = files;
        files = null;
        if (callback != null) callback.onReceiveValue(null);
    }

    boolean documentResult(int request, int result, Intent data) {
        if (request == WorkspaceDownload.SAVE) {
            if (download != null) download.result(result, data);
            return true;
        }
        if (request != PICK_DOCUMENT) return false;
        ValueCallback<Uri[]> callback = files;
        files = null;
        if (callback == null) return true;
        ArrayList<Uri> approved = new ArrayList<>();
        if (result == Activity.RESULT_OK && selected() && inWorkspace() && data != null &&
                (data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0) {
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++)
                    approved.add(data.getClipData().getItemAt(i).getUri());
            } else approved.add(data.getData());
            approved.removeIf(uri -> uri == null || !"content".equals(uri.getScheme()) ||
                    "app.luma.clips".equals(uri.getAuthority()));
        }
        callback.onReceiveValue(approved.isEmpty() ? null : approved.toArray(new Uri[0]));
        return true;
    }

    boolean back() {
        if (!selected() || web == null || !web.canGoBack() || web.getVisibility() != View.VISIBLE) return false;
        web.goBack();
        return true;
    }

    void resume() { if (selected() && web != null) web.onResume(); }
    void pause() { if (web != null) web.onPause(); }

    void destroy() {
        cancelFiles();
        if (web != null) {
            pane.removeView(web);
            web.destroy();
            web = null;
        }
    }
}
