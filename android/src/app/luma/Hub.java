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
    private final CloudRelay relay;
    boolean cloud() { return relay != null; }
    private final String token;
    final String id, origin;

    private Hub(JSONObject session) throws Exception {
        id = session.getString("deviceId");
        token = session.getString("token");
        origin = session.getString("origin");
        if (id.isEmpty() || token.isEmpty() || !Pairing.supportedOrigin(origin)) throw new IOException();
        String pin = session.getString("pin");
        relay = Pairing.CLOUD.equals(origin) ? new CloudRelay(pin) : null;
        https = relay == null ? new PinnedHttps(origin, pin) : null;
    }

    static Hub pair(Context context, Pairing invite, String name) throws Exception {
        JSONObject request = new JSONObject().put("code", invite.code).put("platform", "android")
                .put("name", name);
        Actions.discover(context, request);
        JSONObject session = invite.cloud()
                ? response(new CloudRelay(invite.pin).request("/v1/pair", request, null))
                : response(new PinnedHttps(invite.origin, invite.pin).request("/v1/pair", request.toString(), null));
        session.put("origin", invite.origin).put("pin", invite.pin);
        Hub hub = new Hub(session);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] encrypted = cipher.doFinal(session.toString().getBytes(StandardCharsets.UTF_8));
        byte[] record = Arrays.copyOf(cipher.getIV(), 12 + encrypted.length);
        System.arraycopy(encrypted, 0, record, 12, encrypted.length);
        if (!storage(context).edit().remove("chatId").remove("chatTarget").remove("chatModes").remove("autoRunId").remove("attempts")
                .remove("previewOffered").remove("previewEnabled").remove("copySyncId").remove("copyTime")
                .remove("fileSyncId").remove("fileTime")
                .putString("session", Base64.encodeToString(record, Base64.NO_WRAP)).commit())
            throw new Error(0, "Could not store this connection. Unpair the phone on your coordinator and retry.");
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

    // Task card opt-in is specific to this pairing. Screen consent is never stored.
    boolean offeredPreview(Context context) {
        return id.equals(storage(context).getString("previewOffered", null));
    }

    boolean previewEnabled(Context context) {
        return id.equals(storage(context).getString("previewEnabled", null));
    }

    void previewEnabled(Context context, boolean enabled) {
        storage(context).edit().putString("previewOffered", id).putString("previewEnabled", enabled ? id : null).apply();
    }

    long copiedAfter(Context context, boolean files) {
        SharedPreferences prefs = storage(context);
        return id.equals(prefs.getString(files ? "fileSyncId" : "copySyncId", null)) ?
                prefs.getLong(files ? "fileTime" : "copyTime", 0) : 0;
    }

    void copiedAfter(Context context, boolean files, long timestamp) {
        storage(context).edit().putString(files ? "fileSyncId" : "copySyncId", timestamp > 0 ? id : null)
                .putLong(files ? "fileTime" : "copyTime", timestamp).apply();
    }

    boolean autoRun(Context context) {
        return id.equals(storage(context).getString("autoRunId", null));
    }

    boolean setAutoRun(Context context, boolean enabled) {
        SharedPreferences prefs = storage(context);
        if (prefs.edit().putString("autoRunId", enabled ? id : null).commit()) return true;
        prefs.edit().remove("autoRunId").apply();
        return false;
    }

    private JSONObject attempts(Context context) throws Exception {
        return new JSONObject(storage(context).getString("attempts", "{}"));
    }

    boolean attempted(Context context, String job) {
        try { return attempts(context).has(job); }
        catch (Exception unavailable) { return true; }
    }

    // Record before claiming. A timeout or restart leaves this action for manual review.
    void rememberAttempt(Context context, String job, long until, boolean accountRun) throws Exception {
        long now = System.currentTimeMillis();
        JSONObject previous = attempts(context);
        if ((!accountRun && !autoRun(context)) || previous.has(job) || until <= now || until > now + 90000)
            throw new Error(0, "Remote approval changed. Review this request on your phone.");
        JSONObject active = new JSONObject();
        for (java.util.Iterator<String> ids = previous.keys(); ids.hasNext();) {
            String key = ids.next();
            if (previous.optLong(key) > now) active.put(key, previous.getLong(key));
        }
        if (!storage(context).edit().putString("attempts", active.put(job, until).toString()).commit())
            throw new Error(0, "Couldn’t save approval. Review this request on your phone.");
    }

    static String chatId(Context context, boolean newChat) {
        SharedPreferences prefs = storage(context);
        String previous = prefs.getString("chatId", null);
        String id = ChatSession.restore(newChat ? null : previous);
        if (!id.equals(previous)) prefs.edit().putString("chatId", id).remove("chatTarget").apply();
        return id;
    }

    static boolean hasChat(Context context) {
        return ChatSession.valid(storage(context).getString("chatId", null));
    }

    static ChatSession.Modes chatModes(Context context) {
        return new ChatSession.Modes(storage(context).getString("chatModes", ""));
    }

    static void saveModes(Context context, String modes) {
        storage(context).edit().putString("chatModes", modes).apply();
    }

    static void selectChat(Context context, String chat, String target) {
        if (ChatSession.valid(chat)) storage(context).edit().putString("chatId", chat).putString("chatTarget", target).apply();
    }

    static String chatTarget(Context context) {
        return storage(context).getString("chatTarget", "");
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

    JSONObject state(JSONObject report) throws Exception {
        JSONObject state = cloud() ? post("/v1/state", new JSONObject().put("report", report))
                : response(https.request("/v1/state", null, token));
        if (cloud() && !Boolean.TRUE.equals(state.opt("clipSyncV1"))) state.put("clipSync", false).put("clips", new JSONArray());
        if (!id.equals(state.getString("self"))) throw new Error(401, "This connection has changed.");
        state.getJSONArray("devices");
        state.getJSONArray("jobs");
        return state;
    }

    JSONObject ask(String text, String target, String chatId, String turn, String previous, boolean agent) throws Exception {
        return post("/v1/ask", new JSONObject(ChatSession.ask(text, target, chatId, turn, previous, agent)));
    }

    JSONObject task(String chat, String turn, boolean stop) throws Exception {
        return post("/v1/sessions", new JSONObject(ChatSession.task(chat, turn, stop)));
    }

    JSONObject pause(String chat, String turn) throws Exception {
        return post("/v1/sessions", new JSONObject(ChatSession.pause(chat, turn)));
    }

    JSONObject resume(String chat, String prior, String target, String turn, String text, String revision) throws Exception {
        return post("/v1/ask", new JSONObject(ChatSession.resume(chat, prior, target, turn, text, revision)));
    }

    JSONObject watch(JSONObject request, PinnedHttps.Cancellation read) throws Exception {
        if (!"watch".equals(request.getString("op"))) throw new IllegalArgumentException();
        return sessions(request, read);
    }

    void phoneFrame(String job, byte[] image, PinnedHttps.Cancellation upload) throws Exception {
        JSONObject request = new JSONObject(ChatSession.phoneFrame(job, image));
        if (!Boolean.TRUE.equals(sessions(request, upload).opt("ok"))) throw new Error(0, "Preview unavailable.");
    }

    boolean phoneScreen(String requestId, byte[] image, PinnedHttps.Cancellation upload) throws Exception {
        JSONObject request = new JSONObject(ChatSession.phoneScreen(requestId, image));
        return Boolean.TRUE.equals(sessions(request, upload).opt("ok"));
    }

    private JSONObject sessions(JSONObject request, PinnedHttps.Cancellation read) throws Exception {
        read.check();
        return response(cloud() ? relay.request("/v1/sessions", request, token, read)
                : https.sessions(request.toString(), token, read));
    }

    JSONObject choose(String id, String target, boolean approve) throws Exception {
        JSONObject body = new JSONObject().put("id", id).put("target", target == null ? JSONObject.NULL : target);
        if (approve && target != null) body.put("approve", true);
        return post("/v1/placement", body);
    }

    JSONObject resolve(String jobId, String status, String result) throws Exception {
        return resolve(jobId, status, result, null, null);
    }

    JSONObject resolve(String jobId, String status, String result, Long approval, PhoneAI answer) throws Exception {
        if (!jobId.matches("[A-Za-z0-9_-]+")) throw new IllegalArgumentException();
        JSONObject body = new JSONObject().put("status", status);
        if (result != null) body.put("result", result);
        if (approval != null) body.put("approval", approval.longValue());
        if (answer != null && answer.measured())
            body.put("usage", new JSONObject().put("input", answer.input).put("output", answer.output));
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
        if (!"enabled".equals(key) && !"delete".equals(key) && !"text".equals(key)) throw new IllegalArgumentException();
        return post("/v1/clipboard", new JSONObject().put(key, value));
    }

    void copiedText(String text, PinnedHttps.Cancellation call) throws Exception {
        call.check();
        JSONObject body = new JSONObject().put("text", text);
        JSONObject reply = response(cloud() ? relay.request("/v1/clipboard", body, token, call)
                : https.clipboard(body.toString(), token, call));
        if (!Boolean.TRUE.equals(reply.opt("ok"))) throw new Error(0, "Text couldn’t be shared.");
    }

    private CloudClips cloudClips(PinnedHttps.Cancellation call) {
        return new CloudClips(fields -> {
            PinnedHttps.Cancellation check = "cancel".equals(fields.get("op")) ? new PinnedHttps.Cancellation() : call;
            if (check != null) check.check();
            JSONObject response = response(relay.request("/v1/clipboard", new JSONObject(fields), token, check));
            return key -> "clip.fingerprint".equals(key) && response.optJSONObject("clip") != null ?
                    response.optJSONObject("clip").opt("fingerprint") : response.opt(key);
        });
    }

    void upload(String name, String mime, long size, java.io.InputStream data, PinnedHttps.Cancellation call) throws Exception {
        if (cloud()) { cloudClips(call).upload(name, mime, size, data); return; }
        JSONObject result = response(https.upload(token, name, mime, size, data, call));
        if (!result.optBoolean("ok")) throw new Error(0, "Upload did not finish.");
    }

    void download(JSONObject clip, java.io.File file) throws Exception {
        try (java.io.OutputStream data = new java.io.FileOutputStream(file)) {
            if (cloud()) {
                cloudClips(null).download(clip.getString("id"), clip.getLong("size"), clip.getString("fingerprint"), data);
                return;
            }
            PinnedHttps.Response r = https.download(token, clip.getString("id"), clip.getLong("size"), data);
            if (r.status != 200) {
                response(r);
                throw new Error(0, "The attachment is incomplete.");
            }
        }
    }

    void reportResources(JSONObject sample) throws Exception {
        post("/v1/resources", sample);
    }

    void unpair() throws Exception { post("/v1/unpair", new JSONObject()); }

    private JSONObject post(String path, JSONObject body) throws Exception {
        if (cloud()) return response(relay.request(path, body, token));
        return response(https.request(path, body.toString(), token));
    }

    private static JSONObject response(PinnedHttps.Response r) throws Exception {
        if (r.status < 200 || r.status >= 300) {
            String message = "The coordinator returned an error (" + r.status + ").";
            try { message = new JSONObject(r.body).optString("error", message); }
            catch (Exception ignored) { }
            throw new Error(r.status, message);
        }
        return new JSONObject(r.body);
    }
}
