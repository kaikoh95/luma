package app.luma;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;

/** One authenticated offset at a time. A partial file is never published to Android. */
final class CloudClips {
    static final int CHUNK = 384 * 1024;
    interface Exchange { Reply send(Map<String,Object> fields) throws Exception; }
    interface Reply { Object get(String key); }
    private static final Base64.Encoder ENCODE = Base64.getUrlEncoder().withoutPadding();
    private final Exchange exchange;

    CloudClips(Exchange exchange) { this.exchange = exchange; }

    private static void require(boolean condition) throws IOException {
        if (!condition) throw new IOException("Incomplete clipboard transfer");
    }

    private static Map<String,Object> packet(String op, String id) {
        Map<String,Object> body = new LinkedHashMap<>();
        body.put("op", op);
        if (id != null) body.put("id", id);
        return body;
    }

    static Map<String,Object> write(String id, int offset, byte[] bytes) {
        Map<String,Object> part = packet("write", id);
        part.put("offset", offset);
        part.put("bytes", ENCODE.encodeToString(bytes));
        return part;
    }

    private static String hex(byte[] hash) {
        StringBuilder text = new StringBuilder();
        for (byte value : hash)
            text.append(Character.forDigit((value >> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
        return text.toString();
    }

    void upload(String name, String mime, long size, InputStream stream) throws Exception {
        require(size > 0 && size <= ClipTransfer.LIMIT && stream != null);
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        Map<String,Object> begin = packet("begin", null);
        begin.put("name", ClipTransfer.basename(name));
        begin.put("mime", ClipTransfer.mime(mime));
        begin.put("size", size);
        String id = (String)exchange.send(begin).get("id");
        require(ChatSession.valid(id));
        try {
            int offset = 0;
            while (offset < size) {
                byte[] bytes = new byte[(int)Math.min(CHUNK, size - offset)];
                for (int read = 0; read < bytes.length;) {
                    int count = stream.read(bytes, read, bytes.length - read);
                    require(count > 0);
                    read += count;
                }
                digest.update(bytes);
                boolean last = offset + bytes.length == size;
                if (last) require(stream.read() == -1);
                Reply reply = exchange.send(write(id, offset, bytes));
                offset += bytes.length;
                require(Boolean.TRUE.equals(reply.get("ok")) && Integer.valueOf(offset).equals(reply.get("offset")));
                if (last) require(hex(digest.digest()).equals(reply.get("clip.fingerprint")));
                else require(reply.get("clip") == null);
            }
        } catch (Exception failure) {
            try { exchange.send(packet("cancel", id)); } catch (Exception ignored) { }
            throw failure;
        }
    }

    void download(String id, long size, String hash, OutputStream stream) throws Exception {
        require(ChatSession.valid(id) && size > 0 && size <= ClipTransfer.LIMIT && hash.matches("[0-9a-f]{64}"));
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        int offset = 0;
        while (offset < size) {
            Map<String,Object> request = packet("read", id);
            request.put("offset", offset);
            Reply reply = exchange.send(request);
            require(id.equals(reply.get("id")) && Integer.valueOf(offset).equals(reply.get("offset")));
            String encoded = (String)reply.get("bytes");
            require(encoded != null && encoded.length() <= CHUNK * 4 / 3 && !encoded.isEmpty());
            byte[] bytes = Base64.getUrlDecoder().decode(encoded);
            require(bytes.length > 0 && offset + bytes.length <= size && encoded.equals(ENCODE.encodeToString(bytes)));
            digest.update(bytes);
            stream.write(bytes);
            offset += bytes.length;
        }
        require(hash.equals(hex(digest.digest())));
    }
}
