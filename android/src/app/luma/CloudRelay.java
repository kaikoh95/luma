package app.luma;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** Uses system CA and hostname verification. Never attach a bearer header to the relay. */
final class CloudRelay {
    private static final int LIMIT = 1024 * 1024;
    private final String pin;

    CloudRelay(String pin) { this.pin = pin; }

    PinnedHttps.Response request(String path, JSONObject data, String token) throws Exception {
        TaskBox task = new TaskBox(path, pin, token, data.optString("code", null), data);
        String box = task.seal(new JSONObject(task.fields()).toString());
        if (box.length() > 32768) throw new Hub.Error(0, "Shorten this Luma sync request.");
        byte[] packet = new JSONObject().put("op", "send").put("pin", pin).put("box", box)
                .toString().getBytes(StandardCharsets.UTF_8);
        URL endpoint = new URL(Pairing.CLOUD + "/api/tasks");
        HttpsURLConnection c = (HttpsURLConnection)endpoint.openConnection();
        try {
            c.setUseCaches(false);
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10000);
            c.setReadTimeout(50000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(packet.length);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = c.getOutputStream()) { out.write(packet); }
            // Only a verified response inside the box can revoke the local pairing.
            if (c.getResponseCode() != 200 || !endpoint.toString().equals(c.getURL().toString())
                    || c.getContentLengthLong() > LIMIT) throw new IOException();
            ByteArrayOutputStream received = new ByteArrayOutputStream();
            try (InputStream stream = c.getInputStream()) {
                byte[] chunk = new byte[8192];
                for (int count; (count = stream.read(chunk)) != -1;) {
                    if (received.size() + count > LIMIT) throw new IOException();
                    received.write(chunk, 0, count);
                }
            }
            JSONObject outer = new JSONObject(received.toString("UTF-8"));
            JSONObject inner = new JSONObject(task.open(outer.getString("box")));
            int status = task.verifiedStatus(inner.get("request"), inner.get("status"));
            return new PinnedHttps.Response(status, inner.getJSONObject("data").toString());
        } finally {
            c.disconnect();
        }
    }
}
