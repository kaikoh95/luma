using System.Net;
using System.Text;
using System.Text.Json;
using Luma;

static class CloudChecks {
    static void Verify(bool test) {
        if (!test) throw new Exception("Encrypted task fixture assertion failed.");
    }
    sealed class RelayMock : HttpMessageHandler {
        public int Requests;
        public string Mode = "normal";
        public readonly TaskCompletionSource Held = new(TaskCreationOptions.RunContinuationsAsynchronously);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token) {
            Requests++;
            Verify(request.Method == HttpMethod.Post && request.RequestUri?.OriginalString == "https://luma.kaikoh.io/api/tasks");
            Verify(request.Headers.Authorization == null && !request.Headers.Contains("Cookie")
                && request.Content?.Headers.ContentType?.MediaType=="application/json");
            var encrypted=await request.Content!.ReadAsStringAsync(token);
            Verify(!encrypted.Contains("Synthetic PC") && !encrypted.Contains("Note cr") && !encrypted.Contains("Private clipboard") &&
                !encrypted.Contains("Fixture.bin") && !encrypted.Contains(new string('T',43))
                && !encrypted.Contains(new string('C',43)));
            if (Mode=="hold") {
                Held.SetResult();
                await Task.Delay(Timeout.Infinite,token);
            }
            if (Mode=="redirect") return new HttpResponseMessage(HttpStatusCode.TemporaryRedirect);
            if (Mode=="down") throw new HttpRequestException("Synthetic outage.");
            if (Mode=="oversize") return new HttpResponseMessage(HttpStatusCode.OK) { Content=new ByteArrayContent(new byte[TaskRelay.MaxResponse+1]) };
            using var doc=JsonDocument.Parse(encrypted);
            Console.WriteLine("relay-fixture "+JsonSerializer.Serialize(new {mode=Mode,body=doc.RootElement}));
            var result=await Console.In.ReadLineAsync(token) ?? throw new Exception("Fixture closed.");
            return new HttpResponseMessage(HttpStatusCode.OK) { Content=new StringContent(result,Encoding.UTF8,"application/json") };
        }
    }

    public static async Task Run() {
        // The same synthetic HMAC vector is checked by tests/pairing-code.test.js.
        const string sample="0123-4567-89AB-CDEF-GHJK-MNPQ";
        foreach (var spelling in new[]{sample,sample.ToLowerInvariant().Replace("-", " "),sample.Replace("-", ""),
                 " 01234567\t89aB-cdef\nGHJKmnpq "}) {
            var parsed=Invite.Parse(spelling);
            Verify(parsed.Endpoint==TaskRelay.Origin &&
                parsed.Pin=="ecc7a802bfce224fa25653b29106da41e4c4664c0d9c68a33da105f4e87719e1" &&
                parsed.Code=="KB7x-aEw-PsxXsRXeOcX_ODsBS_uMfR66OT6OF1JeRI");
            Verify(!Privacy.Eligible(spelling));
        }
        Verify(!Privacy.Eligible("Invite "+sample.ToLowerInvariant()) &&
            !Privacy.Eligible("Invite abcd efgh jkmn pqrs tvwx yzab") && Privacy.Eligible("Pick up the train at 3"));
        foreach (var bad in new[]{sample+"Q",sample[..^1],sample.Replace("0","O"),sample.Replace("1","I"),
                 sample.Replace("1","L"),sample.Replace("0","U"),sample.Replace("K","K"),sample.Replace("-","/")}) {
            try { Invite.Parse(bad); throw new Exception("Invalid short code accepted."); } catch (UserError) { }
        }
        string code=new('C',43),pin=new('a',64);
        string Link(string origin)=>"luma://pair?url="+Uri.EscapeDataString(origin)+"&pin="+pin+"&code="+code;
        var text=Link(TaskRelay.Origin);
        var invite=Invite.Parse(text);
        Verify(invite.Endpoint==TaskRelay.Origin && invite.Pin==pin && invite.Code==code);
        foreach(string invalid in new[] { TaskRelay.Origin+"/",TaskRelay.Origin+":443",TaskRelay.Origin+"/../",
            TaskRelay.Origin+"?x",TaskRelay.Origin+"#test",TaskRelay.Origin+".example.org","https://other.kaikoh.io",
            TaskRelay.Origin.Replace("https://","https://user@"),TaskRelay.Origin.Replace("https:","http:"),TaskRelay.Origin.ToUpperInvariant() }
            .Select(Link).Concat(new[] { text+"a",text[..^1],text.Replace(pin,pin.ToUpperInvariant()),text+"&extra=1",
                text.Replace("pair?","pair/?"),text+"#data",text+"&code="+code })) {
            try { Invite.Parse(invalid); throw new Exception("Invalid cloud invitation accepted."); } catch (UserError) { }
        }
        var mock=new RelayMock();
        ResourceSample Capture() => mock.Mode=="missing" ? throw new IOException("Synthetic counter failure")
            : new ResourceSample(6,22);
        using var hub=new Hub(new(invite.Endpoint,invite.Pin,"","","previous-pairing"),mock,Capture);
        Verify(hub.Cloud);
        await hub.Pair(invite.Code,"Synthetic PC");
        Verify(hub.Session.AccountId=="owner");
        var state=await hub.State();
        Verify(!state.ClipSync && state.Clips.Length==0 && state.ClipCursor==null &&
            state.ClipRetentionDays==null && hub.CaptureFor(state)==null && mock.Requests==2);
        Verify(CloudPolling.Delay(state,true,0,0)==8000);
        Verify(CloudPolling.Delay(state,false,500,0)==25000);
        Verify(CloudPolling.Delay(state,true,60000,0)==25000);
        Verify(CloudPolling.Delay(state,true,0,7000)==1000);
        Verify(CloudPolling.Delay(state,true,0,23000)==250);
        // Ctrl+R reads a snapshot without sampling this PC or reporting resources.
        bool sampled=false;
        var read=new RelayMock { Mode="missing" };
        using (var manual=new Hub(hub.Session,read,()=>{ sampled=true; return Capture(); })) {
            var result=await manual.State(reportResources:false);
            Verify(result.Self==state.Self && manual.ChatId==hub.ChatId && !sampled && read.Requests==1);
        }
        mock.Mode="missing";
        Verify((await hub.State()).Self==state.Self && mock.Requests==3);
        string stored=JsonSerializer.Serialize(hub.Session);
        Verify(!stored.Contains("AutoRunAccount"));
        var legacy=JsonSerializer.Deserialize<Session>(stored.Replace("\"AccountId\":\"owner\"","\"AutoRunAccount\":\"owner\""))!;
        Verify(legacy.AccountId=="owner");
        mock.Mode="normal";
        using (var resumed = new Hub(legacy,new RelayMock(),Capture))
            Verify((await resumed.State()).Account?.Id==legacy.AccountId);
        using (var changed = new Hub(legacy with { AccountId="other" },new RelayMock(),Capture)) {
            try { await changed.State(); throw new Exception("A changed pairing was accepted."); } catch (UserError) { }
        }
        Verify((await hub.SendTurn(state,"Note crème brûlée","mac")).Reply=="Fixture response");
        var sessions=state with { ChatSessions=[],Agent=new(true,"Fixture",StartInAgent:true) };
        mock.Mode="turn";
        var started=await hub.SendTurn(sessions,"Write a fixture","mac",agent:true);
        Verify(started.Background && started.Session?.Working==true);
        var turn=started.Session!;
        Verify((await hub.CheckTurn(turn)).Session.TurnId == turn.TurnId);
        var live=await hub.WatchTurn(turn.ChatId,turn.TurnId,3,CancellationToken.None);
        Verify(!live.Ended && live.Cursor==4 && live.Session.Agent?.Serial==4 &&
            live.Events.Single().Text=="Checking the result");
        mock.Mode="hold";
        using (var cancel = new CancellationTokenSource()) {
            var held=hub.WatchTurn(turn.ChatId,turn.TurnId,4,cancel.Token);
            await mock.Held.Task.WaitAsync(TimeSpan.FromSeconds(2));
            cancel.Cancel();
            try { await held.WaitAsync(TimeSpan.FromSeconds(2)); throw new Exception("Cancelled cloud read returned."); }
            catch (OperationCanceledException) { }
        }
        mock.Mode="turn";
        var revised=await hub.SendTurn(sessions with { ChatSessions=[turn] },"Revise a fixture","mac",turn,agent:true);
        Verify(revised.Session?.TurnId!=turn.TurnId && revised.Session?.Working==true);
        mock.Mode="mismatched";
        try { await hub.CheckTurn(revised.Session!); throw new Exception("Unrelated status result accepted."); }
        catch (UserError) { }
        mock.Mode="resume";
        var checkpoint=await hub.State();
        var paused=await hub.PauseTurn(checkpoint,checkpoint.Latest(hub.ChatId)!);
        Verify(paused.Session.Paused && paused.Session.Resumable);
        var review=await hub.ReviewContinuation(await hub.State(),paused.Session);
        Verify(review.Goal=="Private fixture goal" && review.Route.Machine=="Fixture Mac");
        var next=await hub.ContinueTurn(review,"New direction only");
        Verify(next.Session?.Working==true && next.Session.TurnId!=paused.Session.TurnId);
        mock.Mode="turn";
        Verify((await hub.CheckTurn(next.Session!,true)).Session.State=="stopped");
        mock.Mode="normal";
        await hub.ReportResources(new ResourceSample(6));
        await hub.SetGrant("owner",["timer"]);
        await hub.Discard("discard");
        await hub.ScheduleCommand("pause","fixture");
        var job=new Job("6bcefe95-a1dc-4177-a7e8-89144f698314","mac",state.Self,"","note","test","","pending","",DateTimeOffset.UtcNow,null,null);
        Verify(CloudPolling.Delay(state with { Jobs=[job] },false,150000,0)==8000);
        Verify(CloudPolling.Delay(state with { Jobs=[job with { Status="done" }] },false,150000,0)==25000);
        Verify((await hub.Resolve(job,"declined")).Id==job.Id);
        int before=mock.Requests;
        foreach(var attempt in new Func<Task>[] {
            ()=>hub.Share("Private clipboard"), ()=>hub.Sync(true), ()=>hub.Remove("test"),
            ()=>hub.OlderClips(state with { ClipSync=true },"older"),
            ()=>hub.Retention(state with { ClipSync=true,ClipRetentionDays=90 },7),
            ()=>hub.Upload(new Attachment("test.bin",[1])),
            ()=>hub.Download(new Clip(job.Id,"mac","test",DateTimeOffset.UtcNow,"file","test.bin",null,1))
        }) {
            try { await attempt(); throw new Exception("Cloud clipboard route accepted."); } catch (UserError) { }
        }
        Verify(mock.Requests==before);
        mock.Mode="clips";
        var available=await hub.State();
        Verify(available.ClipSyncV1 && available.ClipSync && available.Clips.Length==0 && available.ClipCursor==null &&
            hub.CaptureFor(available) is { Text:true,Media:false });
        var history=await hub.LoadCloudClips(available,null);
        var item=history.Clips.Single();
        before=mock.Requests;
        Verify((await hub.LoadCloudClips(available,history)).Clips.Single()==item && before==mock.Requests);
        Verify((await hub.OlderClips(history,history.ClipCursor!)).Clips.Length==0);
        var file=await hub.Download(item);
        Verify(file.Length==384*1024+5 && file.All(b=>b==0x38));
        foreach (var failure in new[] { "wrong-clip","wrong-offset","short-clip","bad-digest" }) {
            mock.Mode=failure;
            try {
                await hub.Download(failure=="bad-digest" ? item with { Fingerprint=new string('0',64) } : item);
                throw new Exception("Unverified attachment accepted.");
            } catch (UserError) { }
        }
        mock.Mode="clips";
        await hub.Sync(true);
        await hub.Share("Private clipboard");
        await hub.Remove(item.Id);
        await hub.Retention(history,90);
        before=mock.Requests;
        try { await hub.Upload(new("Fixture.bin",[1])); throw new Exception("Cloud upload accepted."); }
        catch (UserError) { }
        try { hub.SetCapture(history,true,true,_=>{}); throw new Exception("Cloud auto-media enabled."); }
        catch (UserError) { }
        Verify(mock.Requests==before);
        mock.Mode="normal";
        Verify(!(await hub.State()).ClipSync);
        try { await hub.Share("Private clipboard"); throw new Exception("Attempted clipboard write after downgrade."); }
        catch (UserError) { }
        foreach(string mode in new[] {"wrong-id","tampered","reflected","malformed","conflict","redirect","oversize","down","revoked"}) {
            mock.Mode=mode;
            before=mock.Requests;
            try { await hub.State(); throw new Exception("Invalid task response accepted."); }
            catch (Revoked) when (mode=="revoked") { }
            catch (HttpRequestException) when (mode is "oversize" or "down") { }
            catch (UserError) when (mode is not ("revoked" or "oversize" or "down")) { }
            Verify(mock.Requests==before+1);
        }
        mock.Mode="normal";
        await hub.Unpair();
        Console.WriteLine("Windows task relay · strict invitation, JS AES-GCM interoperability, private metadata, response binding, limits and clipboard isolation passed.");
    }
}
