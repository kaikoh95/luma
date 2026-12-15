using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Channels;
using Luma;

static class ProgressChecks {
    static void Check(bool condition) {
        if (!condition) throw new Exception("Windows foreground progress check failed.");
    }

    sealed class Held(long after,CancellationToken token) {
        public readonly long After = after;
        public readonly CancellationToken Token = token;
        public readonly TaskCompletionSource<HttpResponseMessage> Response = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Return(ChatTurn turn,long serial,string text,bool ended=false) {
            var session = turn with { Agent=turn.Agent! with { Serial=serial },State=ended ? "complete" : "running" };
            RunEvent label = new(serial,ended ? "terminal" : "tool",text,session.State,"pc");
            Response.SetResult(Reply(new RunPacket(session,[label],serial,ended)));
        }
    }
    static HttpResponseMessage Reply(object result) => new(HttpStatusCode.OK) { Content=JsonContent.Create(result) };

    sealed class Mock(ChatTurn current) : HttpMessageHandler {
        public int Watches;
        readonly Channel<Held> reads = Channel.CreateUnbounded<Held>();
        public Task<Held> Next() => reads.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage message,CancellationToken token) {
            Check(message.Headers.Authorization?.Parameter=="fixture" && message.Method==HttpMethod.Post);
            var body = await message.Content!.ReadFromJsonAsync<JsonElement>(token);
            Check(body.GetProperty("chatId").GetGuid()==current.ChatId);
            if (message.RequestUri!.AbsolutePath=="/v1/ask") {
                Check(body.GetProperty("steer").GetBoolean() && body.GetProperty("previousTurnId").GetGuid()==current.TurnId);
                return Reply(new {session=current with { TurnId=body.GetProperty("turnId").GetGuid() }});
            }
            Check(message.RequestUri.AbsolutePath=="/v1/sessions" && body.GetProperty("turnId").GetGuid()==current.TurnId);
            if (body.GetProperty("op").GetString()=="stop") return Reply(new {session=current with { State="stopped" }});
            Check(body.GetProperty("op").GetString()=="watch" && body.EnumerateObject().Count()==4);
            var held = new Held(body.GetProperty("after").GetInt64(),token);
            Watches++;
            reads.Writer.TryWrite(held);
            // Keep the response held even on cancellation to test late packet cleanup.
            return await held.Response.Task;
        }
    }

    sealed class AskFixture : HttpMessageHandler {
        public readonly List<JsonElement> Bodies = [];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage message,CancellationToken token) {
            Check(message.RequestUri!.AbsolutePath=="/v1/ask");
            var body = await message.Content!.ReadFromJsonAsync<JsonElement>(token);
            Bodies.Add(body);
            return Reply(new {session=new {
                chatId=body.GetProperty("chatId"),turnId=body.GetProperty("turnId"),state="running",target="mac"
            }});
        }
    }

    static async Task CheckModes(Snapshot source, ChatTurn current) {
        var service = JsonSerializer.Deserialize<AgentService>("""
            {"name":"Fixture","enabled":true,"external":true,"startInAgent":true,"modelLed":true}
            """,JsonSerializerOptions.Web)!;
        var state = source with { Agent=service,ChatSessions=[],Intelligence=new("apple",null,true,true) };
        var off = state with { Agent=service with { StartInAgent=false } };
        var mode = new ComposerMode();
        var chat = current.ChatId;
        mode.Sync(state,chat,true); // Already typing when the first response arrives.
        Check(!mode.Selected);
        mode.Sync(off,Guid.NewGuid(),false);
        Check(!mode.Selected);
        mode.Sync(source with { ChatSessions=[] },Guid.NewGuid(),false); // No startInAgent field.
        Check(!mode.Selected);
        mode.Sync(state,chat,false);
        Check(mode.Selected && mode.Disclosure(state,"steered").Warning &&
            mode.Disclosure(state,"steered").Text.Contains("charges"));
        mode.Sync(off,chat,false);
        Check(mode.Selected);
        mode.Select(state,false);
        mode.Sync(state,chat,false);
        Check(!mode.Selected && !mode.Disclosure(state,"steered").Warning &&
            mode.Disclosure(state,"  aGENT: task").Text.Contains("Fixture"));
        mode.Sync(state,Guid.NewGuid(),true);
        Check(!mode.Selected);
        mode.Sync(state with { ChatSessions=[current with { Agent=null }] },chat,false);
        Check(!mode.Selected);
        mode.Sync(state,Guid.NewGuid(),false);
        mode.Sync(off with { ChatSessions=[current] },chat,false);
        Check(mode.Selected);

        var mock = new AskFixture();
        using var hub = new Hub(new("https://192.168.1.1",new string('a',64),"fixture","pc",ChatId:chat),mock);
        string full = new('a',2000);
        await hub.SendTurn(state,full,"mac",agent:mode.Selected);
        Check(mock.Bodies.Single().GetProperty("text").GetString()==full && mock.Bodies[0].GetProperty("agent").GetBoolean());
        var running = state with { ChatSessions=[current] };
        foreach (bool agent in new[] { true,false }) {
            mode.Select(running,agent);
            mode.Sync(running,chat,true);
            await hub.SendTurn(running,"Revised","mac",current,mode.Selected);
            var sent = mock.Bodies.Last();
            Check(sent.GetProperty("steer").GetBoolean() && sent.GetProperty("previousTurnId").GetGuid()==current.TurnId &&
                sent.GetProperty("text").GetString()=="Revised" && sent.TryGetProperty("agent",out var flag)==agent &&
                (!agent || flag.GetBoolean()));
        }
        const string prefix = "  Agent: one-off";
        await hub.SendTurn(state,prefix,"mac",agent:mode.Selected);
        Check(mock.Bodies.Last().GetProperty("text").GetString()==prefix && !mode.Selected);
        foreach (var unavailable in new[] { state with { Agent=null }, state with { ChatSessions=null },
            state with { Agent=service with { Enabled=false } },state with { Account=new("owner","Ada","member") },
            state with { Account=new("member","Ada","owner") } }) {
            mode.Select(state,true);
            mode.Sync(unavailable,chat,true);
            Check(mode.Selected && mode.Disclosure(unavailable,"task").Text.Contains("unavailable"));
            foreach (bool agent in new[] { true,false }) {
                try {
                    await hub.SendTurn(unavailable,agent?"Unsent":prefix,"mac",agent:agent);
                    throw new Exception("Unavailable Agent task submitted.");
                } catch (UserError) { }
            }
            mode.Sync(unavailable,chat,false);
            Check(!mode.Selected);
        }
        Check(mock.Bodies.Count==4);
        Console.WriteLine("Windows Agent modes · owner scope, defaults, drafts, steering, prefix, revocation and full-length payloads passed.");
    }

    public static async Task Run() {
        var now = DateTimeOffset.UtcNow;
        Check(LiveStep.Elapsed(null,now)=="" && LiveStep.Elapsed(now,now)=="Under 1 min" &&
            LiveStep.Elapsed(now.AddMinutes(-5),now)=="5 min" && LiveStep.Elapsed(now.AddMinutes(-62),now)=="1 hr 2 min");
        ChatTurn turn = new(Guid.NewGuid(),Guid.NewGuid(),"running","mac","Normal progress",now,
            Agent:new("Fixture",3,[new("Synthetic step","Private detail","running")],Live:true,Serial:1,StartedAt:now,StepCount:1));
        var receipt = JsonSerializer.Deserialize<AgentProgress>("""
            {"stepCount":145,"elapsedMs":3720540,"steps":[{"title":"Checked","state":"done"}]}
            """,JsonSerializerOptions.Web)!;
        Check(receipt.StepLabel()=="145 steps  ·  1 shown" && receipt.RunTime()=="1 hr 2 min");
        static AgentProgress Proof(string json) => JsonSerializer.Deserialize<AgentProgress>(
            "{\"stepCount\":1,\"checks\":"+json+"}",JsonSerializerOptions.Web)!;
        var proof = Proof("""{"verified":1,"total":3,"items":[{"title":"private"}]}""");
        Check(proof.Checks?.Label=="1 of 3 checks verified" && !proof.ToString().Contains("private"));
        Check(proof==Proof("""{"verified":1,"total":3}""") && proof!=Proof("""{"verified":2,"total":3}"""));
        Check(Proof("""{"verified":0,"total":1}""").Checks?.Label=="0 of 1 check verified");
        foreach (var bad in new[] { "null","[]","true","{}", """{"total":0,"verified":0}""",
            """{"total":2,"verified":3}""","""{"total":-1,"verified":0}""","""{"total":1,"verified":"1"}""",
            """{"total":2,"verified":0.3}""","""{"total":9007199254740992,"verified":0}""" })
            Check(Proof(bad) is { Checks:null,StepCount:1 });
        var compact = receipt with { Steps=Enumerable.Repeat(receipt.Steps!.Single(),32).ToArray() };
        Check(compact.StepLabel()=="145 steps  ·  3 shown" && compact.Recent.Count()==3);
        Check((compact with { StepCount=null }).StepLabel()=="3 recent steps");
        Check(turn.Agent!.StepLabel()=="1 step" && turn.Agent.RunTime()=="");
        var zero = receipt with { Steps=[],StepCount=0,ElapsedMs=0 };
        Check(zero.StepLabel()=="0 steps" && zero.RunTime()=="0 ms");
        Check((zero with { ElapsedMs=-1 }).RunTime()=="" && (zero with { StepCount=-1 }).StepLabel()=="");
        Check((zero with { ElapsedMs=999 }).RunTime()=="999 ms" && (zero with { ElapsedMs=61000 }).RunTime()=="1 min 1 s");
        foreach (var late in new[] { receipt with { StepCount=146 },receipt with { ElapsedMs=3720550 } })
            Check(late!=receipt && late.ToString()!=receipt.ToString());
        var complete = turn with { State="complete",Agent=compact };
        Check(complete.RefreshReceipt(complete with { Agent=receipt with { ElapsedMs=null } })?.Agent==compact);
        var handler = new Mock(turn);
        using var hub = new Hub(new("https://192.168.1.1",new string('a',64),"fixture","pc",ChatId:turn.ChatId),handler);
        Device Device(string id) => new(id,id,"windows",true,["note"],"owner","Ada",false);
        Snapshot state = new("pc",[Device("mac"),Device("pc")],[],false,[],true,null,
            new("owner","Ada","owner"),null,null,null,ChatSessions:[turn],Agent:new(true,"Fixture"));
        await CheckModes(state,turn);
        var seen = Channel.CreateUnbounded<bool>();
        Task<bool> Update() => seen.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        var stream = new RunStream(ended=>seen.Writer.TryWrite(ended));
        void Follow() => stream.Follow(hub,state,turn,true);

        foreach (var wrong in new[] {
            state with { Self="other" },state with { Account=new("member","Member","member") },
            state with { Agent=null },state with { ChatSessions=null },
            state with { ChatSessions=[turn with { State="waiting" }] },
            state with { ChatSessions=[turn with { Agent=turn.Agent! with { Live=false } }] },
            state with { ChatSessions=[turn with { TurnId=Guid.NewGuid() }] }
        }) stream.Follow(hub,wrong,turn,true);
        stream.Follow(hub,state,turn,false);
        Check(handler.Watches==0);

        Follow();
        var first = await handler.Next();
        Follow();
        Check(first.After==0 && handler.Watches==1);
        // A held watch cannot occupy the mutation path or steer by itself.
        Check((await hub.CheckTurn(turn,true)).Session.State=="stopped");
        Check((await hub.SendTurn(state,"Explicit revision","mac",turn)).Session?.TurnId!=turn.TurnId);
        first.Return(turn with { Agent=turn.Agent with { StepCount=50,CanPause=true } },2,"Calculation completed");
        Check(!await Update() && stream.Current is { Text:"Calculation completed",Target:"pc",StepCount:50 } &&
            turn.Agent.StepLabel(stream.Current.StepCount)=="50 steps  ·  1 shown");
        Check(hub.CanPause(state,turn,stream.Checkpoint));
        var delayed = await handler.Next();
        Check(delayed.After==2);
        var ahead = turn with { Agent=turn.Agent! with { Serial=4 } };
        Check(ahead!=turn && ahead.ToString()!=turn.ToString()); // Refresh captured Stop and Steer handlers.
        stream.Follow(hub,state with { ChatSessions=[ahead] },ahead,true);
        Check(stream.Current==null);
        Check(!hub.CanPause(state with { ChatSessions=[ahead] },ahead,stream.Checkpoint));
        delayed.Return(turn,3,"Old label");
        var retry = await handler.Next();
        Check(retry.After==2 && !seen.Reader.TryPeek(out _));
        retry.Response.SetResult(new(HttpStatusCode.ServiceUnavailable));
        var resumed = await handler.Next();
        Check(resumed.After==2);
        resumed.Return(turn,4,"Checking the result");
        Check(!await Update() && stream.Current is { Previous:"Calculation completed",Text:"Checking the result" });
        var terminal = await handler.Next();
        Check(terminal.After==4);
        terminal.Return(turn,5,"Agent finished",true);
        Check(await Update() && stream.Current==null);
        int before = handler.Watches;
        Follow();
        Check(handler.Watches==before);
        stream.Stop();

        // Hide, account change and explicit Stop all abort reads. Their late
        // completions cannot replace a stage or trigger receipt requests.
        foreach (var action in new Action[] {
            ()=>stream.Follow(hub,state,turn,false),
            ()=>stream.Follow(hub,state with { Self="another" },turn,true),
            stream.Stop
        }) {
            Follow();
            var held = await handler.Next();
            action();
            Check(held.Token.IsCancellationRequested);
            held.Return(turn,2,"Late result",true);
        }
        Follow();
        var denied = await handler.Next();
        denied.Response.SetResult(new(HttpStatusCode.Forbidden));
        Check(!await Update() && stream.Current==null);
        stream.Stop();

        foreach (var wrong in new[] { turn with { Self="other" },turn with { TurnId=Guid.NewGuid() },
                 turn with { ChatId=Guid.NewGuid() }, turn }) {
            var result = hub.WatchTurn(turn.ChatId,turn.TurnId,0,CancellationToken.None);
            (await handler.Next()).Return(wrong,2,wrong==turn ? "Hidden\u202e text" : "Changed session");
            try { await result; throw new Exception("Invalid event accepted."); } catch (UserError) { }
        }
        Check(!seen.Reader.TryPeek(out _) && stream.Current==null);
        Console.WriteLine("Windows live turns · foreground, cancellation, concurrent controls, replay, stale reads, final receipt and sender scope passed.");
    }
}
