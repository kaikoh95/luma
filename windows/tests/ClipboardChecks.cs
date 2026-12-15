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

    static void ExternalCopies() {
        // An external writer can set both options to 1 and include additional
        // cloud metadata. A zero, malformed or private marker always wins.
        Expect(ClipPrivacy.PublicFormats(["UnicodeText","CanIncludeInClipboardHistory",
            "CanUploadToCloudClipboard","CloudClipboardItemId"]) && ClipPrivacy.PublicSource("ClipboardSync"));
        Expect(ClipPrivacy.Allowed(false,1,1,true,true) && ClipPrivacy.Allowed(false,null,null,true,true));
        Expect(!ClipPrivacy.Allowed(true,1,1,true,true));
        foreach (int invalid in new[]{-1,0,2,256}) {
            Expect(!ClipPrivacy.Allowed(false,invalid,1,true,true));
            Expect(!ClipPrivacy.Allowed(false,1,invalid,true,true));
        }
        Expect(!ClipPrivacy.Allowed(false,null,null,true,false) && !ClipPrivacy.Allowed(false,1,null,true,false));
        Expect(ClipPrivacy.Allowed(false,null,1,true,false));
        foreach (var format in new[]{"ExcludeClipboardContentFromMonitorProcessing","password","Private","Transient","Concealed"})
            Expect(!ClipPrivacy.PublicFormats(["UnicodeText",format]));
        foreach (var owner in new[]{"","Bitwarden","1Password","KeePassXC","ProtonPass"})
            Expect(!ClipPrivacy.PublicSource(owner));

        var monitor=new ClipWatch();
        monitor.Reset(50);
        Expect(!monitor.Begin(50)); // No snapshot of the initial clipboard.
        Expect(monitor.Begin(51) && monitor.Locked(51) && monitor.Begin(51));
        Expect(monitor.NewText("Coffee\nmeeting",100) && !monitor.Begin(51));
        Expect(monitor.Begin(52) && !monitor.NewText("Coffee\r\nmeeting",200));
        Expect(monitor.Begin(53) && monitor.NewText("Different text",300));
        Expect(monitor.Begin(54) && monitor.NewText("Coffee\nmeeting",400));
        Expect(monitor.Begin(55) && monitor.NewText("Coffee\nmeeting",30500));
        for (int i=1;i<=4;i++) Expect(monitor.Begin(56) && monitor.Locked(56)==(i<4));
        Expect(!monitor.Begin(56));
        Expect(monitor.Begin(57) && monitor.Locked(57) && monitor.Begin(58) && !monitor.Begin(58));
        Expect(monitor.Begin(59) && monitor.Locked(59) && !monitor.Begin(0) && !monitor.Begin(59));

        // A Luma copy advances the baseline. An immediate cloud mirror must
        // also be ignored even though another process assigned a new sequence.
        monitor.Reset(60);
        monitor.NewText("Copied by Luma",40000);
        Expect(!monitor.Begin(60) && monitor.Begin(61) && !monitor.NewText("Copied by Luma",40050));
        monitor.Reset(62);
        monitor.NewMedia([1,2,3],40100);
        Expect(!monitor.Begin(62) && monitor.Begin(63) && !monitor.NewMedia([1,2,3],40200));
        Expect(monitor.Begin(64) && monitor.NewMedia([1,2,4],40300));
        Expect(monitor.Begin(65) && monitor.Locked(65));
        monitor.Reset(65); // Policy or account change clears pending reads and comparisons.
        Expect(!monitor.Begin(65) && monitor.Begin(66) && monitor.NewMedia([1,2,4],40400));
        Console.WriteLine("Windows external clipboard · OS flags, private formats, lock retry and echo suppression passed.");
    }

    public static async Task Run() {
        ExternalCopies();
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
