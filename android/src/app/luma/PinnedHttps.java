package app.luma;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/** Trust is scoped to the exact certificate printed in the invitation, including on the first POST. */
final class PinnedHttps {
    /** A foreground exchange can be abandoned without touching any other connection. */
    static final class Cancellation {
        private static final Executor RELEASE = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "Luma disconnect");
            t.setDaemon(true);
            return t;
        });
        private HttpsURLConnection connection;
        private boolean cancelled;

        synchronized void attach(HttpsURLConnection current) throws IOException {
            check();
            connection = current;
        }
        synchronized void check() throws IOException {
            if (cancelled) throw new InterruptedIOException();
        }
        synchronized void cancel() {
            cancelled = true;
            // Android may perform socket IO on disconnect. Never do that on the UI thread.
            if (connection != null) RELEASE.execute(connection::disconnect);
            connection = null;
        }
        synchronized void finished() { connection = null; }
    }

    static final class Response {
        final int status;
        final String body;
        Response(int status, String body) { this.status = status; this.body = body; }
    }

    private final String origin;
    private final SSLSocketFactory sockets;
    private final String pin;

    PinnedHttps(String origin, String pin) throws Exception {
        Pairing.https(origin);
        this.origin = origin;
        this.pin = pin;
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[] { new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException();
            }
            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException();
                chain[0].checkValidity();
                if (!matches(chain[0])) throw new CertificateException("Unexpected Luma certificate");
            }
        }}, null);
        sockets = tls.getSocketFactory();
    }

    private boolean matches(X509Certificate leaf) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(leaf.getEncoded());
            StringBuilder hex = new StringBuilder(64);
            for (byte b : digest)
                hex.append(Character.forDigit((b >> 4) & 15, 16)).append(Character.forDigit(b & 15, 16));
            return pin.equals(hex.toString());
        } catch (Exception invalid) { return false; }
    }

    Response request(String path, String json, String token) throws Exception {
        return exchange(path, json, token, null, null, 0, null, null, null);
    }

    Response sessions(String json, String token, Cancellation read) throws Exception {
        return exchange("/v1/sessions", json, token, null, null, 0, null, null, read);
    }

    Response clipboard(String json, String token, Cancellation call) throws Exception {
        return exchange("/v1/clipboard", json, token, null, null, 0, null, null, call);
    }

    Response upload(String token, String name, String mime, long size, InputStream source) throws Exception {
        return upload(token, name, mime, size, source, null);
    }

    Response upload(String token, String name, String mime, long size, InputStream source, Cancellation call) throws Exception {
        if (size < 1 || size > ClipTransfer.LIMIT || source == null) throw new IllegalArgumentException();
        return exchange("/v1/clips", null, token, source, null, size, ClipTransfer.encoded(name), ClipTransfer.mime(mime), call);
    }

    Response download(String token, String id, long size, OutputStream destination) throws Exception {
        if (!id.matches("[a-f0-9-]{36}") || size < 1 || size > ClipTransfer.LIMIT || destination == null)
            throw new IllegalArgumentException();
        return exchange("/v1/clips/" + id, null, token, null, destination, size, null, null, null);
    }

    private Response exchange(String path, String json, String token, InputStream source, OutputStream destination,
                              long size, String encodedName, String mime, Cancellation read) throws Exception {
        if (!path.startsWith("/v1/")) throw new IllegalArgumentException();
        URL url = new URL(origin + path);
        HttpsURLConnection c = (HttpsURLConnection) url.openConnection(Proxy.NO_PROXY);
        try {
            c.setSSLSocketFactory(sockets);
            // The coordinator's local IP can change. The scanned certificate is its identity.
            c.setHostnameVerifier((host, session) -> {
                try {
                    return host.equalsIgnoreCase(url.getHost())
                            && matches((X509Certificate)session.getPeerCertificates()[0]);
                } catch (Exception invalid) { return false; }
            });
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(5000);
            c.setReadTimeout("/v1/ask".equals(path) ? 45000 : 12000);
            if (source != null || destination != null) c.setReadTimeout(60000);
            if ("/v1/resources".equals(path)) {
                c.setConnectTimeout(3000);
                c.setReadTimeout(3000);
            }
            if (destination != null) c.setRequestProperty("Accept-Encoding", "identity");
            c.setRequestProperty("Accept", destination == null ? "application/json" : "*/*");
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            if (read != null) {
                c.setReadTimeout(15000);
                read.attach(c);
            }
            if (source != null) {
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode((int)size);
                c.setRequestProperty("X-Luma-Filename", encodedName);
                c.setRequestProperty("Content-Type", mime);
                try (OutputStream out = c.getOutputStream()) { ClipTransfer.copy(source, out, size); }
            } else if (json != null) {
                byte[] payload = json.getBytes(StandardCharsets.UTF_8);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(payload.length);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = c.getOutputStream()) { out.write(payload); }
            }
            if (read != null) read.check();
            int status = c.getResponseCode();
            if (status >= 300 && status < 400) throw new IOException("Redirect refused");
            if (status == 200 && destination != null) {
                try (InputStream in = c.getInputStream()) { ClipTransfer.copy(in, destination, size); }
                return new Response(200, "");
            }
            try (InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream()) {
                if (in == null) return new Response(status, "");
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    if (out.size() + n > 4 * 1024 * 1024) throw new IOException("Oversized response");
                    out.write(buffer, 0, n);
                }
                if (read != null) read.check();
                return new Response(status, out.toString("UTF-8"));
            }
        } finally {
            if (read != null) read.finished();
            c.disconnect();
        }
    }
}
