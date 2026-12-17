package app.luma;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.webkit.WebView;
import android.widget.Toast;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Scanner;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** Pull a first-party blob into an explicit Android document destination, never into app storage. */
final class WorkspaceDownload {
    static final int SAVE = 7131;
    private final Activity activity;
    private final WebView tab;
    private final String slot = "lumaExport" + UUID.randomUUID().toString().replace("-", "");
    private final CompletableFuture<Uri> destination = new CompletableFuture<>();
    private volatile boolean cancelled;

    WorkspaceDownload(Activity activity, WebView tab) {
        this.activity = activity;
        this.tab = tab;
    }

    void cancel() {
        cancelled = true;
        destination.complete(null);
    }

    void result(int result, Intent data) {
        Uri uri = result == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (uri == null || !"content".equals(uri.getScheme()) || "app.luma.clips".equals(uri.getAuthority()) ||
                (data.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) uri = null;
        destination.complete(uri);
    }

    private String read(String expression) throws Exception {
        CompletableFuture<String> value = new CompletableFuture<>();
        activity.runOnUiThread(() -> {
            if (cancelled || !WorkspacePolicy.workspace(tab.getUrl())) value.complete(null);
            else tab.evaluateJavascript(expression, value::complete);
        });
        String result = value.get(10, TimeUnit.SECONDS);
        if (cancelled || result == null) throw new IOException();
        return result;
    }

    private void choose(String name) {
        if (cancelled) return;
        Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, name);
        try { activity.startActivityForResult(save, SAVE); }
        catch (RuntimeException unavailable) { destination.completeExceptionally(unavailable); }
    }

    void start(String url, Runnable finished) {
        new Thread(() -> {
            boolean saved = false;
            try {
                String code;
                try (InputStream stream = activity.getResources().openRawResource(R.raw.workspace_download);
                     Scanner source = new Scanner(stream, "UTF-8")) {
                    code = source.useDelimiter("\\A").next();
                }
                if (!"true".equals(read(code + "('" + slot + "'," + JSONObject.quote(url) + ")"))) throw new IOException();
                String key = "window." + slot;
                String info = read(key + ".info");
                for (int i = 0; i < 100 && "null".equals(info); i++) {
                    Thread.sleep(50);
                    info = read(key + ".info");
                }
                JSONObject metadata = new JSONObject(info);
                int size = metadata.getInt("size");
                if (size <= 0 || size > 32 * 1024 * 1024) throw new IOException();
                String name = WorkspacePolicy.filename(metadata.optString("name"));
                activity.runOnUiThread(() -> choose(name));
                Uri file = destination.get(4, TimeUnit.MINUTES);
                if (file == null || cancelled) return;
                try (OutputStream out = activity.getContentResolver().openOutputStream(file, "wt")) {
                    if (out == null) throw new IOException();
                    for (int offset = 0; offset < size; ) {
                        int length = Math.min(192 * 1024, size - offset);
                        String encoded = read(key + ".read(" + offset + "," + length + ")");
                        if (encoded.length() < 2 || encoded.charAt(0) != '"') throw new IOException();
                        byte[] block = Base64.decode(encoded.substring(1, encoded.length() - 1), Base64.NO_WRAP);
                        if (block.length != length) throw new IOException();
                        out.write(block);
                        offset += length;
                    }
                }
                saved = true;
            } catch (Exception failed) {
                if (!cancelled) activity.runOnUiThread(() -> Toast.makeText(activity,
                        "Couldn’t save this file. Retry or use your browser.", Toast.LENGTH_LONG).show());
            } finally {
                boolean success = saved;
                activity.runOnUiThread(() -> {
                    if (!cancelled) {
                        tab.evaluateJavascript("delete window." + slot, null);
                        if (success) Toast.makeText(activity, "File saved.", Toast.LENGTH_SHORT).show();
                    }
                    finished.run();
                });
            }
        }, "Luma document export").start();
    }
}
