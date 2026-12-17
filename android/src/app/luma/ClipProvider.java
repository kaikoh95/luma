package app.luma;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;

/** Private, read-only provider for the latest explicit Copy. Android grants access to a pasted URI. */
public final class ClipProvider extends ContentProvider {
    private static final long LIFETIME = 60L * 60 * 1000;
    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("copied_file", Context.MODE_PRIVATE);
    }
    private static Uri uri(String id) {
        return new Uri.Builder().scheme("content").authority("app.luma.clips").appendPath("copy").appendPath(id).build();
    }
    private static File file(Context context, String id) { return new File(context.getCacheDir(), "copy-" + id); }

    static synchronized Uri publish(Context context, File temp, String name, String mime) throws IOException {
        clear(context);
        String id = UUID.randomUUID().toString();
        File target = file(context, id);
        if (!temp.renameTo(target)) throw new IOException("Cache unavailable");
        boolean saved = prefs(context).edit().putString("id", id).putString("name", ClipTransfer.basename(name))
                .putString("mime", ClipTransfer.mime(mime)).putLong("expires", System.currentTimeMillis() + LIFETIME).commit();
        if (!saved) { target.delete(); throw new IOException("Copy unavailable"); }
        return uri(id);
    }

    static synchronized void clear(Context context) {
        String id = prefs(context).getString("id", "");
        prefs(context).edit().clear().apply();
        if (id.matches("[a-f0-9-]{36}")) {
            context.revokeUriPermission(uri(id), Intent.FLAG_GRANT_READ_URI_PERMISSION);
            file(context, id).delete();
        }
    }

    static synchronized void cleanUp(Context context) {
        long now = System.currentTimeMillis();
        SharedPreferences pref = prefs(context);
        String active = pref.getString("id", "");
        if (!active.isEmpty() && pref.getLong("expires", 0) <= now) {
            clear(context);
            active = "";
        }
        File[] cache = context.getCacheDir().listFiles();
        if (cache == null) return;
        for (File f : cache) {
            String name = f.getName();
            boolean orphan = name.matches("copy-[a-f0-9-]{36}") && !name.equals("copy-" + active);
            boolean partial = name.matches("luma-(upload|download)-[0-9-]+[.]part") && now - f.lastModified() > LIFETIME;
            if ((orphan || partial) && f.isFile()) f.delete();
        }
    }

    private File resolve(Uri requested) {
        SharedPreferences pref = prefs(getContext());
        String id = pref.getString("id", "");
        if (!id.matches("[a-f0-9-]{36}") || !uri(id).equals(requested)) return null;
        if (pref.getLong("expires", 0) <= System.currentTimeMillis()) return null;
        File file = file(getContext(), id);
        return file.isFile() ? file : null;
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri requested) {
        synchronized (ClipProvider.class) {
            if (resolve(requested) == null) return null;
            return prefs(getContext()).getString("mime", "application/octet-stream");
        }
    }

    @Override public ParcelFileDescriptor openFile(Uri requested, String mode) throws FileNotFoundException {
        synchronized (ClipProvider.class) {
            File file = resolve(requested);
            if (file == null || !"r".equals(mode)) throw new FileNotFoundException();
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        }
    }

    @Override public Cursor query(Uri requested, String[] projection, String selection, String[] args, String sort) {
        synchronized (ClipProvider.class) {
            String[] columns = projection == null ?
                    new String[]{ OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE } : projection;
            MatrixCursor rows = new MatrixCursor(columns);
            File file = resolve(requested);
            if (file != null) {
                MatrixCursor.RowBuilder row = rows.newRow();
                for (String column : columns) {
                    if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add(prefs(getContext()).getString("name", "attachment"));
                    else if (OpenableColumns.SIZE.equals(column)) row.add(file.length());
                    else row.add(null);
                }
            }
            return rows;
        }
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
