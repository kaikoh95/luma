package app.luma;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** One request, one fresh IV and one correlated, authenticated response. */
final class TaskBox {
    private final String pin;
    private final String request = UUID.randomUUID().toString();
    private final SecretKeySpec key;
    private final Map<String, Object> fields = new LinkedHashMap<>();

    TaskBox(String path, String pin, String token, String code, Object data) throws Exception {
        if (!pin.matches("[0-9a-f]{64}")) throw new IOException();
        this.pin = pin;
        fields.put("request", request);
        fields.put("at", System.currentTimeMillis());
        fields.put("data", data);
        String secret;
        if ("/v1/pair".equals(path)) {
            if (token != null || code == null || !code.matches("[A-Za-z0-9_-]{43}")) throw new IOException();
            secret = code;
            fields.put("op", "pair");
        } else {
            if (token == null || token.isEmpty()) throw new IOException();
            secret = token;
            fields.put("token", token);
            if (path.matches("/v1/(state|resources|ask|sessions|placement|shares|unpair|destinations|goals|schedules|clipboard)")) {
                fields.put("op", path.substring(4));
            } else if (path.matches("/v1/jobs/[A-Za-z0-9_-]+/resolve")) {
                fields.put("op", "resolve");
                fields.put("id", path.split("/")[3]);
            } else throw new IOException();
        }
        key = new SecretKeySpec(MessageDigest.getInstance("SHA-256")
                .digest(secret.getBytes(StandardCharsets.UTF_8)), "AES");
    }

    Map<String, Object> fields() { return fields; }

    String route(String operation, int length) throws IOException {
        boolean file = "clipboard".equals(fields.get("op")) && "write".equals(operation);
        boolean longChat = "ask".equals(fields.get("op")) && length > 32768;
        if (length > (file ? 760000 : longChat ? 96 * 1024 : 32768)) throw new IOException("Luma sync request too large");
        return file ? "clipFile" : longChat ? "chatMessage" : "send";
    }

    private Cipher cipher(int mode, byte[] iv, String direction) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, key, new GCMParameterSpec(128, iv));
        cipher.updateAAD(("luma.task.v1:" + direction + ":" + pin).getBytes(StandardCharsets.UTF_8));
        return cipher;
    }

    String seal(String json) throws Exception {
        byte[] iv = new byte[12];
        new SecureRandom().nextBytes(iv);
        byte[] sealed = cipher(Cipher.ENCRYPT_MODE, iv, "request").doFinal(json.getBytes(StandardCharsets.UTF_8));
        byte[] box = Arrays.copyOf(iv, iv.length + sealed.length);
        System.arraycopy(sealed, 0, box, iv.length, sealed.length);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(box);
    }

    String open(String box) throws Exception {
        byte[] bytes = Base64.getUrlDecoder().decode(box);
        if (bytes.length < 28 || !box.equals(Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)))
            throw new IOException();
        byte[] clear = cipher(Cipher.DECRYPT_MODE, Arrays.copyOf(bytes, 12), "response")
                .doFinal(bytes, 12, bytes.length - 12);
        return new String(clear, StandardCharsets.UTF_8);
    }

    int verifiedStatus(Object correlation, Object status) throws IOException {
        if (!request.equals(correlation) || !(status instanceof Integer) || (Integer)status < 100 || (Integer)status > 599)
            throw new IOException();
        return (Integer)status;
    }
}
