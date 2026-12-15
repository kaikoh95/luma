package app.luma;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;

final class Hub {
    static class Error extends Exception {
        final int status;
        Error(int status, String message) { super(message); this.status = status; }
    }

    private static final String ALIAS = "luma.session.v1";
    private final PinnedHttps https;
    private final String token;
    final String id, origin;

    private Hub(JSONObject session) throws Exception {
        id = session.getString("deviceId");
        token = session.getString("token");
        origin = session.getString("origin");
        if (id.isEmpty() || token.isEmpty()) throw new IOException();
        https = new PinnedHttps(origin, session.getString("pin"));
    }

    static Hub pair(Context context, Pairing invite, String name, JSONArray capabilities) throws Exception {
        JSONObject request = new JSONObject().put("code", invite.code).put("platform", "android")
                .put("name", name).put("capabilities", capabilities);
        JSONObject session = response(new PinnedHttps(invite.origin, invite.pin)
                .request("/v1/pair", request.toString(), null));
        session.put("origin", invite.origin).put("pin", invite.pin);
        Hub hub = new Hub(session);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] encrypted = cipher.doFinal(session.toString().getBytes(StandardCharsets.UTF_8));
        byte[] record = Arrays.copyOf(cipher.getIV(), 12 + encrypted.length);
        System.arraycopy(encrypted, 0, record, 12, encrypted.length);
        if (!storage(context).edit().remove("chatId").putString("session", Base64.encodeToString(record, Base64.NO_WRAP)).commit())
            throw new Error(0, "Could not store this connection. Unpair the phone on your Mac and retry.");
        return hub;
    }

    static Hub load(Context context) throws Exception {
        String data = storage(context).getString("session", null);
        if (data == null) return null;
        byte[] record = Base64.decode(data, Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, record, 0, 12));
        byte[] session = cipher.doFinal(record, 12, record.length - 12);
        return new Hub(new JSONObject(new String(session, StandardCharsets.UTF_8)));
    }

    static void clear(Context context) {
        storage(context).edit().clear().apply();
    }

    static String chatId(Context context, boolean newChat) {
        SharedPreferences prefs = storage(context);
        String previous = prefs.getString("chatId", null);
        String id = ChatSession.restore(newChat ? null : previous);
        if (!id.equals(previous)) prefs.edit().putString("chatId", id).apply();
        return id;
    }

    private static SharedPreferences storage(Context context) {
        return context.getSharedPreferences("pairing", Context.MODE_PRIVATE);
    }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey current = (SecretKey) store.getKey(ALIAS, null);
        if (current != null || !create) return current;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return generator.generateKey();
    }

    JSONObject state() throws Exception {
        JSONObject state = response(https.request("/v1/state", null, token));
        if (!id.equals(state.getString("self"))) throw new Error(401, "This connection has changed.");
        state.getJSONArray("devices");
        state.getJSONArray("jobs");
        return state;
    }

    JSONObject ask(String text, String target, String chatId) throws Exception {
        return post("/v1/ask", new JSONObject().put("text", text).put("target", target).put("chatId", chatId));
    }

    JSONObject resolve(String jobId, String status, String result) throws Exception {
        if (!jobId.matches("[A-Za-z0-9_-]+")) throw new IllegalArgumentException();
        JSONObject body = new JSONObject().put("status", status);
        if (result != null) body.put("result", result);
        return post("/v1/jobs/" + jobId + "/resolve", body).getJSONObject("job");
    }

    JSONObject goal(String op, String id, String mode, String brief, String target) throws Exception {
        JSONObject request = new JSONObject().put("op", op);
        if (op.equals("create")) request.put("mode", mode).put("brief", brief).put("target", target);
        else request.put("id", id);
        return post("/v1/goals", request).getJSONObject("goal");
    }

    void schedule(JSONObject command) throws Exception {
        if (!post("/v1/schedules", command).getBoolean("ok")) throw new Error(0, "The schedule could not be updated.");
    }

    void share(String accountId, JSONArray capabilities) throws Exception {
        JSONObject grant = new JSONObject().put("deviceId", id).put("accountId", accountId)
                .put("capabilities", capabilities);
        if (!post("/v1/shares", grant).getBoolean("ok")) throw new Error(0, "Could not update access.");
    }

    JSONObject clipboard(String key, Object value) throws Exception {
        return post("/v1/clipboard", new JSONObject().put(key, value));
    }

    void upload(String name, String mime, java.io.File file) throws Exception {
        try (java.io.InputStream data = new java.io.FileInputStream(file)) {
            JSONObject result = response(https.upload(token, name, mime, file.length(), data));
            if (!result.optBoolean("ok")) throw new Error(0, "Upload did not finish.");
        }
    }

    void download(JSONObject clip, java.io.File file) throws Exception {
        try (java.io.OutputStream data = new java.io.FileOutputStream(file)) {
            PinnedHttps.Response r = https.download(token, clip.getString("id"), clip.getLong("size"), data);
            if (r.status != 200) {
                response(r);
                throw new Error(0, "The attachment is incomplete.");
            }
        }
    }

    void unpair() throws Exception { post("/v1/unpair", new JSONObject()); }

    private JSONObject post(String path, JSONObject body) throws Exception {
        return response(https.request(path, body.toString(), token));
    }

    private static JSONObject response(PinnedHttps.Response r) throws Exception {
        if (r.status < 200 || r.status >= 300) {
            String message = "The Mac returned an error (" + r.status + ").";
            try { message = new JSONObject(r.body).optString("error", message); }
            catch (Exception ignored) { }
            throw new Error(r.status, message);
        }
        return new JSONObject(r.body);
    }
}
