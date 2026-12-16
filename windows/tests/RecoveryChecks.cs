using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Luma;

static class RecoveryChecks {
    static void Check(bool valid) {
        if (!valid) throw new Exception("Windows checkpoint assertion failed.");
    }

    static async Task Declined(Func<Task> request) {
        try { await request(); throw new Exception("Accepted an unavailable checkpoint."); }
        catch (UserError) { }
    }

    sealed class Mock(Snapshot state) : HttpMessageHandler {
        readonly (Guid Chat,Guid Turn) key = state.ChatSessions!.Single().ReceiptKey();
        public Snapshot Fresh = state;
        public ChatTurn Returned = state.ChatSessions!.Single();
        public bool IncludeGoal = true, Conflict, LoseReply;
        public readonly List<JsonElement> Sent = [];
        public int Pauses, Reads;
        static HttpResponseMessage Reply(object data) => new(HttpStatusCode.OK) {Content=JsonContent.Create(data)};

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token) {
            Check(request.Headers.Authorization?.Parameter=="fixture");
            string path = request.RequestUri!.AbsolutePath;
            if (path=="/v1/state") { Reads++; return Reply(Fresh); }
            var body=await request.Content!.ReadFromJsonAsync<JsonElement>(token);
            if (path=="/v1/sessions") {
                Check(body.GetProperty("chatId").GetGuid()==key.Chat &&
                    body.GetProperty("turnId").GetGuid()==key.Turn &&
                    body.EnumerateObject().Count()==3);
                var row=JsonSerializer.SerializeToNode(Returned,JsonSerializerOptions.Web)!;
                if (body.GetProperty("op").GetString()=="pause") {
                    Pauses++;
                    if (Conflict) return new(HttpStatusCode.Conflict);
                } else {
                    Check(body.GetProperty("op").GetString()=="status");
                    if (IncludeGoal) row["agent"]!["goal"]="Private original goal";
                }
                return Reply(new {session=row,result=new {reply="Private prior answer"}});
            }
            Check(path=="/v1/ask");
            Sent.Add(body);
            if (LoseReply) throw new HttpRequestException("Synthetic disconnect");
            return Reply(new {session=Returned with { State="running",TurnId=body.GetProperty("turnId").GetGuid() }});
        }
    }

    public static async Task Run() {
        var pc = new Device("pc","Desk","windows",true,["note"],"owner","Ada",false);
        var mac = pc with {Id="mac",Name="Studio",Platform="macos"};
        var service = new AgentService(true,"Model",true,true,"fixture","opaque-version");
        var run = new AgentProgress("Earlier model",0,[],CanPause:true,Serial:4,Live:true);
        var active = new ChatTurn(Guid.NewGuid(),Guid.NewGuid(),"running","pc","Checking",DateTimeOffset.UtcNow,
            Agent:run,RequestedTarget:"mac");
        var paused = active with { State="stopped",Agent=run with { CanPause=false,Paused=true,Resume=true } };
        Snapshot state = new("pc",[pc,mac],[],false,[],true,null,new("owner","Ada","owner"),null,null,null,
            ChatSessions:[paused],Agent:service);
        Snapshot With(ChatTurn turn) => state with { ChatSessions=[turn] };
        var mock = new Mock(state);
        using var hub = new Hub(new("https://192.168.1.1",new string('a',64),"fixture","pc",ChatId:active.ChatId),mock);
        var working = With(active);
        Check(hub.CanPause(working,active) && !hub.CanContinue(working,active));
        Check(!hub.CanPause(working,active,new(active.ReceiptKey(),5,false)));
        var old=active with {Agent=run with {CanPause=false}};
        Check(!hub.CanPause(With(old),old) && hub.CanPause(With(old),old,new(old.ReceiptKey(),5,true)));
        Check(!hub.CanPause(With(old),old,new((old.ChatId,Guid.NewGuid()),5,true)));
        Check(old!=active && old.ToString()!=active.ToString());
        await Declined(()=>hub.PauseTurn(With(old),old));
        await Declined(()=>hub.PauseTurn(With(active with {TurnId=Guid.NewGuid()}),active));
        await Declined(()=>hub.PauseTurn(working with { Account=null },active));
        Check(mock.Pauses==0);
        mock.Conflict=true;
        await Declined(()=>hub.PauseTurn(working,active));
        mock.Conflict=false;
        Check((await hub.PauseTurn(working,active)).Session.Paused && mock.Pauses==2);
        Check(!hub.CanPause(state,paused) && hub.CanContinue(state,paused));
        foreach (var invalid in new[] {
            paused with {Self="wrong"},paused with {ChatId=Guid.NewGuid()},paused with {RequestedTarget="missing"},
            paused with {Agent=paused.Agent! with {Paused=false}},paused with {Agent=paused.Agent! with {Resume=false}},
            paused with {Agent=paused.Agent! with {Pending="pending"}},paused with {Agent=null}
        }) Check(!hub.CanContinue(With(invalid),invalid));
        foreach (var end in new[] {"failed","complete"}) {
            var finished=paused with {State=end,Agent=paused.Agent! with {Paused=false}};
            Check(hub.CanContinue(With(finished),finished));
        }
        mock.Returned=paused with {TurnId=Guid.NewGuid()};
        await Declined(()=>hub.ReviewContinuation(state,paused));
        mock.Returned=paused;
        foreach (var stale in new[] {
            state with {Agent=null},state with {Agent=service with {Enabled=false}},
            state with {Agent=service with {RunRevision="changed"}},state with {Agent=service with {Name="New provider"}},
            state with {Agent=service with {External=false}},state with {Account=new("owner","Ada","member")},
            state with {Devices=[pc]},state with {Devices=[pc,mac with {Online=false}]},
            state with {Devices=[pc,mac with {Name="Renamed"}]},state with {Devices=[pc,mac with {Capabilities=["timer"]}]},
            With(paused with {TurnId=Guid.NewGuid()}),With(paused with {RequestedTarget=null}),
            With(paused with {Agent=paused.Agent! with {Resume=false}})
        }) {
            mock.Fresh=stale;
            var review=await hub.ReviewContinuation(state,paused);
            await Declined(()=>hub.ContinueTurn(review,"Keep going"));
        }
        Check(mock.Sent.Count==0);
        mock.Fresh=state;
        var approved=await hub.ReviewContinuation(state,paused);
        Check(approved.Goal=="Private original goal" && approved.Route.Machine=="Studio" &&
            !approved.ToString()!.Contains("Private") && !service.ToString().Contains("opaque-version"));
        await Declined(()=>hub.ContinueTurn(approved," "));
        await Declined(()=>hub.ContinueTurn(approved,new string('a',2001)));
        const string text="A different follow-up 🎵";
        await hub.ContinueTurn(approved,text);
        await Declined(()=>hub.ContinueTurn(approved,text));
        var sent=mock.Sent.Single();
        Check(sent.GetProperty("text").GetString()==text && sent.GetProperty("agent").GetBoolean() &&
            sent.GetProperty("background").GetBoolean() && sent.GetProperty("target").GetString()=="mac" &&
            sent.GetProperty("chatId").GetGuid()==paused.ChatId && sent.GetProperty("resumeTurnId").GetGuid()==paused.TurnId &&
            sent.GetProperty("turnId").GetGuid()!=paused.TurnId && sent.GetProperty("agentRevision").GetString()==service.RunRevision &&
            sent.GetProperty("modelFirst").GetBoolean() && sent.EnumerateObject().Count()==9);
        mock.IncludeGoal=false;
        mock.Fresh=state with {Agent=service with {RunRevision=null}};
        var legacy=await hub.ReviewContinuation(mock.Fresh,paused);
        Check(legacy.Goal==null);
        mock.LoseReply=true;
        try { await hub.ContinueTurn(legacy,text); throw new Exception("Lost response expected."); }
        catch (HttpRequestException) { }
        await Declined(()=>hub.ContinueTurn(legacy,text));
        Check(mock.Sent.Count==2 && !mock.Sent.Last().TryGetProperty("agentRevision",out _));
        var moved=await hub.ReviewContinuation(mock.Fresh,paused);
        hub.NewChat();
        await Declined(()=>hub.ContinueTurn(moved,text));
        Check(mock.Sent.Count==2);
        Console.WriteLine("Windows Pause and Continue · exact owner, watch, original machine, goal review, drift, missing revision and single send passed.");
    }
}
