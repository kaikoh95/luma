package app.luma;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;

/** No filenames are used as paths in the app's cache. */
final class ClipTransfer {
    static final int LIMIT = 32 * 1024 * 1024;

    static String basename(String raw) {
        if (raw == null || raw.length() > 240 || raw.contains("/") || raw.contains("\\") || raw.matches("(?s).*\\p{C}.*") ||
                raw.matches("^[A-Za-z]:.*")) throw new IllegalArgumentException("Invalid filename");
        String name = Normalizer.normalize(raw.trim(), Normalizer.Form.NFC)
                .replaceAll("[:*?\"<>|]", "_").replaceAll("^[. ]+|[. ]+$", "");
        if (name.isEmpty() || name.getBytes(StandardCharsets.UTF_8).length > 240)
            throw new IllegalArgumentException("Use a short filename");
        return name;
    }

    static String encoded(String name) throws IOException {
        return URLEncoder.encode(basename(name), "UTF-8").replace("+", "%20").replace("*", "%2A");
    }

    static String mime(String raw) {
        return raw != null && raw.length() <= 127 && raw.matches("[-a-zA-Z0-9.+_]+/[-a-zA-Z0-9.+_]+")
                ? raw : "application/octet-stream";
    }

    static void copy(InputStream in, OutputStream out, long expected) throws IOException {
        if (in == null || out == null || expected == 0 || expected > LIMIT) throw new IOException("Invalid file size");
        byte[] buffer = new byte[64 * 1024];
        long count = 0;
        int n;
        while ((n = in.read(buffer)) != -1) {
            count += n;
            if (count > LIMIT || (expected > 0 && count > expected)) throw new IOException("File too large");
            out.write(buffer, 0, n);
        }
        if (count == 0 || (expected > 0 && count != expected)) throw new IOException("File incomplete");
    }
}
