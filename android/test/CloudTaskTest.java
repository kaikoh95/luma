package app.luma;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Send synthetic packets through the coordinator's Node crypto helpers, over pipes only. */
public final class CloudTaskTest {
    private static void check(boolean value) { if (!value) throw new AssertionError(); }
    private static String field(String data, String key) {
        Matcher found = Pattern.compile("\"" + key + "\":\"([A-Za-z0-9_-]+)\"").matcher(data);
        check(found.find());
        return found.group(1);
    }

    // The JVM has no Android org.json. This serializer accepts only the fixed fixture values below.
    private static String fixture(Map<String, Object> fields) {
        StringBuilder json = new StringBuilder("{");
        for (String name : fields.keySet()) {
            if (json.length() > 1) json.append(',');
            json.append('"').append(name).append("\":");
            Object value = fields.get(name);
            if ("data".equals(name) || value instanceof Number || value instanceof Boolean) json.append(value);
            else json.append('"').append(value).append('"');
        }
        return json.append('}').toString();
    }

    private static void invalid(String link) {
        try { Pairing.parse(link); throw new AssertionError(); }
        catch (Exception expected) { }
    }

    public static void main(String[] args) throws Exception {
        String pin = "a".repeat(64), code = "c".repeat(43), token = "t".repeat(43);
        String origin = "https%3A%2F%2Fluma.kaikoh.io";
        String link = "luma://pair?url=" + origin + "&pin=" + pin + "&code=" + code;
        check(Pairing.parse(link).cloud());
        check(Pairing.supportedOrigin(Pairing.CLOUD));
        check(Pairing.supportedOrigin("https://127.0.0.1:9044"));
        check(!Pairing.supportedOrigin("https://retired.example"));
        check(Pairing.parse("luma://pair?code=" + code + "&pin=" + pin + "&url=" + origin).cloud());
        for (String suffix : new String[]{".example", "%2F", "%3A443", "%3Fx%3D1", "%23extra", "%2Fapi%2Ftasks"})
            invalid(link.replace(origin, origin + suffix));
        invalid(link + "&foo=1");
        invalid(link + "x");
        invalid(link.substring(0, link.length() - 1));
        invalid(link.replace(pin, pin.toUpperCase()));
        for (String path : new String[]{"clipboard/history", "clips", "assist", "accounts", "jobs/a/resolve/extra"}) {
            try { new TaskBox("/v1/" + path, pin, token, null, "{}"); throw new AssertionError(); }
            catch (IOException expected) { }
        }
        Map<String,Object> taskData = ChatSession.task(ChatSession.restore(null), ChatSession.restore(null), false);
        TaskBox session = new TaskBox("/v1/sessions", pin, token, null, taskData);
        check("sessions".equals(session.fields().get("op")) && taskData.equals(session.fields().get("data")));
        String chat = ChatSession.restore(null), turn = ChatSession.restore(null);
        TaskBox pause = new TaskBox("/v1/sessions", pin, token, null, fixture(ChatSession.pause(chat, turn)));
        TaskBox resume = new TaskBox("/v1/ask", pin, token, null, fixture(ChatSession.resume(chat, turn, "mac",
                ChatSession.restore(null), "Only the remaining work", "fixture-revision")));
        for (TaskBox item : new TaskBox[]{pause, resume}) {
            System.out.println("TEST_RECOVERY_BOX " + item.seal(fixture(item.fields())));
        }
        String job = "a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29";
        byte[] testJpeg = {(byte)255, (byte)216, (byte)255, (byte)217};
        String[][] samples = {
            {"sessions", fixture(ChatSession.phoneFrame(job, testJpeg))},
            {"sessions", fixture(ChatSession.phoneFrame(job, null))},
            {"sessions", fixture(ChatSession.phoneScreen(job, testJpeg))},
            {"sessions", fixture(ChatSession.phoneScreen(job, null))},
            {"clipboard", "{\"text\":\"Note Café\"}"},
            {"clipboard", fixture(CloudClips.write(job, 0, new byte[]{-1,1})), "write"},
            {"pair", "{\"name\":\"Fixture\",\"platform\":\"android\",\"capabilities\":[\"note\"],\"code\":\"" + code + "\"}"},
            {"state", "{}"}, {"state", "{\"report\":{\"cores\":4,\"autoRun\":true}}"}, {"ask", "{\"text\":\"Note Café\"}"},
            {"jobs/a45d09d2-a6fc-42ca-b95e-0a27c4c6ef29/resolve", "{\"status\":\"running\"}"}
        };
        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in));
        AgentProgress live = new AgentProgress(ChatSession.restore(null), ChatSession.restore(null));
        TaskBox watch = new TaskBox("/v1/sessions", pin, token, null, fixture(live.request()));
        String request = watch.seal(fixture(watch.fields()));
        System.out.println("TEST_WATCH_BOX " + request);
        String response = watch.open(reader.readLine());
        check(watch.verifiedStatus(field(response, "request"), 200) == 200);
        check(live.matches(field(response, "chatId"), field(response, "turnId")));
        check(response.contains("\"cursor\":1") && response.contains("Planning step 1"));
        for (String[] entry : samples) {
            boolean pair = "pair".equals(entry[0]);
            TaskBox task = new TaskBox("/v1/" + entry[0], pin, pair ? null : token, pair ? code : null, entry[1]);
            String box = task.seal(fixture(task.fields()));
            String route = task.route(entry.length > 2 ? entry[2] : "", box.length());
            System.out.println("TEST_CLOUD {\"op\":\"" + route + "\",\"pin\":\"" + pin + "\",\"box\":\"" + box + "\"}");
            for (int i = 0; i < 4; i++) {
                String sample = field(reader.readLine(), "box");
                try {
                    String result = task.open(sample);
                    int status = task.verifiedStatus(field(result, "request"), result.contains("\"status\":409") ? 409 : 200);
                    check(i == 3 && status == ("ask".equals(entry[0]) ? 409 : 200));
                    check(result.contains("\"ok\":true"));
                } catch (Exception bad) { check(i < 3); }
            }
        }
        System.out.println("PASS  Luma sync, strict invitation, response correlation, direction and integrity.");
    }
}
