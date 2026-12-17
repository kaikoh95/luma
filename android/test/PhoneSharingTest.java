package app.luma;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import java.util.Map;
import java.util.Random;

/** Pure device policy and transfer tests. No phone, clipboard or capture access. */
public final class PhoneSharingTest {
    interface Attempt { void run() throws Exception; }
    private static void check(boolean passed) { if (!passed) throw new AssertionError(); }
    private static void reject(Attempt test) throws Exception {
        try { test.run(); throw new AssertionError(); }
        catch (IllegalArgumentException | IOException expected) { }
    }

    private static void previews() throws Exception {
        String id = ChatSession.restore(null), job = ChatSession.restore(null);
        ScreenRequest offer = ScreenRequest.parse(id, job, "Mac", 300000L, "requested", 10000L);
        check(offer != null && offer.expiry == 190000L);
        check(!offer.same(ScreenRequest.parse(job, id, "Mac", 300000L, "requested", 10000L)));
        check(!offer.same(ScreenRequest.parse(id, job, "Elsewhere", 300000L, "requested", 10000L)));
        check(ScreenRequest.parse(id, job, "Mac\nElsewhere", 300000L, "requested", 10000L) == null);
        check(ScreenRequest.parse(id, job, "Mac", 300000L, "sharing", 10000L) == null);
        check(ScreenRequest.parse(id, job, "Mac", 10000L, "requested", 10000L) == null);
        check(Arrays.equals(ScreenRequest.frameSize(1600, 3200), new int[]{400,800}));
        check(Arrays.equals(ScreenRequest.frameSize(3200, 1600), new int[]{1280,640}));
        reject(() -> ScreenRequest.frameSize(-1, 1));
        reject(() -> ChatSession.phoneFrame("other", null));
        reject(() -> ChatSession.phoneScreen(id, new byte[20]));
        byte[] large = new byte[15001];
        large[0] = large[14999] = -1;
        large[1] = (byte)216;
        large[15000] = (byte)217;
        reject(() -> ChatSession.phoneScreen(id, large));
        check(ChatSession.phoneFrame(job, null).equals(Map.of("op", "phoneFrame", "jobId", job, "stop", true)));
        check(ChatSession.phoneScreen(id, null).equals(Map.of("op", "phoneScreen", "id", id, "action", "stop")));
    }

    private static void clipboard() {
        check(CopyPolicy.eligible("A shopping list for Café 雨"));
        check(CopyPolicy.eligible("https://example.org/article"));
        for (String bad : new String[]{"", "Hi\u200bthere", "x".repeat(1801), "123-456", "487120",
                "D7f84Ac7", "PIN is here", "Bearer abc", "https://example.org/#join=abc",
                "https://example.org/?token=text", "luma://pair?x", "Verification code 231 884"})
            check(!CopyPolicy.eligible(bad));
        check(CopyPolicy.fresh(10, 1, 100));
        check(!CopyPolicy.fresh(10, 0, 100) && !CopyPolicy.fresh(10, 10, 100));
        check(!CopyPolicy.fresh(10, 1, 9) && !CopyPolicy.fresh(10, 1, 3600011));
        check(CopyPolicy.content("content","other.app","/images/123",null,null));
        check(!CopyPolicy.content("file","other.app","/images/123",null,null));
        check(!CopyPolicy.content("content","app.luma.clips","/copy/a",null,null));
        check(!CopyPolicy.content("content","another@app.luma","/copy/a",null,null));
        check(!CopyPolicy.content("content","other.app","/images/123","token=123",null));
        check(!CopyPolicy.content("content","other.app","/../images/123",null,null));
        check(CopyPolicy.file("Art + 雨.png") && !CopyPolicy.file("secret.pem"));
    }

    private static void files() throws Exception {
        String id = ChatSession.restore(null);
        byte[] content = new byte[CloudClips.CHUNK + 2];
        new Random(321).nextBytes(content);
        String hash = java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content));
        ByteArrayOutputStream stored = new ByteArrayOutputStream(), local = new ByteArrayOutputStream();
        CloudClips files = new CloudClips(packet -> {
            if ("begin".equals(packet.get("op"))) {
                check(packet.equals(Map.of("op","begin","name","Art + 雨.png","mime","image/png","size",(long)content.length)));
                return Map.of("id", id)::get;
            }
            check(id.equals(packet.get("id")));
            int offset = (Integer)packet.get("offset");
            if ("read".equals(packet.get("op"))) {
                check(offset == local.size());
                byte[] chunk = Arrays.copyOfRange(content, offset, Math.min(offset + CloudClips.CHUNK, content.length));
                return Map.of("id", id, "offset", offset, "bytes", Base64.getUrlEncoder().withoutPadding().encodeToString(chunk))::get;
            }
            check("write".equals(packet.get("op")) && offset == stored.size());
            byte[] bytes = Base64.getUrlDecoder().decode((String)packet.get("bytes"));
            check(bytes.length == Math.min(CloudClips.CHUNK, content.length - offset));
            stored.write(bytes);
            if (stored.size() == content.length)
                return Map.of("ok", true, "offset", stored.size(), "clip.fingerprint", hash)::get;
            return Map.of("ok", true, "offset", stored.size())::get;
        });
        files.upload("Art + 雨.png","image/png", content.length, new ByteArrayInputStream(content));
        check(Arrays.equals(stored.toByteArray(), content));
        files.download(id, content.length, hash, local);
        check(Arrays.equals(local.toByteArray(), content));
        local.reset();
        reject(() -> files.download(id, content.length, "0".repeat(64), local));
        reject(() -> files.download(id, ClipTransfer.LIMIT + 1L, hash, local));
        reject(() -> files.upload("too-big", null, ClipTransfer.LIMIT + 1L, new ByteArrayInputStream(content)));
        int[] cancelled = {0};
        CloudClips faulty = new CloudClips(packet -> {
            if ("begin".equals(packet.get("op"))) return Map.of("id", id)::get;
            if ("cancel".equals(packet.get("op"))) cancelled[0]++;
            return Map.of("ok", true, "offset", 0)::get;
        });
        reject(() -> faulty.upload("bad-offset", null, content.length, new ByteArrayInputStream(content)));
        reject(() -> faulty.upload("missing-bytes", null, 9, new ByteArrayInputStream(new byte[2])));
        reject(() -> faulty.upload("extra-bytes", null, 1, new ByteArrayInputStream(new byte[2])));
        check(cancelled[0] == 3);
        TaskBox box = new TaskBox("/v1/clipboard", "a".repeat(64), "b".repeat(43), null, "");
        check(box.route("write", 760000).equals("clipFile") && box.route("read", 1024).equals("send"));
        reject(() -> box.route("read", 32769));
        reject(() -> box.route("write", 760001));
        TaskBox other = new TaskBox("/v1/sessions", "a".repeat(64), "b".repeat(43), null, "");
        reject(() -> other.route("write", 32769));
    }

    public static void main(String[] args) throws Exception {
        previews();
        clipboard();
        files();
        System.out.println("PASS  Phone preview scope, expiry and stop, copied item filters, relay chunks, cancellation and SHA-256.");
    }
}
