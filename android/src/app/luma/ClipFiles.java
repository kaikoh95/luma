package app.luma;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.Toast;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;
import java.util.function.Consumer;
import org.json.JSONObject;

/** Storage Access Framework documents and explicit paste. No external storage permission. */
final class ClipFiles {
    interface Task<T> { T run(Hub hub) throws Exception; }
    interface Worker { <T> void perform(Task<T> task, Consumer<T> success); }
    private static final int PICK = 520, SAVE = 521;
    private final Activity activity;
    private final Worker worker;
    private final ContentResolver resolver;
    private JSONObject saving;
    private AlertDialog dialog;

    ClipFiles(Activity activity, Worker worker) {
        this.activity = activity;
        this.worker = worker;
        resolver = activity.getContentResolver();
    }

    void close() {
        saving = null;
        if (dialog != null) dialog.dismiss();
    }

    static String description(JSONObject clip) {
        String label;
        switch (clip.optString("kind")) {
            case "image": label = "Image"; break;
            case "audio": label = "Audio"; break;
            case "video": label = "Video"; break;
            default: label = "File";
        }
        return label + "  ·  " + size(clip.optLong("size")) + "  ·  " + ClipTransfer.mime(clip.optString("mime"));
    }

    private static String size(long bytes) {
        if (bytes < 0) return "Up to 32 MiB";
        if (bytes < 1024) return bytes + " B";
        return bytes < 1048576 ? String.format(Locale.getDefault(), "%.1f KiB", bytes / 1024.0)
                : String.format(Locale.getDefault(), "%.1f MiB", bytes / 1048576.0);
    }

    void pick() {
        try {
            activity.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK);
        } catch (RuntimeException e) { toast("A document picker is unavailable."); }
    }

    void saveAs(JSONObject clip) {
        try {
            String name = ClipTransfer.basename(clip.optString("name"));
            Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(ClipTransfer.mime(clip.optString("mime"))).putExtra(Intent.EXTRA_TITLE, name);
            saving = clip;
            activity.startActivityForResult(create, SAVE);
        } catch (RuntimeException e) { saving = null; toast("Could not open the save picker for this file."); }
    }

    void result(int request, int result, Intent data) {
        if (request != PICK && request != SAVE) return;
        JSONObject save = saving;
        saving = null;
        if (result != Activity.RESULT_OK || data == null) return;
        Uri uri = data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            toast("Choose a file from the system document picker.");
            return;
        }
        if (request == PICK) inspect(uri);
        else if (save != null) download(save, uri, false);
    }

    /** Called only by tapping Paste in the shared clipboard. */
    void paste(EditText text, boolean filesAvailable) {
        try {
            ClipData primary = activity.getSystemService(ClipboardManager.class).getPrimaryClip();
            if (primary == null || primary.getItemCount() == 0) { toast("Clipboard is empty."); return; }
            ClipData.Item first = primary.getItemAt(0);
            Uri uri = first.getUri();
            if (uri != null && "content".equals(uri.getScheme())) {
                if (filesAvailable) inspect(uri);
                else toast("Update your coordinator to share files.");
                return;
            }
            CharSequence raw = first.getText();
            if (raw == null && uri != null && "https".equals(uri.getScheme())) raw = uri.toString();
            if (raw == null) { toast("Use Choose file to share this item."); return; }
            String value = raw.toString();
            if (value.length() > 1800) { toast("Paste up to 1,800 characters, or share a file."); return; }
            text.setText(value);
            text.setSelection(value.length());
            text.requestFocus();
        } catch (RuntimeException unavailable) { toast("Use Choose file to share this item."); }
    }

    private static final class Document {
        final String name, mime;
        final long size;
        Document(String name, String mime, long size) {
            this.name = ClipTransfer.basename(name);
            this.mime = ClipTransfer.mime(mime);
            this.size = size;
        }
    }

    private Document describe(Uri uri) throws Hub.Error {
        String name = "attachment";
        long bytes = -1;
        try (Cursor c = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME), s = c.getColumnIndex(OpenableColumns.SIZE);
                if (n >= 0 && !c.isNull(n)) name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) bytes = c.getLong(s);
            }
            if (bytes == 0 || bytes > ClipTransfer.LIMIT)
                throw new Hub.Error(0, "Choose a nonempty file no larger than 32 MiB.");
            return new Document(name, resolver.getType(uri), bytes);
        } catch (SecurityException denied) {
            throw new Hub.Error(0, "Access denied. Use Choose file to select a readable copy or cancel to skip.");
        } catch (RuntimeException error) {
            throw new Hub.Error(0, "Can’t read this item. Choose a file with a short, valid name.");
        }
    }

    private void inspect(Uri uri) {
        worker.perform(hub -> describe(uri), doc -> dialog = new AlertDialog.Builder(activity).setTitle("Share with your account?")
            .setMessage(doc.name + "\n" + doc.mime + "  ·  " + size(doc.size) +
                    "\n\nThe coordinator stores this file according to your clipboard retention setting. Enabled devices on your account can download a copy.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Share file", (a,w) -> upload(uri, doc)).show());
    }

    private void upload(Uri uri, Document doc) {
        worker.perform(hub -> {
            File file = File.createTempFile("luma-upload-", ".part", activity.getCacheDir());
            try {
                // A bounded snapshot provides a reliable Content-Length even for virtual documents.
                try (InputStream in = resolver.openInputStream(uri); OutputStream out = new FileOutputStream(file)) {
                    ClipTransfer.copy(in, out, doc.size);
                } catch (SecurityException denied) {
                    throw new Hub.Error(0, "File access expired. Pick the file again or skip sharing.");
                } catch (Exception error) {
                    throw new Hub.Error(0, "Could not read the complete file. Choose a nonempty item up to 32 MiB.");
                }
                try (InputStream data = new FileInputStream(file)) {
                    hub.upload(doc.name, doc.mime, file.length(), data, null);
                }
                return true;
            } finally { file.delete(); }
        }, success -> toast("File shared"));
    }

    private boolean granted(Uri uri) {
        // The four-argument check requires an explicit URI grant. Provider-wide access is insufficient.
        return CopyPolicy.content(uri.getScheme(), uri.getEncodedAuthority(), uri.getPath(), uri.getQuery(), uri.getFragment())
                && activity.checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
                    Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED;
    }

    void copied(Hub hub, Uri uri, PinnedHttps.Cancellation call) throws Exception {
        call.check();
        if (!granted(uri)) throw new IOException();
        Document doc = describe(uri);
        if (doc.size < 1 || !CopyPolicy.file(doc.name) || !granted(uri)) throw new IOException();
        call.check();
        // A source must supply a size. Automatic transfers never spool clipboard content to storage.
        try (InputStream data = resolver.openInputStream(uri)) {
            if (data == null) throw new IOException();
            InputStream checked = new FilterInputStream(data) {
                @Override public int read() throws IOException { call.check(); return super.read(); }
                @Override public int read(byte[] bytes, int start, int length) throws IOException {
                    call.check();
                    return super.read(bytes, start, length);
                }
            };
            hub.upload(doc.name, doc.mime, doc.size, checked, call);
        }
    }

    void copy(JSONObject clip) { download(clip, null, false); }
    void preview(JSONObject clip) { download(clip, null, true); }

    private void download(JSONObject clip, Uri destination, boolean preview) {
        worker.perform(hub -> {
            String name;
            try { name = ClipTransfer.basename(clip.optString("name")); }
            catch (IllegalArgumentException e) { throw new Hub.Error(0, "This filename is unavailable."); }
            File file = File.createTempFile("luma-download-", ".part", activity.getCacheDir());
            try {
                hub.download(clip, file);
                try {
                    if (preview) return raster(file);
                    if (destination == null) return ClipProvider.publish(activity, file, name, clip.optString("mime"));
                    try (InputStream in = new FileInputStream(file); OutputStream out = resolver.openOutputStream(destination, "w")) {
                        ClipTransfer.copy(in, out, clip.getLong("size"));
                    }
                    return Boolean.TRUE;
                } catch (SecurityException denied) {
                    throw new Hub.Error(0, "Access denied. Use Save as and choose another folder.");
                } catch (Exception e) {
                    throw new Hub.Error(0, preview ? "Preview unavailable. Try Save as." : "Could not save the file.");
                }
            } finally { file.delete(); }
        }, result -> {
            if (result instanceof Uri) {
                try {
                    ClipData data = ClipData.newUri(resolver, clip.optString("name"), (Uri) result);
                    activity.getSystemService(ClipboardManager.class).setPrimaryClip(data);
                    toast("Copied for apps that accept files.");
                } catch (RuntimeException unavailable) { toast("Could not copy. Try Save as."); }
            } else if (result instanceof Bitmap) {
                ImageView image = new ImageView(activity);
                image.setAdjustViewBounds(true);
                image.setScaleType(ImageView.ScaleType.FIT_CENTER);
                image.setMaxHeight((int)(420 * activity.getResources().getDisplayMetrics().density));
                image.setImageBitmap((Bitmap) result);
                image.setContentDescription(clip.optString("name"));
                dialog = new AlertDialog.Builder(activity).setTitle(clip.optString("name"))
                    .setView(image).setPositiveButton("Close", null).show();
            } else toast("File saved");
        });
    }

    private static Bitmap raster(File file) {
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getPath(), opts);
        if (opts.outMimeType == null || !opts.outMimeType.matches("image/(png|jpeg|gif|webp)") ||
                opts.outWidth <= 0 || opts.outHeight <= 0 || opts.outWidth > 16384 || opts.outHeight > 16384 ||
                (long)opts.outWidth * opts.outHeight > 48_000_000L) throw new IllegalArgumentException();
        opts.inJustDecodeBounds = false;
        opts.inSampleSize = 1;
        while (Math.max(opts.outHeight, opts.outWidth) / opts.inSampleSize > 1024) opts.inSampleSize *= 2;
        Bitmap image = BitmapFactory.decodeFile(file.getPath(), opts);
        if (image == null) throw new IllegalArgumentException();
        return image;
    }

    private void toast(String message) { Toast.makeText(activity, message, Toast.LENGTH_LONG).show(); }
}
