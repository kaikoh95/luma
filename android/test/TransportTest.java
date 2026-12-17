package app.luma;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.SSLException;

/** Host-JVM checks against a real disposable Luma hub. No Android SDK or device needed. */
public final class TransportTest {
    private static void check(boolean ok) { if (!ok) throw new AssertionError(); }

    private static String field(String body, String field) {
        Matcher value = Pattern.compile("\"" + field + "\":\"([A-Za-z0-9_-]+)\"").matcher(body);
        check(value.find());
        return value.group(1);
    }

    private static void invalid(String link) {
        try { Pairing.parse(link); throw new AssertionError("Expected invalid invitation"); }
        catch (Exception expected) { }
    }

    private static String ok(PinnedHttps.Response response) {
        check(response.status == 200);
        return response.body;
    }

    private static String awaitState(PinnedHttps client, String token, String fragment) throws Exception {
        for (int i = 0; i < 35; i++) {
            String body = ok(client.request("/v1/state", null, token));
            if (body.contains(fragment)) return body;
            Thread.sleep(350);
        }
        throw new AssertionError("Goal did not reach " + fragment);
    }

    private static String goal(PinnedHttps client, String token, String id, String op) throws Exception {
        return ok(client.request("/v1/goals", "{\"op\":\"" + op + "\",\"id\":\"" + id + "\"}", token));
    }

    private static void schedule(PinnedHttps client, String token, String id, String op) throws Exception {
        ok(client.request("/v1/schedules", "{\"op\":\"" + op + "\",\"id\":\"" + id + "\"}", token));
    }

    private static String schedules(PinnedHttps client, String token) throws Exception {
        String body = ok(client.request("/v1/state", null, token));
        return body.substring(body.indexOf("\"schedules\":"));
    }

    private static void checkSchedules(PinnedHttps client, String token, String source) throws Exception {
        java.time.ZonedDateTime start = java.time.ZonedDateTime.now(java.time.ZoneId.of("Asia/Singapore"))
                .with(java.time.temporal.TemporalAdjusters.next(java.time.DayOfWeek.MONDAY))
                .withHour(8).withMinute(45).withSecond(0).withNano(0);
        String when = new java.time.format.DateTimeFormatterBuilder().appendInstant(3).toFormatter().format(start.toInstant());
        String create = "{\"op\":\"create\",\"name\":\"Test schedule\",\"goalId\":\"" + source + "\",\"firstAt\":\"" + when
                + "\",\"autoRun\":false,\"timeZone\":\"Asia/Singapore\",\"cadence\":";
        check(client.request("/v1/schedules", create + "\"interval\",\"minutes\":4}", token).status == 400);
        for (String cadence : new String[]{"once", "daily", "weekdays", "weekly", "interval"}) {
            int minutes = "interval".equals(cadence) ? 30 : 0;
            ok(client.request("/v1/schedules", create + "\"" + cadence + "\",\"minutes\":" + minutes + "}", token));
            String listing = schedules(client, token);
            String id = field(listing, "id");
            check(listing.contains("\"autoRun\":false") && listing.contains("\"cadence\":\"" + cadence + "\""));
            if (minutes > 0) {
                schedule(client, token, id, "pause");
                check(schedules(client, token).contains("\"status\":\"paused\""));
                schedule(client, token, id, "resume");
                check(schedules(client, token).contains("\"status\":\"active\""));
                schedule(client, token, id, "run");
                awaitState(client, token, "\"status\":\"pending\"");
                check(client.request("/v1/schedules", "{\"op\":\"run\",\"id\":\"" + id + "\"}", token).status == 409);
                String run = field(schedules(client, token), "lastGoalId");
                check(!source.equals(run));
                goal(client, token, run, "cancel");
                goal(client, token, run, "remove");
            }
            schedule(client, token, id, "remove");
            check(schedules(client, token).contains("\"schedules\":[]"));
        }
        System.out.println("PASS  Schedule creation, five cadences, short interval refusal, pause, resume, run with approval, delete.");
    }

    private static void goals(PinnedHttps client, String token, String id) throws Exception {
        String create = "{\"op\":\"create\",\"target\":\"" + id + "\",";
        String writing = ok(client.request("/v1/goals", create + "\"mode\":\"write\",\"brief\":\"Write a greeting\"}", token));
        check(writing.contains("\"state\":\"planned\"") && writing.contains("\"owner\":\"" + id + "\""));
        String writeId = field(writing, "id");
        goal(client, token, writeId, "start");
        String review = awaitState(client, token, "\"state\":\"review\"");
        check(review.contains("Final fixture draft") && review.contains("Final draft saved in this goal."));
        check(goal(client, token, writeId, "accept").contains("\"state\":\"complete\""));
        goal(client, token, writeId, "remove");
        // Usage retains the goal identifier, but removal must erase the draft.
        String after = ok(client.request("/v1/state", null, token));
        check(after.contains("\"goals\":[]") && !after.contains("Final fixture draft"));
        check(usageRow(after.substring(after.indexOf("\"metrics\":")), writeId).contains("\"category\":\"Goal\""));

        String routine = ok(client.request("/v1/goals", create + "\"mode\":\"routine\",\"brief\":\"Note one\\nNote two\"}", token));
        check(!routine.contains("jobId"));
        String routineId = field(routine, "id");
        checkSchedules(client, token, routineId);
        goal(client, token, routineId, "start");
        String first = field(awaitState(client, token, "\"jobId\""), "jobId");
        ok(client.request("/v1/jobs/" + first + "/resolve", "{\"status\":\"declined\"}", token));
        awaitState(client, token, "\"state\":\"blocked\"");
        goal(client, token, routineId, "retry");
        String second = field(awaitState(client, token, "\"jobId\""), "jobId");
        check(!first.equals(second));
        String path = "/v1/jobs/" + second + "/resolve";
        ok(client.request(path, "{\"status\":\"running\"}", token));
        ok(client.request(path, "{\"status\":\"done\",\"result\":\"First step completed\"}", token));
        awaitState(client, token, "\"index\":1");
        String next = awaitState(client, token, "\"status\":\"pending\"");
        check(next.substring(next.indexOf("\"jobs\":")).contains("\"text\":\"Note two\""));
        check(goal(client, token, routineId, "cancel").contains("\"state\":\"cancelled\""));
        goal(client, token, routineId, "remove");
        check(ok(client.request("/v1/state", null, token)).contains("\"goals\":[]"));
        System.out.println("PASS  AI goal preview, start, fixture draft, accept and remove. Routine approval, decline, retry, advance, stop and remove.");
    }

    private static void attachments(PinnedHttps client, String token) throws Exception {
        byte[] bytes = java.nio.file.Files.readAllBytes(java.nio.file.Path.of("res/drawable-nodpi/orb.png"));
        for (String bad : new String[]{"/tmp/file", "..", "../name", "C:\\fake", "name\n.png"}) {
            try { ClipTransfer.basename(bad); throw new AssertionError("Accepted unsafe filename"); }
            catch (IllegalArgumentException expected) { }
        }
        check(ClipTransfer.encoded("Art + 雨.png").equals("Art%20%2B%20%E9%9B%A8.png"));
        String clip = ok(client.upload(token, "Art + 雨.png", "image/png", bytes.length,
                new java.io.ByteArrayInputStream(bytes)));
        check(clip.contains("\"kind\":\"image\"") && clip.contains("\"name\":\"Art + 雨.png\""));
        String id = field(clip, "id");
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        ok(client.download(token, id, bytes.length, out));
        check(java.util.Arrays.equals(bytes, out.toByteArray()));
        ok(client.request("/v1/clipboard", "{\"enabled\":false}", token));
        check(client.download(token, id, bytes.length, out).status == 403);
        ok(client.request("/v1/clipboard", "{\"enabled\":true}", token));
        ok(client.request("/v1/clipboard", "{\"delete\":\"" + id + "\"}", token));
        check(client.download(token, id, bytes.length, out).status == 404);
        try {
            client.upload(token, "large.pdf", "application/pdf", ClipTransfer.LIMIT+1, new java.io.ByteArrayInputStream(bytes));
            throw new AssertionError("Oversized file");
        } catch (IllegalArgumentException expected) { }
        System.out.println("PASS  Pinned raw PNG round trip, UTF-8 filenames, size/path validation, disabled sync, deletion.");
    }

    // Fixture commands contain only fixed ASCII strings and booleans.
    private static String packet(java.util.Map<String,Object> values) {
        java.util.StringJoiner out = new java.util.StringJoiner(",", "{", "}");
        values.forEach((k,v) -> out.add("\"" + k + "\":" + (v instanceof Boolean ? v : "\"" + v + "\"")));
        return out.toString();
    }

    private static void chatModes() {
        String chat = ChatSession.restore(null), other = ChatSession.restore(null);
        String first = ChatSession.restore(null), next = ChatSession.restore(null);
        ChatSession.Modes modes = new ChatSession.Modes("");
        modes.open(chat, true, false, false, false); // Legacy default.
        check(!modes.agent("") && !modes.agent("Discuss Agent: options"));
        check(modes.agent(" aGENT: request") && modes.agent("\uFEFF\u00a0Agent:\nrequest"));
        check(ChatSession.emptyTask("Agent: ") && !ChatSession.emptyTask("Agent: request"));
        check(!modes.agent("request")); // Deleting a prefix recovers the selected mode.
        modes.open(other, true, true, false, true);
        check(!modes.agent("keep my draft"));
        modes.open(other, true, false, false, true);
        check(modes.agent("plain task"));
        java.util.Map<String,Object> ask = ChatSession.ask("plain task", "mac", other, first, null, modes.agent("plain task"));
        check(ask.get("text").equals("plain task") && Boolean.TRUE.equals(ask.get("agent")) && !ask.containsKey("context"));
        java.util.Map<String,Object> steer = ChatSession.ask("change it", "mac", other, next, first, modes.agent("change it"));
        check(Boolean.TRUE.equals(steer.get("agent")) && Boolean.TRUE.equals(steer.get("steer")));
        check(first.equals(steer.get("previousTurnId")) && !steer.containsKey("context"));
        modes.open(chat, false, false, false, true);
        check(!modes.agent("existing regular chat"));
        modes.open(other, false, false, true, false);
        check(modes.agent("existing Agent chat"));
        String saved = modes.choose(other, false);
        check(!ChatSession.ask("change in Chat", "mac", other, next, first, modes.agent("change in Chat")).containsKey("agent"));
        modes.choose(chat, true);
        modes.open(other, false, true, true, false);
        check(modes.agent("moving draft keeps mode"));
        modes.open(other, false, false, true, true);
        check(!modes.agent("explicit chat wins over previous Agent"));
        modes = new ChatSession.Modes(saved);
        modes.open(other, false, false, true, true);
        check(!modes.agent("restart"));
        modes.restoreDraft(true);
        modes.open(other, false, true, false, false);
        check(modes.agent("moved draft after restart"));
        modes.open(other, false, false, true, false);
        check(!modes.agent("underlying Chat choice remains"));
        String longTask = "界".repeat(1800);
        String wire = packet(ChatSession.ask(longTask, "mac", other, next, first, true));
        check(wire.contains(longTask) && wire.getBytes(java.nio.charset.StandardCharsets.UTF_8).length < 16 * 1024);
        check(!ChatSession.ask("hello", "mac", chat, null, null).containsKey("agent"));
        try { ChatSession.ask("task", "mac", chat, null, null, true); throw new AssertionError(); }
        catch (IllegalArgumentException expected) { }
        check(ChatSession.agentLabel("Claude Code", true).contains("Claude Code · External AI"));
        check(ChatSession.agentLabel("Apple Intelligence", false).contains("On coordinator"));
        check(!ChatSession.agentLabel("https://private.invalid", true).contains("private"));
        System.out.println("PASS  Chat and Agent defaults, drafts, prefix, steering, provider notices and per-chat restoration.");
    }

    private static void sessions(PinnedHttps client, String token, String target) throws Exception {
        String chat = ChatSession.restore(null), first = ChatSession.restore(null), next = ChatSession.restore(null);
        check(ChatSession.active("waiting") && ChatSession.active("queued") && ChatSession.active("running"));
        check(!ChatSession.active("stopped") && !ChatSession.active("review") && !ChatSession.active("complete"));
        check(!ChatSession.ask("Note old", target, chat, null, null).containsKey("turnId"));
        check(!ChatSession.ask("Note old", target, chat, null, null).containsKey("steer"));
        try { ChatSession.task(chat, "", true); throw new AssertionError(); }
        catch (IllegalArgumentException expected) { }
        String ask = "/v1/ask", query = "/v1/sessions";
        String prompt = packet(ChatSession.ask("Hold this thought", target, chat, first, null));
        String ack = ok(client.request(ask, prompt, token));
        check(ack.contains("\"background\":true") && first.equals(field(ack,"turnId")));
        String state = ok(client.request("/v1/state", null, token));
        check(state.contains("\"chatSessions\":[") && state.contains(first));
        String firstStatus = packet(ChatSession.task(chat, first, false));
        check(ok(client.request(query, firstStatus, token)).contains("\"state\":\"running\""));
        String wrong = packet(ChatSession.task(ChatSession.restore(null), first, true));
        check(client.request(query, wrong, token).status == 404);
        String stale = packet(ChatSession.ask("Note stale", target, chat, next, ChatSession.restore(null)));
        check(client.request(ask, stale, token).status == 409);
        String edit = packet(ChatSession.ask("Note updated instructions", target, chat, next, first));
        String sent = ok(client.request(ask, edit, token));
        check(sent.contains("\"state\":\"waiting\"") && sent.contains(next));
        check(ok(client.request(query, firstStatus, token)).contains("\"state\":\"stopped\""));
        check(first.equals(field(ok(client.request(query, packet(ChatSession.task(chat, first, true)), token)), "turnId")));
        String later = packet(ChatSession.task(chat, next, false));
        check(ok(client.request(query, later, token)).contains("\"state\":\"waiting\""));
        String stopped = ok(client.request(query, packet(ChatSession.task(chat, next, true)), token));
        check(stopped.contains("\"state\":\"stopped\"") && stopped.contains("\"status\":\"cancelled\""));
        String recover = ChatSession.restore(null);
        String slow = packet(ChatSession.ask("Recover my greeting", target, chat, recover, null));
        check(ok(client.request(ask, slow, token)).contains("\"background\":true"));
        String status = packet(ChatSession.task(chat, recover, false));
        String result = "";
        for (int i = 0; i < 40 && !result.contains("Here is your reply"); i++) {
            Thread.sleep(60);
            result = ok(client.request(query, status, token));
        }
        check(result.contains("Here is your reply") && result.contains("\"state\":\"complete\""));
        check(client.request(ask, packet(ChatSession.ask("Note late", target, chat, ChatSession.restore(null), recover)), token).status == 409);
        System.out.println("PASS  Legacy request, task summaries, exact-turn status, steering, stale rejection, stop and reply recovery.");
    }

    private static String usageRow(String usage, String id) {
        // JVM smoke runs without Android's org.json. Omit the nested model and work breakdowns
        // so assertions below inspect only the session's aggregate counters.
        usage = usage.replaceAll("\"models\":\\[[^\\]]*\\]", "\"models\":[]");
        usage = usage.replaceAll("\"work\":\\[[^\\]]*\\]", "\"work\":[]");
        Matcher row = Pattern.compile("\\{[^{}]*\"id\":\"" + id + "\"[^{}]*\\}").matcher(usage);
        check(row.find());
        return row.group();
    }

    private static void metrics(PinnedHttps client, String token, String id, String chat) throws Exception {
        check(chat.equals(ChatSession.restore(chat)));
        String next = ChatSession.restore(null);
        check(!next.equals(chat) && !ChatSession.restore("invalid").equals("invalid"));
        check(java.util.UUID.fromString(next).version() == 4);
        check("Unknown".equals(ChatSession.cost(0, 1, 1)));
        check("Est. $0.02 + unknown".equals(ChatSession.cost(0.02, 1, 2)));
        check("$0.00".equals(ChatSession.cost(0, 0, 0)));
        check(ChatSession.tokenLabel(15, 2, 1, 1, 0).equals("15 tokens · partial"));
        check(ChatSession.tokenLabel(0, 1, 0, 1, 0).equals("Tokens unavailable"));
        check(ChatSession.tokenLabel(15, 1, 0, 0, 0).startsWith("≈ "));
        check(ChatSession.providerLabel("openai", "gpt-5.2", true, false).contains("External AI · OpenAI · gpt-5.2"));
        check(!ChatSession.providerLabel("ollama-custom", "https://private.invalid", true, false).contains("private"));
        check("$0.00".equals(ChatSession.dollars(0)) && "< $0.01".equals(ChatSession.dollars(0.004)));
        check(!ChatSession.stamp("2026-12-01T12:01:55Z").isEmpty() && ChatSession.stamp("invalid").isEmpty());
        String prefix = "{\"target\":\"" + id + "\",\"chatId\":\"";
        String greeting = ok(client.request("/v1/ask", prefix + chat + "\",\"text\":\"A gentle greeting\"}", token));
        check(greeting.contains("Good morning"));
        ok(client.request("/v1/ask", prefix + next + "\",\"text\":\"What can you do?\"}", token));
        String state = ok(client.request("/v1/state", null, token));
        String usage = state.substring(state.indexOf("\"metrics\":"));
        String total = usage.substring(0, usage.indexOf("\"sessions\":"));
        String current = usageRow(usage, chat), other = usageRow(usage, next);
        check(current.contains("\"requests\":2") && current.contains("\"calls\":1") && current.contains("\"here\":true"));
        check(!current.contains("\"input\":0") && !current.contains("\"output\":0") && current.contains("\"cost\":0"));
        check(other.contains("\"requests\":1") && other.contains("\"calls\":0"));
        check(total.contains("\"requests\":3") && total.contains("\"calls\":1") && total.contains("\"cost\":0"));
        System.out.println("PASS  Stable chat UUID, new conversation, direct command, estimated local AI tokens and isolated account totals.");
    }

    private static void placements(PinnedHttps client, String token, String id) throws Exception {
        System.out.println("TEST_CHOICE_READY");
        awaitState(client, token, "\"coordinatorId\":\"mac\"");
        ok(client.request("/v1/resources", "{\"cores\":4,\"memoryTotalBytes\":1024,\"memoryAvailableBytes\":5}", token));
        String ask = "{\"text\":\"Note test placement\",\"target\":\"" + id + "\",\"advise\":true}";
        for (String target : new String[]{null, "mac", id}) {
            String waiting = ok(client.request("/v1/ask", ask, token));
            check(waiting.contains("\"job\":null"));
            String choice = field(waiting, "offerId");
            String state = ok(client.request("/v1/state", null, token));
            check(state.contains(choice) && state.contains("\"alternative\":\"mac\""));
            String destination = target == null ? "null" : "\"" + target + "\"";
            String body = "{\"id\":\"" + choice + "\",\"target\":" + destination + "}";
            String result = ok(client.request("/v1/placement", body, token));
            check(client.request("/v1/placement", body, token).status == 409);
            if (target != null) {
                check(field(result, "target").equals(target) && field(result, "status").equals("pending"));
                String path = "/v1/jobs/" + field(result, "id") + "/resolve";
                ok(client.request(path, target.equals(id) ? "{\"status\":\"declined\"}" : "{\"status\":\"cancelled\"}", token));
            } else check(result.contains("\"ok\":true") && !result.contains("\"job\""));
        }
        System.out.println("PASS  Choose original or suggested device, discard and reject reused choices.");
    }

    private static void remoteApproval(BufferedReader invites, PinnedHttps client, String token, String id) throws Exception {
        long now = 1700000000000L, expires = now + 60000;
        check(RemoteApproval.allowed(false, true, "owner", "owner", "ask_ai", "Question", expires, now));
        check(!RemoteApproval.allowed(true, false, "owner", "owner", "ask_ai", "Question", expires, now));
        check(!RemoteApproval.allowed(true, true, "a", "a", "ask_ai", "Question", expires, now));
        check(!RemoteApproval.allowed(true, true, "owner", "a", "ask_ai", "Question", expires, now));
        for (String bad : new String[]{" ", "Multiple\nlines", "x".repeat(1801), "Invalid\u2028line"})
            check(!RemoteApproval.allowed(false, true, "owner", "owner", "ask_ai", bad, expires, now));
        PhoneAI reply = new PhoneAI("a".repeat(3999) + "🌙", 10, 13);
        check(reply.measured() && reply.text.length() == 3999);
        check(!new PhoneAI("answer", -1, -1).measured());
        check(RemoteApproval.allowed(false, true, "a", "a", "timer", "60", expires, now));
        check(RemoteApproval.allowed(false, true, "a", "a", "clipboard", "Tea", expires, now));
        check(RemoteApproval.allowed(false, true, "a", "a", "open_url", "https://example.org", expires, now));
        check(!RemoteApproval.allowed(false, true, "a", "a", "open_url", "file:///tmp/foo", expires, now));
        check(!RemoteApproval.allowed(true, true, "a", "b", "note", "Tea", expires, now));
        check(!RemoteApproval.allowed(false, true, "a", "a", "note", "Tea", Long.MAX_VALUE, now));
        check(!RemoteApproval.allowed(false, true, "a", "a", "shortcut", "Tea", expires, now));
        check(RemoteApproval.allowed(true, "a", "a", "timer", "60", expires, now));
        check(RemoteApproval.allowed(true, "a", "a", "note", "Tea", expires, now));
        check(!RemoteApproval.allowed(false, "a", "a", "note", "Tea", expires, now));
        check(!RemoteApproval.allowed(true, "a", "b", "note", "Tea", expires, now));
        check(!RemoteApproval.allowed(true, "a", "", "note", "Tea", expires, now));
        check(!RemoteApproval.allowed(true, "a", "a", "note", "Tea", now, now));
        check(!RemoteApproval.allowed(true, "a", "a", "note", "Tea", null, now));
        check(!RemoteApproval.allowed(true, "a", "a", "clipboard", "Tea", expires, now));
        check(!RemoteApproval.allowed(true, "a", "a", "timer", "86401", expires, now));
        check(!RemoteApproval.allowed(true, "a", "a", "timer", "0", expires, now));

        System.out.println("TEST_REMOTE_READY");
        Pairing invite = Pairing.parse(invites.readLine());
        PinnedHttps phone = new PinnedHttps(invite.origin, invite.pin);
        String body = "{\"name\":\"Receiver\",\"platform\":\"android\",\"capabilities\":[\"note\"],\"code\":\"" + invite.code + "\"}";
        String paired = ok(phone.request("/v1/pair", body, null));
        String receiver = field(paired, "deviceId"), other = field(paired, "token");
        String state = ok(phone.request("/v1/state", null, other));
        String account = field(state.substring(state.indexOf("\"account\":")), "id");
        for (boolean optedIn : new boolean[]{false, true}) {
            String sample = "{\"memoryTotalBytes\":1024,\"memoryAvailableBytes\":900" + (optedIn ? ",\"autoRun\":true" : "") + "}";
            ok(phone.request("/v1/resources", sample, other));
            ok(client.request("/v1/resources", "{\"memoryTotalBytes\":1024,\"memoryAvailableBytes\":10}", token));
            String ask = "{\"text\":\"Note tea\",\"target\":\"" + id + "\",\"advise\":true}";
            String waiting = ok(client.request("/v1/ask", ask, token));
            String choice = field(waiting, "offerId");
            String fresh = ok(client.request("/v1/state", null, token));
            String offer = fresh.substring(fresh.indexOf(choice), fresh.indexOf('}', fresh.indexOf(choice)));
            check(field(offer, "alternative").equals(receiver) && offer.contains("\"autoRun\":" + optedIn));
            String decide = "{\"id\":\"" + choice + "\",\"target\":\"" + receiver + "\"";
            if (!optedIn) check(client.request("/v1/placement", decide + ",\"approve\":true}", token).status == 403);
            String result = ok(client.request("/v1/placement", decide + (optedIn ? ",\"approve\":true}" : "}"), token));
            check(field(result, "target").equals(receiver));
            String path = "/v1/jobs/" + field(result, "id") + "/resolve";
            if (!optedIn) {
                check(!result.contains("\"approvedUntil\""));
                ok(phone.request(path, "{\"status\":\"declined\"}", other));
            } else {
                check(field(result, "fromAccountId").equals(account));
                String claim = ok(phone.request(path, "{\"status\":\"running\"}", other));
                check(claim.contains("\"approvedUntil\"") && field(claim, "fromAccountId").equals(account));
                check(phone.request(path, "{\"status\":\"running\"}", other).status == 409);
                ok(phone.request(path, "{\"status\":\"done\",\"result\":\"Fixture receipt\"}", other));
            }
        }
        ok(phone.request("/v1/unpair", "{}", other));
        System.out.println("PASS  Two phones, local opt-in, manual fallback, same account, expiry, limits and single claim.");
    }

    private static void resources() {
        ResourceReading.Gate gate = new ResourceReading.Gate();
        check(gate.begin(0));
        check(!gate.begin(2));
        gate.finish();
        check(!gate.begin(9999));
        check(gate.begin(10000));
        check(!gate.begin(21000));
        gate.finish();
        check(gate.begin(22000));
        ResourceReading partial = new ResourceReading(6);
        partial.capacity("memory", 300, 0);
        partial.capacity("disk", 100, 200);
        check(partial.fields.get("cores") == 6 && !partial.fields.containsKey("cpuPercent"));
        check(partial.fields.get("memoryAvailableBytes") == 0);
        check(partial.fields.get("diskTotalBytes") == 100 && !partial.fields.containsKey("diskAvailableBytes"));
        ResourceReading missing = new ResourceReading(0);
        missing.capacity("memory", 0, 1);
        check(missing.fields.isEmpty());
    }

    public static void main(String[] args) throws Exception {
        chatModes();
        if (args.length == 1 && args[0].equals("--modes-only")) return;
        resources();
        BufferedReader invites = new BufferedReader(new InputStreamReader(System.in));
        String link = invites.readLine();
        Pairing invite = Pairing.parse(link);
        for (String host : new String[]{"100.64.0.0", "100.100.11.2", "100.127.255.255"}) {
            check(Pairing.isTailnet(host));
            Pairing route = Pairing.parse(link.replace("127.0.0.1", host));
            check(route.origin.startsWith("https://" + host) && route.pin.equals(invite.pin));
        }
        for (String host : new String[]{"100.63.255.255", "100.128.0.0", "100.128.1.300", "100.064.0.1", "100.64.1", "100.64.0.9.example.org"}) {
            check(!Pairing.isTailnet(host));
            invalid(link.replace("127.0.0.1", host));
        }
        for (String host : new String[]{"10.0.1.1", "172.16.0.1", "172.31.2.3", "192.168.100.1"}) {
            check(!Pairing.isTailnet(host));
            Pairing.parse(link.replace("127.0.0.1", host));
        }
        invalid(link.replace("https", "http"));
        invalid(link + "&code=extra");
        invalid(link.replace("luma://pair", "luma://elsewhere"));
        invalid(link.replace("127.0.0.1", "user%40example.org"));
        invalid(link.replace("127.0.0.1", "example.org%2Ffake"));
        invalid(link + "#fragment");
        invalid(link.replace(invite.pin, "badpin"));
        try {
            Pairing.https("https://a@b/");
            throw new AssertionError("Credentials in URL");
        } catch (IllegalArgumentException expected) { }

        String body = "{\"name\":\"Test Android\",\"platform\":\"android\",\"capabilities\":[\"note\",\"clipboard\"],\"code\":\"" + invite.code + "\"}";
        String bad = (invite.pin.startsWith("0") ? "1" : "0") + invite.pin.substring(1);
        try {
            new PinnedHttps(invite.origin, bad).request("/v1/pair", body, null);
            throw new AssertionError("Accepted bad pin");
        } catch (SSLException expected) { }
        PinnedHttps client = new PinnedHttps(invite.origin, invite.pin);
        String session = ok(client.request("/v1/pair", body, null));
        String token = field(session, "token"), id = field(session, "deviceId");
        check(client.request("/v1/pair", body, null).status == 403);
        String state = ok(client.request("/v1/state", null, token));
        check(id.equals(field(state, "self")));
        String reading = "{\"cores\":6,\"memoryTotalBytes\":6000000000,\"memoryAvailableBytes\":2500000000,"
                       + "\"diskTotalBytes\":64000000000,\"diskAvailableBytes\":51000000000}";
        ok(client.request("/v1/resources", reading, token));
        String afterReport = ok(client.request("/v1/state", null, token));
        check(afterReport.contains("\"diskAvailableBytes\":51000000000"));
        check(afterReport.contains("\"memoryTotalBytes\":6000000000"));
        System.out.println("PASS  Resource cadence, missing counters, authenticated upload and state round trip.");
        check(state.contains("\"role\":\"member\"") && state.contains("Household test"));
        check(!state.contains("\"id\":\"mac\""));
        String clipboard = "/v1/clipboard", share = "{\"text\":\"This is shared\"}";
        check(state.contains("\"clipSync\":false") && state.contains("\"clips\":[]"));
        check(client.request(clipboard, share, token).status == 403);
        ok(client.request(clipboard, "{\"enabled\":true}", token));
        ok(client.clipboard(share, token, new PinnedHttps.Cancellation()));
        attachments(client, token);
        String shared = ok(client.request("/v1/state", null, token));
        check(shared.contains("\"clipSync\":true") && shared.contains("This is shared"));
        check(!shared.contains("Owner clipboard item"));
        String grant = "{\"deviceId\":\"" + id + "\",\"accountId\":\"owner\",\"capabilities\":";
        check(client.request("/v1/shares", grant + "[\"timer\"]}", token).status == 400);
        ok(client.request("/v1/shares", grant + "[\"note\"]}", token));
        System.out.println("TEST_GRANT_READY");
        String incoming = awaitState(client, token, "\"fromAccountName\":\"Fixture owner\"");
        check(incoming.contains("\"fromDeviceName\":\"This Mac\"") && !incoming.contains("\"id\":\"mac\""));
        check(incoming.contains("\"status\":\"pending\""));
        ok(client.request("/v1/shares", grant + "[]}", token));
        String revoked = ok(client.request("/v1/state", null, token));
        check(revoked.contains("\"shares\":[]") && revoked.contains("\"status\":\"cancelled\""));
        System.out.println("PASS  Tailscale range, account invitation, isolated clipboards, one-way grant, sender attribution and revocation.");
        String clipId = field(shared.substring(shared.indexOf("\"clips\":")), "id");
        ok(client.request(clipboard, "{\"enabled\":false}", token));
        check(!ok(client.request("/v1/state", null, token)).contains("This is shared"));
        ok(client.request(clipboard, "{\"enabled\":true}", token));
        ok(client.request(clipboard, "{\"delete\":\"" + clipId + "\"}", token));
        check(ok(client.request("/v1/state", null, token)).contains("\"clips\":[]"));
        String chat = ChatSession.restore(null);
        String ask = "{\"text\":\"Note hello\",\"target\":\"" + id + "\",\"chatId\":\"" + chat + "\"}";
        String proposal = ok(client.request("/v1/ask", ask, token));
        check(field(proposal, "status").equals("pending") && proposal.contains("\"accountRun\":true"));
        String path = "/v1/jobs/" + field(proposal, "id") + "/resolve";
        String claim = "{\"status\":\"running\"}";
        check(field(ok(client.request(path, claim, token)), "status").equals("running"));
        check(client.request(path, claim, token).status == 409);
        check(field(ok(client.request(path, "{\"status\":\"done\",\"result\":\"tested\"}", token)), "status").equals("done"));
        metrics(client, token, id, chat);
        sessions(client, token, id);
        goals(client, token, id);
        placements(client, token, id);
        remoteApproval(invites, client, token, id);
        ok(client.request("/v1/unpair", "{}", token));
        System.out.println("PASS  Pairing validation, wrong-pin rejection, single-use invitation, clipboard consent/share/hide/delete, poll, ask, claim once, receipt, unpair");
    }
}
