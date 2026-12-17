package app.luma;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.util.Map;
import java.util.StringJoiner;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** A temporary loopback coordinator, a fixed language model and synthetic chat IDs. */
public final class AgentProgressTest {
    private static void check(boolean ok) { if (!ok) throw new AssertionError(); }
    private static void rejected(Runnable parse) {
        try { parse.run(); throw new AssertionError(); } catch (IllegalArgumentException expected) { }
    }
    private static void packets() {
        String chat = ChatSession.restore(null), turn = ChatSession.restore(null);
        AgentProgress run = new AgentProgress(chat, turn);
        check(run.elapsed(1000).isEmpty());
        check(AgentProgress.totalTime(null).isEmpty() && AgentProgress.totalTime(-5).isEmpty());
        check(AgentProgress.totalTime(0).equals("0 ms total"));
        check(AgentProgress.totalTime(63000L).equals("1 min 3 s total"));
        check(AgentProgress.steps(null, null, 2).isEmpty());
        check(AgentProgress.steps(null, null, 6).equals("Latest 3 available steps"));
        check(AgentProgress.steps(0, null, 0).equals("0 tool steps"));
        check(AgentProgress.steps(1, null, 1).equals("1 tool step"));
        check(AgentProgress.steps(9, null, 1).equals("Showing 1 of 9 tool steps"));
        check(AgentProgress.steps(9, null, 0).endsWith("Details unavailable"));
        check(AgentProgress.checks(1, 0).equals("0 of 1 check verified"));
        check(AgentProgress.checks(3L, 1).equals("1 of 3 checks verified"));
        check(AgentProgress.checks(2, 2).equals("2 of 2 checks verified"));
        check(AgentProgress.checks(0, 0).isEmpty() && AgentProgress.checks(2, 3).isEmpty());
        for (Object bad : new Object[]{null, -1, "1", true, 1.25, Long.MAX_VALUE})
            check(AgentProgress.checks(bad, 0).isEmpty() && AgentProgress.checks(3, bad).isEmpty());
        run.observeCount(27);
        run.observeCount(15);
        check(AgentProgress.steps(15, run, 5).equals("Showing 3 of 27 tool steps"));
        run.observe(1, "2026-01-01T00:00:00Z");
        check(run.elapsed(1767225600000L).equals("<1 min elapsed"));
        check(run.elapsed(1767225720000L).equals("2 min elapsed"));
        check(run.elapsed(1000).isEmpty());
        check(!AgentProgress.running("waiting") && AgentProgress.running("queued"));
        check(ChatSession.pausable("running", true) && ChatSession.pausable("queued", true));
        check(!ChatSession.pausable("waiting", true) && !ChatSession.pausable("complete", true));
        check(!ChatSession.pausable("running", "true") && !ChatSession.pausable("running", null));
        check(ChatSession.resumable("stopped", true, true) && !ChatSession.resumable("stopped", true, false));
        check(ChatSession.resumable("complete", true, null) && ChatSession.resumable("failed", true, null));
        check(!ChatSession.resumable("running", true, true) && !ChatSession.resumable("failed", "true", true));
        check(!ChatSession.resumable("stopped", false, true));
        String next = ChatSession.restore(null);
        rejected(() -> ChatSession.resume(chat, turn, "mac", turn, "Continue", ""));
        rejected(() -> ChatSession.resume(chat, "", "mac", next, "Continue", ""));
        for (String bad : new String[]{"", " ", "Agent: ", "luma://pair?test"})
            rejected(() -> ChatSession.resume(chat, turn, "mac", next, bad, ""));
        String longFollow = "🌱".repeat(4000);
        check(longFollow.equals(ChatSession.resume(chat, turn, "mac", next, longFollow, "").get("text")));
        Map<String,Object> follow = ChatSession.resume(chat, turn, "mac", next, "Only the summary", "");
        check(Boolean.TRUE.equals(follow.get("agent")) && Boolean.FALSE.equals(follow.get("steer")));
        check(turn.equals(follow.get("resumeTurnId")) && next.equals(follow.get("turnId")));
        check(!follow.containsKey("agentRevision") && !follow.containsKey("previousTurnId"));
        check(!follow.containsKey("context") && !follow.containsKey("goal") && !follow.containsKey("result"));
        check("Only the summary".equals(follow.get("text")) && "mac".equals(follow.get("target")));
        check(AgentProgress.sequence(null) == -1 && AgentProgress.sequence(1.5) == -1 &&
                AgentProgress.sequence("1") == -1 && AgentProgress.sequence(Long.MAX_VALUE) == -1);
        AgentProgress.Stage stage = new AgentProgress.Stage(2, "tool", "Calculation started", "running", "mac");
        AgentProgress.Stage[] batch = {stage};
        rejected(() -> run.accept(chat, chat, "running", true, 2, 2, false, null, batch));
        rejected(() -> run.accept(turn, turn, "running", true, 2, 2, false, null, batch));
        rejected(() -> run.accept(chat, turn, "running", false, 2, 2, false, null, batch));
        rejected(() -> run.accept(chat, turn, "running", true, 1, 2, false, null, batch));
        rejected(() -> run.accept(chat, turn, "running", true, 2, 2, true, null, batch));
        rejected(() -> run.accept(chat, turn, "running", true, 2, 2, false, null, new AgentProgress.Stage[]{stage,stage}));
        rejected(() -> new AgentProgress.Stage(3,"tool","unsafe\ntext","running",null));
        rejected(() -> new AgentProgress.Stage(3,"reply","model output","running",null));
        rejected(() -> new AgentProgress.Stage(3,"tool","x".repeat(221),"running",null));
        rejected(() -> new AgentProgress.Stage(3,"tool","Stage","running","not a device"));
        check(run.accept(chat, turn, "running", true, 2, 2L, false, null, batch));
        run.observePause(true);
        check(run.pausable(1, false) && !run.pausable(2, false));
        check(run.request().get("after").equals(2L) && "mac".equals(run.target()));
        check(!run.accept(chat, turn, "running", true, 2, 2, false, null, new AgentProgress.Stage[0]));
        run.observe(1, null);
        check(run.label().equals("Calculation started"));
        run.observe(5, null);
        check(!run.pausable(5, null));
        check(!run.accept(chat, turn, "running", true, 2, 2, false, null, batch) && run.label().isEmpty());
        check(run.accept(chat, turn, "complete", true, 6, 6, true, null, new AgentProgress.Stage[]{
                new AgentProgress.Stage(6,"terminal","Agent finished","complete",null)}));
        check(run.ended() && run.label().equals("Agent finished"));
        check(!run.pausable(5, true));
    }

    private static String field(String json, String key) {
        Matcher m = Pattern.compile("\"" + key + "\":\"?([a-zA-Z0-9_-]+)").matcher(json);
        check(m.find());
        return m.group(1);
    }

    // Only fixed ASCII fixture values, UUIDs, booleans and counters.
    private static String packet(Map<String,Object> data) {
        StringJoiner out = new StringJoiner(",", "{", "}");
        data.forEach((k,v) -> out.add("\"" + k + "\":" + (v instanceof String ? "\"" + v + "\"" : v)));
        return out.toString();
    }

    private static void checkpoint(PinnedHttps client, String token, String id) throws Exception {
        String chat = ChatSession.restore(null), turn = ChatSession.restore(null), next = ChatSession.restore(null);
        String goal = "Prepare a checkpoint greeting";
        String ask = packet(ChatSession.ask(goal, id, chat, turn, null, true));
        check(client.request("/v1/ask", ask, token).status == 200);
        String status = packet(ChatSession.task(chat, turn, false));
        String summary = client.request("/v1/sessions", status, token).body;
        check(summary.contains("\"canPause\":true") && summary.contains("\"state\":\"done\""));
        String pause = packet(ChatSession.pause(chat, turn));
        String stopped = client.request("/v1/sessions", pause, token).body;
        check(stopped.contains("\"state\":\"stopped\"") && stopped.contains("\"paused\":true")
                && stopped.contains("\"resume\":true") && !stopped.contains("\"canPause\":true"));
        String review = client.request("/v1/sessions", status, token).body;
        check(review.contains("\"result\":") && review.contains("\"resume\":true"));
        check(review.contains("\"turnId\":\"" + turn + "\"") && review.contains("\"target\":\"" + id + "\""));
        String state = client.request("/v1/state", null, token).body;
        check(!state.contains(goal));
        String revision = state.contains("\"runRevision\"") ? field(state, "runRevision") : "";
        if (!revision.isEmpty()) check(review.contains("\"goal\":\"" + goal + "\""));
        String edit = "Give me just the verified number";
        check(client.request("/v1/ask", packet(ChatSession.resume(chat, turn, "mac", next, edit, revision)), token).status == 409);
        check(client.request("/v1/ask", packet(ChatSession.resume(chat, turn, id, next, edit, "stale")), token).status == 409);
        String request = packet(ChatSession.resume(chat, turn, id, next, edit, revision));
        check(!request.contains(goal) && !request.contains("receipt"));
        String result = client.request("/v1/ask", request, token).body;
        if (result.contains("\"background\":true")) {
            for (int i=0; i<25 && !result.contains("Verified number"); i++) {
                Thread.sleep(50);
                result = client.request("/v1/sessions", packet(ChatSession.task(chat, next, false)), token).body;
            }
        }
        check(result.contains("Verified number") && result.contains("\"turnId\":\"" + next + "\""));
        check(client.request("/v1/sessions", pause, token).status == 409);
        String later = packet(ChatSession.resume(chat, turn, id, ChatSession.restore(null), edit, revision));
        check(client.request("/v1/ask", later, token).status == 409);
        System.out.println("PASS  Pause at verified work, explicit Agent follow-up, exact target, revision and stale checkpoint rejection.");
    }

    private static void phoneAI(PinnedHttps client, String token, String id) throws Exception {
        String capacities = "{\"cores\":4,\"capabilities\":[\"note\",\"ask_ai\"],\"mobileAI\":{\"gemini\":true}}";
        check(client.request("/v1/resources", capacities, token).status == 200);
        String state = client.request("/v1/state", null, token).body;
        check(state.contains("\"gemini\":true") && state.contains("\"ask_ai\""));
        String prompt = "Ask device AI Suggest a title then give me a summary";
        String question = "{\"target\":\"" + id + "\",\"text\":\"" + prompt + "\"}";
        String job = client.request("/v1/ask", question, token).body;
        check(job.contains("\"action\":\"ask_ai\"") && job.contains("\"accountRun\":true"));
        check(field(job, "fromAccountId").equals("owner"));
        String path = "/v1/jobs/" + field(job, "id") + "/resolve";
        String claim = "{\"status\":\"running\",\"approval\":" + field(job, "approvedUntil") + "}";
        check(client.request(path, claim, token).status == 200);
        check(client.request(path, claim, token).status == 409);
        String answer = "a".repeat(901);
        String packet = "{\"status\":\"done\",\"result\":\"" + answer + "\",\"usage\":{\"input\":13,\"output\":280}}";
        check(client.request(path, packet, token).body.contains(answer));
        check(client.request("/v1/resources", capacities.replace("true", "false"), token).status == 200);
        String changed = client.request("/v1/ask", question, token).body;
        check(changed.contains("\"failed\":true") && !changed.contains("\"action\":\"ask_ai\""));
        System.out.println("PASS  On-device model availability, bounded owner-only AI job, usage, single claim and withdrawal.");
    }

    public static void main(String[] args) throws Exception {
        packets();
        if (args.length == 1 && args[0].equals("--packets-only")) return;
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in));
        Pairing invite = Pairing.parse(input.readLine());
        PinnedHttps client = new PinnedHttps(invite.origin, invite.pin);
        String pair = client.request("/v1/pair", "{\"name\":\"Live test\",\"platform\":\"android\","
                + "\"capabilities\":[\"note\"],\"code\":\"" + invite.code + "\"}", null).body;
        String token = field(pair,"token"), id = field(pair,"deviceId");
        String chat = ChatSession.restore(null), turn = ChatSession.restore(null);
        AgentProgress progress = new AgentProgress(chat, turn);
        String ask = packet(ChatSession.ask("Agent: Compose the held greeting", id, chat, turn, null));
        String ack = client.request("/v1/ask",ask,token).body;
        check(ack.contains("\"background\":true") && ack.contains("\"live\":true"));
        String query = packet(progress.request());
        String first = client.sessions(query,token,new PinnedHttps.Cancellation()).body;
        check(first.contains("Planning step 1") && !first.contains("held greeting"));
        check(first.contains("\"startedAt\"") && first.contains("\"ended\":false"));
        check(client.sessions(query.replace(chat,ChatSession.restore(null)),token,new PinnedHttps.Cancellation()).status == 404);
        String waiting = query.replace("\"after\":0", "\"after\":" + field(first,"cursor"));
        PinnedHttps.Cancellation cancel = new PinnedHttps.Cancellation();
        CompletableFuture<Boolean> held = CompletableFuture.supplyAsync(() -> {
            try { client.sessions(waiting,token,cancel); return false; }
            catch (IOException cancelled) { return true; }
            catch (Exception unexpected) { return false; }
        });
        System.out.println("TEST_WATCH_HELD");
        check("held".equals(input.readLine()));
        cancel.cancel();
        check(held.get(4, TimeUnit.SECONDS));
        check(client.request("/v1/sessions",packet(ChatSession.task(chat,turn,false)),token).body.contains("\"state\":\"running\""));
        CompletableFuture<String> end = CompletableFuture.supplyAsync(() -> {
            try { return client.sessions(waiting,token,new PinnedHttps.Cancellation()).body; }
            catch (Exception failed) { throw new AssertionError(failed); }
        });
        System.out.println("TEST_WATCH_HELD");
        check("held".equals(input.readLine()));
        check(client.request("/v1/sessions",packet(ChatSession.pause(chat,turn)),token).status == 409);
        String stop = client.request("/v1/sessions",packet(ChatSession.task(chat,turn,true)),token).body;
        check(stop.contains("\"state\":\"stopped\"") && !stop.contains("\"resume\":true"));
        String finalEvent = end.get(4, TimeUnit.SECONDS);
        check(finalEvent.contains("Agent stopped") && finalEvent.contains("\"ended\":true"));
        String next = ChatSession.restore(null);
        client.request("/v1/ask",packet(ChatSession.ask("Compose a short greeting",id,chat,next,null,true)),token);
        Map<String,Object> request = new AgentProgress(chat,next).request();
        String packet = "";
        for (int i=0; i<10 && !packet.contains("\"ended\":true"); i++) {
            packet = client.sessions(packet(request),token,new PinnedHttps.Cancellation()).body;
            check(!packet.contains("Verified fixture answer"));
            request.put("after",Long.parseLong(field(packet,"cursor")));
        }
        check(packet.contains("Agent finished") && packet.contains("\"ended\":true"));
        PinnedHttps.Response finalReply = client.request("/v1/sessions",packet(ChatSession.task(chat,next,false)),token);
        check(finalReply.status == 200 && finalReply.body.contains("Verified fixture answer"));
        checkpoint(client, token, id);
        phoneAI(client, token, id);
        check(client.request("/v1/unpair","{}",token).status == 200);
        System.out.println("PASS  Agent stage validation, encrypted watch, pinned live reads, cancel, concurrent Stop and exact final reply.");
    }
}
