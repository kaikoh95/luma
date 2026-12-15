using Luma;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

// A strict in-memory direct coordinator. Never read or write the system clipboard.
static class ClipboardChecks {
    static void Expect(bool value) {
        if (!value) throw new Exception("Clipboard preference or history check failed.");
    }
    static async Task Reject(Func<Task> operation) {
        try { await operation(); throw new Exception("Invalid clipboard operation accepted."); }
        catch (UserError) { }
    }
    sealed class Fixture : HttpMessageHandler {
        public int Days = 90, Writes;
        public bool Sync, Legacy;
        public string? Next;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token) {
            static HttpResponseMessage Reply(object value) => new(HttpStatusCode.OK) { Content=JsonContent.Create(value) };
            var account=new Account("a","Example","member");
            var path=request.RequestUri?.AbsolutePath;
            if (path=="/v1/state")
                return Reply(new { self="pc",account,devices=new[]{new { id="pc",platform="windows",accountId="a" }},
                    clipSync=Sync,clipRetentionDays=Days,clips=Array.Empty<Clip>(),clipCursor="page-2" });
            Expect(request.Method==HttpMethod.Post);
            var data=await request.Content!.ReadFromJsonAsync<JsonElement>(token);
            if (path=="/v1/pair") {
                Sync=!Legacy && data.GetProperty("clipSync").GetBoolean();
                return Reply(Legacy ? new { token="test",deviceId="pc",account } :
                    new { token="test",deviceId="pc",account,clipSync=Sync });
            }
            Expect(path=="/v1/clipboard" && request.Headers.Authorization?.Parameter=="test" &&
                data.EnumerateObject().Count()==1);
            if (data.TryGetProperty("before",out var cursor)) {
                Expect(cursor.GetString()=="page-2");
                return Reply(new ClipPage([new("item","pc","Earlier",DateTimeOffset.UtcNow)],Next));
            }
            Writes++;
            if (data.TryGetProperty("enabled",out var enabled)) Sync=enabled.GetBoolean();
            else Days=data.GetProperty("retentionDays").GetInt32();
            return Reply(new { ok=true });
        }
    }

    public static async Task Run() {
        uint sequence=0;
        Expect(!ClipHistory.Changed(ref sequence,123) && !ClipHistory.Changed(ref sequence,123));
        Expect(ClipHistory.Changed(ref sequence,124) && !ClipHistory.Changed(ref sequence,0) &&
            !ClipHistory.Changed(ref sequence,126));
        Expect(ClipHistory.Shorter(0,90) && ClipHistory.Shorter(90,30) && !ClipHistory.Shorter(7,0) &&
            !ClipHistory.Shorter(7,90) && !ClipHistory.Shorter(0,0));
        var direct=new Session("https://192.168.1.23",new string('a',64),"","");
        var fixture=new Fixture();
        using var hub=new Hub(direct,fixture);
        await hub.Pair("example","PC");
        var state=await hub.State();
        Expect(fixture.Writes==0 && state.ClipSync && hub.CaptureFor(state) is { Text:true,Media:true });
        Expect(hub.CaptureFor(state with { ClipSync=false })==null && hub.CaptureFor(state with { Self="other" })==null &&
            hub.CaptureFor(state with { Account=new("b","Other","member") })==null);
        string saved="";
        hub.SetCapture(state,false,true,s=>saved=JsonSerializer.Serialize(s));
        using var restored=new Hub(JsonSerializer.Deserialize<Session>(saved)!,new Fixture());
        using var existing=new Hub(direct with { DeviceId="pc" },new Fixture());
        Expect(restored.CaptureFor(state) is { Text:false,Media:true } && existing.CaptureFor(state)==null);
        try { hub.SetCapture(state,false,false,_=>throw new IOException()); }
        catch (UserError) { }
        Expect(hub.CaptureFor(state)==null);
        var page=await hub.OlderClips(state,state.ClipCursor!);
        Expect(page.Clips.Single().Text=="Earlier" && page.ClipCursor==null);
        fixture.Next=state.ClipCursor;
        await Reject(()=>hub.OlderClips(state,state.ClipCursor!));
        await Reject(()=>hub.OlderClips(state with { ClipSync=false },"page-2"));
        await Reject(()=>hub.Retention(state,14));
        await Reject(()=>hub.Retention(state with { ClipRetentionDays=null },7));
        fixture.Days=0;
        await Reject(()=>hub.Retention(state,30));
        Expect(fixture.Writes==0);
        foreach(var days in new[] { 7,30,90,0 }) {
            await hub.Retention(await hub.State(),days);
            Expect(fixture.Days==days);
        }
        foreach(bool enabled in new[] { false,true }) {
            var old=new Fixture { Legacy=true };
            using var legacy=new Hub(direct,old);
            await legacy.Pair("example","PC",enabled);
            Expect(old.Sync==enabled && old.Writes==1);
        }
        Console.WriteLine("Windows clipboard · pairing defaults, opt-out, prior settings, change baseline, account scope, paging and retention passed.");
    }
}
