using Luma;
using System.Text.Json;

void Check(bool condition, string reason) {
    if (!condition) throw new Exception(reason);
}
ScreenChecks.Run();
var deniedAccess = new UnauthorizedAccessException("private-file-name");
foreach (string action in Hub.Capabilities) {
    string guidance = Hub.ActionFailure(action,deniedAccess);
    Check(!guidance.Contains("private-file-name") && !guidance.Contains("administrator"),"Unsafe permission recovery.");
}
Check(Hub.ActionFailure("window",deniedAccess).Contains("regular app"), "Missing window guidance.");
Check(Hub.ActionFailure("clipboard",deniedAccess).Contains("manually"), "Missing clipboard fallback.");
Check(Hub.ActionFailure("open_url",deniedAccess).Contains("browser"), "Missing browser fallback.");
Check(Hub.ActionFailure("note",new UserError("Review the request.")) == "Review the request.",
    "Expected an explicit user-facing error to survive.");
var destinations = new Dictionary<string, ScreenPage> {
    ["chats"]=ScreenPage.Chats,
    ["usage"]=ScreenPage.Usage, ["home"]=ScreenPage.Home, ["pair"]=ScreenPage.Pair, ["settings"]=ScreenPage.Settings,
    ["account"]=ScreenPage.Account, ["settings/account"]=ScreenPage.Account,
    ["settings/accounts"]=ScreenPage.Accounts, ["settings/machine-pool"]=ScreenPage.Accounts,
    ["constellation"]=ScreenPage.Accounts, ["settings/constellation"]=ScreenPage.Accounts,
    ["accounts"]=ScreenPage.Accounts, ["pool"]=ScreenPage.Accounts, ["devices"]=ScreenPage.Accounts, ["notes"]=ScreenPage.Notes,
    ["goals"]=ScreenPage.Goals, ["schedules"]=ScreenPage.Schedules, ["clipboard"]=ScreenPage.Clipboard
};
ScreenPage[] sidebar = [ScreenPage.Chats, ScreenPage.Notes, ScreenPage.Goals, ScreenPage.Schedules,
    ScreenPage.Clipboard, ScreenPage.Home, ScreenPage.Usage, ScreenPage.Accounts, ScreenPage.Settings];
ScreenPage?[] numbered = [ScreenPage.Chats, null, ScreenPage.Notes, ScreenPage.Goals, ScreenPage.Schedules,
    null, ScreenPage.Clipboard, null, ScreenPage.Accounts];
Check(ScreenLinks.Sidebar.SequenceEqual(sidebar) &&
    numbered.Select((s,i)=>ScreenLinks.Shortcut(i+1)==s).All(x=>x) &&
    ScreenLinks.Shortcut(0)==null && ScreenLinks.Shortcut(10)==null,"Unexpected sidebar shortcut mapping.");
Check(ScreenLinks.Sidebar.All(s=>ScreenLinks.Digit(s) is not {} d || ScreenLinks.Shortcut(d)==s) &&
    ScreenLinks.Digit(ScreenPage.Home)==null && ScreenLinks.Digit(ScreenPage.Usage)==null &&
    ScreenLinks.Digit(ScreenPage.Settings)==null,"Wrong page number.");
foreach (var (name, destination) in destinations) {
    string url = "luma://open/" + name;
    Check(ScreenLinks.Parse(["--open",url]) == destination, "Missing screen " + name);
    Check(ScreenLinks.Parse([url]) == null && ScreenLinks.Parse(["--open",url,"extra"]) == null,
          "Ambiguous argument list accepted.");
    foreach (string extra in new[] {"?","#","/","%00","\n","?text=send","#run","/more","\" extra", " "})
        Check(ScreenLinks.Parse(["--open",url+extra]) == null, "Accepted link suffix.");
}
foreach (string malformed in new[] {
    "luma://pair?url=test&code=private", "luma://open", "luma://open/run", "luma://open/../notes",
    "luma://open//notes", "luma://open/%6Eotes", "luma://open:999/notes", "luma://name@open/goals",
    "luma://open.example/notes", "lumaquick://timer", "https://open/goals", "LUMA://OPEN/HOME",
    "luma://open/home?approve=true", "luma://open/settings?enable=true", "luma://open/pair?code=abc"
}) Check(ScreenLinks.Parse(["--open",malformed]) == null, "Unexpected navigation from malformed link.");
Check(ScreenLinks.Parse([]) == null && ScreenLinks.Parse(["--open"]) == null, "Unexpected default route.");
const string exe = @"C:\Users\Some Name\Luma\Luma.exe";
string command = ScreenLinks.Command(exe);
Check(command == "\"" + exe + "\" --open \"%1\"", "Invalid protocol command quoting.");
bool IsOurs(string? marker, string invocation) =>
    ScreenLinks.Owns(exe,ScreenLinks.Description,"",marker,invocation);
Check(IsOurs(ScreenLinks.Marker,command) && !IsOurs("foreign",command) && !IsOurs(null,command) &&
    !IsOurs(ScreenLinks.Marker,ScreenLinks.Command(@"C:\Old\Luma.exe")) &&
    !IsOurs(ScreenLinks.Marker,command+" extra") && !ScreenLinks.Owns(exe,"foreign","",ScreenLinks.Marker,command) &&
    !ScreenLinks.Owns(exe,ScreenLinks.Description,null,ScreenLinks.Marker,command),
    "Changed registration must be treated as foreign.");
foreach (string invalidPath in new[] { "", "c:\\%1\\Luma.exe", exe+"\"suffix", exe+"\n" }) {
    try { ScreenLinks.Command(invalidPath); throw new Exception("Invalid path accepted."); }
    catch (ArgumentException) { }
}
Console.WriteLine("Navigation allowlist, malformed links, exact command quoting and registration ownership passed.");
var folder = Directory.CreateTempSubdirectory("Luma coordinator test ");
try {
    var root = Path.Combine(folder.FullName,"coordinator");
    var runtime = Path.Combine(root,"node.exe");
    Directory.CreateDirectory(Path.Combine(root,"hub"));
    File.WriteAllText(runtime,"");
    try { Coordinator.Launcher(folder.FullName); throw new Exception("Incomplete coordinator accepted."); }
    catch (UserError) { }
    File.WriteAllText(Path.Combine(root,"hub","server.js"),"");
    var launch = Coordinator.Launcher(folder.FullName);
    Check(launch.WorkingDirectory == root && launch.FileName == runtime && !launch.UseShellExecute && launch.CreateNoWindow
        && launch.ArgumentList.SequenceEqual(new[] { "--no-maglev-osr","--disable-sigusr1","hub/server.js","--open" })
        && !launch.Environment.ContainsKey("NODE_OPTIONS") && !launch.Environment.ContainsKey("NODE_PATH"),
        "Launcher must use only the bundled coordinator and fixed local arguments.");
} finally { folder.Delete(true); }
var previous = new CpuTicks(100,200,200);
Check(previous.BusySince(null) == null && previous.BusySince(previous) == null
    && new CpuTicks(99,200,200).BusySince(previous) == null
    && new CpuTicks(160,220,200).BusySince(previous) == null
    && new CpuTicks(200,300,200).BusySince(previous) == 0
    && new CpuTicks(100,280,220).BusySince(previous) == 100
    && new CpuTicks(150,280,220).BusySince(previous) == 50,
    "Invalid CPU calculation or first sample.");
var sample = new ResourceSample(8,37,16L<<30,6L<<30,512L<<30,300L<<30);
Check(JsonSerializer.Serialize(new ResourceSample(8),JsonSerializerOptions.Web) == "{\"cores\":8}",
    "Unavailable readings must be omitted.");
int reports = 0;
var reporter = new ResourceReporter(() => sample,value => {
    reports++;
    return reports == 1 ? Task.FromException(new IOException("offline")) : Task.CompletedTask;
});
await reporter.ReportIfDue(0);
await reporter.ReportIfDue(3000);
await reporter.ReportIfDue(6000);
Check(reports == 1, "Too many resource reports.");
await reporter.ReportIfDue(10000);
Check(reports == 2, "Failed report should allow subsequent samples.");
Console.WriteLine("Bundled launcher, CPU deltas, resource payload and reporting cadence passed.");
var sg = new ScheduleZone(TimeZoneInfo.FindSystemTimeZoneById("Asia/Singapore"),"Asia/Singapore");
Check(sg.FirstAt(new DateTime(2042,2,4,10,15,0)) == "2042-02-04T02:15:00.000Z", "Expected local time converted to UTC.");
var eastern = new ScheduleZone(TimeZoneInfo.FindSystemTimeZoneById("America/New_York"),"America/New_York");
foreach (var invalid in new[] { new DateTime(2040,3,11,2,30,0),new DateTime(2040,11,4,1,30,0) }) {
    try { eastern.FirstAt(invalid); throw new Exception("Accepted an ambiguous or missing time."); }
    catch (UserError) { }
}
Check(!string.IsNullOrEmpty(ScheduleZone.SystemZone().Id),"Expected an IANA time zone or UTC.");
Console.WriteLine("Schedule UTC conversion and daylight saving checks passed.");
string link = Console.ReadLine()!;
var invite = Invite.Parse(link.Replace("127.0.0.1", "192.168.9.5"));
foreach (var host in new[] { "10.2.3.4", "172.16.0.1", "192.168.1.8", "100.64.0.0", "100.110.12.9", "100.127.255.255" }) {
    var parsed = Invite.Parse(link.Replace("127.0.0.1",host));
    Check(new Uri(parsed.Endpoint).Host == host && parsed.Pin == invite.Pin, $"Pairing failed for {host}.");
}
foreach (var host in new[] { "100.63.255.255", "100.128.0.0", "198.51.100.25" }) {
    try { Invite.Parse(link.Replace("127.0.0.1",host)); throw new Exception($"Address accepted outside range {host}."); }
    catch (UserError) { }
}
Console.WriteLine("Private LAN and Tailscale IPv4 invitation boundaries passed.");
try { Invite.Parse(link); throw new Exception("Expected loopback invite rejection outside testing."); }
catch (UserError) { }
try { Invite.Parse(link.Replace("127.0.0.1","192.168.9.5") + "&code=abc"); throw new Exception("Duplicate key accepted."); }
catch (UserError) { }
Check(Privacy.Eligible("Lunch at the café") && !Privacy.Eligible("123456") && !Privacy.Eligible(link),
      "Clipboard exclusion failed.");
// The fixture substitutes a disposable loopback connection after parsing the LAN format.
var origin = invite.Endpoint.Replace("192.168.9.5", "127.0.0.1");
using var hub = new Hub(new Session(origin, invite.Pin, "", ""));
await hub.Pair(invite.Code, "Test PC");
var initial = await hub.State();
await ClipboardChecks.Run();
await ProgressChecks.Run();
await RecoveryChecks.Run();
await CloudChecks.Run();
await ConnectorChecks.Run();
Check(initial.ThisPC.Platform == "windows" && initial.ThisPC.Name == "Test PC", "Missing Windows device.");
Check(initial.Target(null)==initial.ThisPC && initial.Target("")==null &&
    initial.Target("mac") is { Platform:"windows", Label:"Windows PC" } coordinator &&
    coordinator.ToString().Contains("Coordinator  ·  Windows PC") && !initial.ThisPC.ToString().Contains("Coordinator"),
    "Keep this PC as the initial target and distinguish the advertised coordinator.");
await hub.ReportResources(sample);
Check((await hub.State()).Resources == sample, "Synthetic PC counters did not round-trip through /v1/resources.");
Console.WriteLine("Authenticated Windows resource reporting passed.");
Check(initial.ClipSync && hub.CaptureFor(initial) is { Text:true, Media:true }, "Missing direct clipboard defaults.");
await hub.Share("Lunch at the café");
var clips = (await hub.State()).Clips;
Check(clips.Single().Text == "Lunch at the café", "Unicode shared text mismatch.");
await hub.Remove(clips.Single().Id);
await hub.Sync(false);
Check(!(await hub.State()).ClipSync, "Clipboard disabled.");
Console.WriteLine("issue-member-invite");
string secondLink = Console.ReadLine()!;
var memberInvite = Invite.Parse(secondLink.Replace("127.0.0.1","100.64.1.2"));
using var member = new Hub(new Session(memberInvite.Endpoint.Replace("100.64.1.2","127.0.0.1"),memberInvite.Pin,"",""));
await member.Pair(memberInvite.Code,"Travel laptop",clipSync:false);
var own = await hub.State();
var other = await member.State();
Check(!other.ClipSync && member.CaptureFor(other)==null, "Direct clipboard opt-out ignored.");
Check(own.Account?.Role == "owner" && other.Account?.Name == "Robin" && other.Account.Role == "member", "Wrong account identity.");
Check(other.Devices.Length == 1 && other.Target("mac")==null && other.Target(null)==other.ThisPC,
    "The member should see only their own PC and never silently replace another choice.");
Check(own.Accounts!.Single(a => a.Id == other.Account!.Id).Name == "Robin", "Directory is incomplete.");
await hub.Sync(true);
await member.Sync(true);
await hub.Share("A note for the owner");
await member.Share("A note for Robin");
var robinHistory=await member.State();
var ownerHistory=await hub.State();
Check(robinHistory.Clips.Single().Text == "A note for Robin", "Unexpected member clipboard history.");
Check(ownerHistory.Clips.Single().Text == "A note for the owner", "Unexpected owner clipboard history.");
Check(initial.ClipRetentionDays==90 && initial.ClipRevision!=null,"Missing clipboard history default.");
await hub.Retention(ownerHistory,30);
Console.WriteLine("seed-older-page");
Check(Console.ReadLine()=="ready","Failed to seed clipboard page.");
var recent=await hub.State();
Check(recent.Clips.Length==50 && recent.ClipCursor!=null && recent.ClipRetentionDays==30 &&
    recent.ClipRevision>initial.ClipRevision, "Expected an updated recent page on a direct connection.");
var earlier=await hub.OlderClips(recent,recent.ClipCursor!);
Check(earlier.Clips.Single().Text=="A note for the owner" && earlier.ClipCursor==null, "Older page mismatch.");
try { await member.OlderClips(robinHistory,recent.ClipCursor!); throw new Exception("Cross-account cursor accepted."); }
catch (UserError e) { Check(e.Status==409,"Expected stale cursor error."); }
Console.WriteLine("Direct clipboard paging, account-scoped retention and cursor isolation passed.");
foreach (var unsafeName in new[] {"../file", "C:/notes", @"..\app", "CON", "NUL.txt", "item.js:extra", "   ", "x."}) {
    try { Media.SafeName(unsafeName); throw new Exception("Unsafe basename accepted."); }
    catch (UserError) { }
}
foreach (long size in new long[] {0,Media.MaxBytes+1}) {
    try { Media.Size(size); throw new Exception("Invalid file length accepted."); }
    catch (UserError) { }
}
var png = await File.ReadAllBytesAsync("../web/orb.png");
Check(Media.RasterSize(png)==(600,600),"Expected 600 × 600 orb.");
var wide=(byte[])png.Clone();
wide[16]=0x7f;
Check(Media.RasterSize(wide)==null,"Oversized raster accepted.");
var image = await hub.Upload(new Attachment("Luma café + orb.png",png));
Check(image is { Kind:"image", Mime:"image/png", Name:"Luma café + orb.png" }, "Image response mismatch.");
var currentImage = (await hub.State()).Clips.First();
Check(currentImage.Id==image.Id && currentImage.Size==png.Length && currentImage.BaseName==image.Name,"Wrong attachment metadata.");
Check((await hub.Download(currentImage)).SequenceEqual(png),"Binary image did not round-trip.");
var separate=await member.State();
Check(separate.ClipRetentionDays==90 && separate.ClipCursor==null,"Retention crossed account boundaries.");
Check(separate.Clips.All(c => c.Id != image.Id), "Cross-account clip visible.");
try { await member.Download(image); throw new Exception("Cross-account attachment access."); } catch (UserError) { }
var otherBytes=System.Text.Encoding.UTF8.GetBytes("Luma attachment fixture");
var document = await hub.Upload(new Attachment("Résumé.bin",otherBytes));
Check(document is { Kind:"file", Mime:"application/octet-stream" } &&
    (await hub.Download(document)).SequenceEqual(otherBytes),"Wrong file transfer.");
await hub.Remove(document.Id);
await hub.Remove(image.Id);
try { await hub.Download(image); throw new Exception("Deleted image still available."); } catch (UserError) { }
Console.WriteLine("Attachment filename, size, PNG dimensions, Unicode transport, account isolation and deletion passed.");
await hub.SetGrant(other.Account!.Id,["timer"]);
var visible = await member.State();
var pc = visible.Devices.Single(d => d.Shared);
Check(pc.Id == own.Self && pc.AccountName == own.Account!.Name && pc.Label.Contains(own.Account.Name)
    && pc.Capabilities.SequenceEqual(["timer"]), "Shared device owner or scope is wrong.");
Check((await member.Ask("Open Notepad",pc.Id)).Job == null, "Unshared action offered.");
var timer = (await member.Ask("Set a 10 minute timer",pc.Id)).Job!;
var received = await hub.State();
var incoming = received.Jobs.Single(j => j.Id == timer.Id);
Check(!received.Devices.Any(d => d.Id == other.Self) && received.Sender(incoming).Contains("Robin")
    && received.Sender(incoming).Contains("Travel laptop"), "Missing account attribution for one-way request.");
await hub.SetGrant(other.Account.Id,["note"]);
Check((await hub.State()).Jobs.Single(j => j.Id == timer.Id).Status == "cancelled", "Superseded grant retained its pending action.");
Check((await hub.State()).GrantedTo(other.Account.Id).SequenceEqual(["note"]), "Grant update failed.");
var sharedRequest = await member.SendTurn(await member.State(),"Note a shared idea",pc.Id);
var sharingNote = sharedRequest.Job!;
Check(other.ChatReceipt(sharedRequest.Session,sharingNote)==null,"Pending request was shown as a receipt.");
string multiline = "Synthetic note saved.\n" + new string('x',480) + "\nLast line ✓";
Check((await hub.Approve(sharingNote,_=>multiline)).Status == "done", "Shared approval failure.");
var finishedRequest = await member.CheckTurn(sharedRequest.Session!);
var exact = finishedRequest.Session;
var resultJob = finishedRequest.Result!.Job!;
var updatedState = await member.State();
Check(other.ChatReceipt(exact,resultJob)?.Result==multiline &&
    updatedState.ChatReceipt(exact,null)?.Result==multiline &&
    (updatedState with { ChatSessions=null }).ChatReceipt(null,sharingNote)?.Result==multiline,
    "Exact status, current snapshot and older coordinator must preserve the full sender receipt.");
Check(other.ChatReceipt(exact,resultJob with { Status="failed",Result="Synthetic failure" })?.Result=="Synthetic failure" &&
    other.ChatReceipt(exact,resultJob with { From="other" })==null &&
    other.ChatReceipt(exact,resultJob with { Target="other" })==null &&
    updatedState.ChatReceipt(exact with { JobId="another" },resultJob)==null &&
    updatedState.ChatReceipt(exact with { Self="other" },resultJob)==null &&
    updatedState.ChatReceipt(null,resultJob)==null,
    "Receipts must stay with the exact sender, target and action.");
await member.ReportResources(sample with { CpuPercent=97 });
await hub.ReportResources(sample);
async Task<PlacementOffer> RequestChoice() {
    var before = (await member.State()).Jobs.Length;
    var reply = await member.Ask("Note machine placement check",other.Self);
    var latest = await member.State();
    Check(reply is { Job:null, OfferId:not null } && latest.Jobs.Length == before, "Advice must not dispatch.");
    var offer = latest.Offers.Single(o => o.Id == reply.OfferId);
    Check(offer.Original == other.Self && offer.Alternative == pc.Id && offer.Summary.Length > 0 &&
        latest.Candidate(offer,pc.Id)?.Shared == true && latest.Candidate(offer,"mac") == null,
        "Machine choice should show only current, permitted alternatives.");
    return offer;
}
var choice = await RequestChoice();
Check((await hub.State()).Offers.Length == 0, "Other account can see a private choice.");
await hub.ReportResources(sample with { CpuPercent=99 });
var changed = (await member.State()).Offers.Single();
Check(changed.Alternative == null, "Stale alternative unexpectedly still available.");
try { await member.Place(choice,pc); throw new Exception("Stale choice accepted."); }
catch (UserError) { }
await member.Discard(choice.Id);
Check((await member.State()).Offers.Length == 0, "Discard failed.");
await hub.ReportResources(sample);
var original = await RequestChoice();
var kept = (await member.Place(original,other.ThisPC)).Job!;
Check(kept.Target == other.Self && kept.Status == "pending", "Original target must still await review.");
await member.Resolve(kept,"declined");
var switched = await RequestChoice();
var placementTarget = (await member.State()).Candidate(switched,pc.Id)!;
var moved = (await member.Place(switched,placementTarget)).Job!;
Check(moved.Target == own.Self && moved.Status == "pending" && (await member.State()).Offers.Length == 0,
    "Alternative selection failed or skipped review.");
await hub.Resolve(moved,"declined");
try { await member.Place(switched,placementTarget); throw new Exception("Repeated placement accepted."); }
catch (UserError) { }
Console.WriteLine("Machine choices, changing capacity, shared targets, original, discard and duplicate handling passed.");
await hub.SetGrant(other.Account.Id,[]);
var afterRevoke = await member.State();
Check(afterRevoke.Target(pc.Id)==null, "Revocation must require a new selection.");
try { await member.SendTurn(afterRevoke,"Note blocked draft",pc.Id); throw new Exception("Removed target accepted."); }
catch (UserError error) { Check(error.Message.Contains("Choose a device"),"Missing target was not stopped locally."); }
await member.Unpair();
await hub.Sync(false);
Console.WriteLine("Account-specific pairing, clipboard isolation, one-way attribution, grant update, approval and revoke passed.");
var chat = hub.ChatId;
Check(chat != member.ChatId, "Separate clients shared a chat ID.");
var proposal = await hub.Ask("open Notepad", initial.Self);
Check(proposal.Job is { Action: "launch", Value: "Notepad", Status: "pending", AccountRun:true }, "Expected an authorized Windows launch.");
var approvedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
Check(hub.EligibleApproval(initial,proposal.Job!,approvedAt),"First-party launch should be eligible without placement opt-in.");
foreach (var invalid in new[] {
    proposal.Job! with { Value="Unknown app" }, proposal.Job! with { AccountRun=false },
    proposal.Job! with { Action="open_url", Value="https://name@example.org/" },
    proposal.Job! with { Action="window", Value="Unknown" },
    proposal.Job! with { FromAccountId="another" }, proposal.Job! with { ApprovedUntil=long.MaxValue }
}) Check(!hub.EligibleApproval(initial,invalid,approvedAt),"Ineligible account job accepted.");
int actions = 0;
string DryRun(Job job) { actions++; return "Dry run. No action taken."; }
var receipt = await hub.Approve(proposal.Job!, DryRun);
Check(receipt.Status == "done" && actions == 1, "Exactly one callback expected.");
try { await hub.Approve(proposal.Job!, DryRun); throw new Exception("Unexpected second approval."); }
catch (UserError) { }
Check(actions == 1,"Already claimed actions must not execute again.");
var window = await hub.Ask("Tile window left", initial.Self);
Check(window.Job is { Action: "window", Value: "left" }, "Missing window proposal.");
Check((await hub.Resolve(window.Job!, "declined")).Status == "declined", "Windows decline failed.");
var note = await hub.Ask("note buy tea", "mac");
Check(note.OfferId == null && note.Job is { Target:"mac", Status:"done" }, "Available coordinator should take the request directly.");
var firstUsage = (await hub.State()).Metrics!;
Check(firstUsage.Current(chat)?.Requests == 3 && firstUsage.Current(member.ChatId) == null,
    "Target changes must preserve the chat ID without exposing member usage.");
hub.NewChat();
Check(chat != hub.ChatId, "New chat reused the old ID.");
await hub.Ask("What can you do?", initial.Self);
var usage = (await hub.State()).Metrics!;
Check(usage.Total.Requests == 4 && usage.Total.Cost == 0 && usage.Current(hub.ChatId)?.Requests == 1 &&
    usage.Current(chat)?.Requests == 3, "New chat did not preserve account totals.");
var legacy = System.Text.Json.JsonSerializer.Deserialize<Snapshot>("""{"Self":"pc","Devices":[],"Jobs":[],"Clips":[]}""");
Check(legacy != null && legacy.Metrics == null && legacy.Intelligence == null && legacy.ChatSessions == null && legacy.Agent == null, "Legacy hub metrics should remain optional.");
var agentJson = """
    {"self":"pc","devices":[],"jobs":[],"clips":[],"agent":{"enabled":true,"external":true,"name":"Claude Code"},
    "chatSessions":[{"chatId":"c9c4ea73-54d2-498f-ab78-29bb4cd370eb","turnId":"25e1caf9-852b-4687-90bd-e9b9cb3aeada",
    "state":"running","target":"mac","detail":"Checking the result","updatedAt":"2026-12-13T12:13:14Z",
    "agent":{"provider":"Claude Code","maxSteps":8,"steps":[{"title":"Calculate","detail":"42","state":"done"}]}}]}
    """;
Snapshot AgentSnapshot() => JsonSerializer.Deserialize<Snapshot>(agentJson,JsonSerializerOptions.Web)!;
var agentState = AgentSnapshot();
Check(agentState.Agent is { Enabled:true,External:true,StartInAgent:false } && agentState.Agent.Label.Contains("Claude Code") &&
    agentState.Agent.Label.Contains("External AI"),"Missing Agent provider or unexpected legacy default.");
Check(!AgentService.DisplayName("https://private.invalid").Contains("private"),"Agent name echoed an endpoint.");
Check(!AgentService.Requested("DRAFT") && AgentService.Requested(" aGent: test"),"Agent prefix detection failed.");
Check(agentState.ChatSessions![0].Agent!.Recent.Single().Line.Contains("42"),"Missing Agent progress.");
Check(agentState.ChatSessions[0]==AgentSnapshot().ChatSessions![0],"Unchanged progress should not trigger a second status request.");
Check(agentState.ChatSessions[0].Agent!.Usage == null,"Legacy run invented usage.");
ChatTurn WithUsage(string json) => JsonSerializer.Deserialize<Snapshot>(
    agentJson.Replace("\"maxSteps\":8","\"maxSteps\":8,\"rounds\":3,\"autoSteps\":true,\"usage\":"+json),
    JsonSerializerOptions.Web)!.ChatSessions!.Single();
const string counted = """
    {"calls":2,"measured":1,"external":2,"cost":0.000003,"input":14,"output":6,"cached":5,"cacheWrite":3,"ms":221}
    """;
var metered = WithUsage(counted);
var counters = metered.Agent!.Usage!;
Check(metered.Agent is { AutoSteps:true, Rounds:3 } && metered == WithUsage(counted) &&
    metered.ToString() == WithUsage(counted).ToString(),"Equivalent counters changed the live receipt.");
var tick = WithUsage(counted.Replace("221","222"));
Check(metered != tick && metered.ToString() != tick.ToString(),"Usage-only change failed to invalidate the turn and redraw key.");
Check(counters.Summary(true).StartsWith("≈ 20 tokens") && counters.Summary(true).Contains("221 ms") &&
    counters.Details().Contains("Cached tokens  5") && counters.Details().Contains("Cache-write tokens  3") &&
    counters.Details().Contains("1 estimated"),"Input caching, estimates or elapsed time was miscounted.");
var idleUsage = WithUsage("""{"calls":0}""").Agent!.Usage!;
Check(idleUsage.Summary(true) == "No completed calls yet" && idleUsage.Summary(false) == "No model calls",
    "A model-free run was assigned a price.");
var interrupted = metered with { State="stopped", Agent=metered.Agent with { Usage=idleUsage } };
Check(interrupted.Interrupted && (interrupted with { State="failed" }).Interrupted && !metered.Interrupted &&
    idleUsage.Summary(false,interrupted.Interrupted) == "No completed calls recorded",
    "Stop treated an incomplete provider report as a final count.");
var settled = tick with { State="stopped", Agent=tick.Agent! with { Steps=[] } };
var late = interrupted.RefreshReceipt(settled);
Check(late?.Agent?.Usage?.Ms == 222 && late.Agent.Recent.Single().Line.Contains("42") &&
    late.ReceiptKey() == interrupted.ReceiptKey() && late != interrupted,
    "Late counters after Stop lost the receipt or keyboard focus identity.");
foreach (var different in new[] { settled with { TurnId=Guid.NewGuid() }, settled with { ChatId=Guid.NewGuid() } })
    Check(interrupted.ReceiptKey()!=different.ReceiptKey() && interrupted.RefreshReceipt(different)==null,
        "Other turns must not inherit the focused disclosure or counters.");
Check(interrupted.RefreshReceipt(tick)==null,"A running turn replaced a stopped receipt.");
var unknownUsage = WithUsage("""{"calls":0,"external":1,"unpriced":1,"cost":0,"failed":1,"unavailable":1,"missingUsage":1}""").Agent!.Usage!;
Check(unknownUsage.Summary(false).Contains("Tokens unavailable") && unknownUsage.Summary(false).Contains("Cost unknown")
    && !unknownUsage.Details().Contains("USD"),"Missing provider usage was displayed as free.");
Check(unknownUsage.Details().Contains("Model calls  0") && unknownUsage.Details().Contains("External attempts  1") &&
    unknownUsage.Details().Contains("Failed attempts  1") && unknownUsage.Details().Contains("Unavailable attempts  1") &&
    unknownUsage.Details().Contains("0 estimated"),"Unavailable attempts were counted as model calls.");
var partialUsage = WithUsage("""{"calls":2,"external":2,"unpriced":1,"cost":0.001,"input":9,"output":6,"measured":1,"missingUsage":1}""").Agent!.Usage!;
Check(partialUsage.Summary(false).StartsWith("15 tokens · partial  ·  Est. ") &&
    partialUsage.Summary(false).Contains("USD + unknown") && partialUsage.Details().Contains("Subtotal"),
    "Partial turn totals hid an unpriced call.");
Check(WithUsage("""{"calls":1,"measured":1,"input":5}""").Agent!.Usage!.Summary(false).Contains("Cost unknown"),
    "Absent price was shown as zero.");
Check(WithUsage("""{"calls":1,"measured":1,"input":5,"cost":0}""").Agent!.Usage!.Summary(false).Contains("USD"),
    "A measured local run lost its zero cost.");
var tinyCharge = WithUsage("""{"calls":1,"external":1,"input":5,"cost":0.000000005}""").Agent!.Usage!;
Check(tinyCharge.Summary(false).Contains("< 0.000001 USD") &&
    tinyCharge.Details().Contains($"{0.000000005m:0.00##########} USD"),
    "A tiny charge was rounded down to zero.");
var priced = System.Text.Json.JsonSerializer.Deserialize<Snapshot>("""
    {"Self":"pc","Devices":[],"Jobs":[],"Clips":[],"Intelligence":{"Provider":"openai","Model":"gpt-5.2","Enabled":true,"Local":false,"Name":"private"},
    "Metrics":{"Total":{"Calls":2,"External":2,"Unpriced":1,"Cost":0.002,"Input":9,"Output":6,"MissingUsage":1,"Measured":1},
    "Sessions":[{"Id":"a","Calls":1,"Input":0,"Output":0,"External":1,"Cost":0,"Unpriced":1,"MissingUsage":1}]}}
    """)!;
Check(priced.Intelligence!.Label.Contains("External AI · OpenAI · gpt-5.2") &&
    !new AIService("ollama-custom","https://private.invalid",true,false).Label.Contains("private"),"Provider display must omit custom addresses.");
Check(priced.Metrics!.Total.Amount.StartsWith("Est. ") && priced.Metrics.Total.Amount.EndsWith(" + unknown") &&
    priced.Metrics.Total.TokenLabel == "15 tokens · partial","Partial counts or estimated cost did not display correctly.");
Check(priced.Metrics.Sessions[0] is { Amount:"Unknown", TokenLabel:"Tokens unavailable" },
    "Session with unreported usage should carry an explicit warning.");
var byModel = JsonSerializer.Deserialize<UsageReport>("""
    {"total":{"calls":2,"cost":0.015,"external":2,"reportedCosts":1,"reportedUSD":0.01},"sessions":[
      {"id":"c9c4ea73-54d2-498f-ab78-29bb4cd370eb","here":false,"category":"Chat","requests":99},
      {"id":"c9c4ea73-54d2-498f-ab78-29bb4cd370eb","here":true,"category":"Chat","requests":2,
       "calls":2,"input":70,"output":10,"cached":15,"cacheWrite":3,"external":2,"measured":2,
       "reportedCosts":1,"reportedUSD":0.01,"cost":0.015,"model":"Claude Code",
       "models":[{"model":"Claude Code","input":35,"output":5,"cached":10,"cacheWrite":3,"calls":1,
          "external":1,"reportedCosts":1,"reportedUSD":0.01,"cost":0.01,"measured":1},
         {"model":"OpenAI · demo","input":35,"output":5,"calls":1,"cached":5,"measured":1,
          "external":1,"cost":0.005}]}]}
    """,JsonSerializerOptions.Web)!;
var breakdown=byModel.Current(metered.ChatId)!;
Check(breakdown.Requests==2 && breakdown.TokenLabel=="80 tokens" && breakdown.Cache.Contains("Cached tokens  15") &&
    breakdown.Cache.Contains("Cache-write tokens  3") && breakdown.Amount.StartsWith("Est. ") &&
    breakdown.Cost==0.015m && breakdown.Reported.Contains(UsageTotals.Dollars(0.01m)) &&
    byModel.Total.Reported==breakdown.Reported,"Provider amounts or cache subsets were double counted.");
Check(breakdown.ModelDetails().Contains("Claude Code  ·  40 tokens  ·  Reported ") &&
    breakdown.ModelDetails().Contains("Cache-write tokens  3") &&
    breakdown.ModelDetails().Contains("OpenAI · demo  ·  40 tokens  ·  Est. "),
    "The conversation did not distinguish actual models and price sources.");
Check((breakdown with { Models=null }).ModelDetails()=="Model  ·  Claude Code" &&
    !ModelUsage.Label("https://private.invalid").Contains("private") &&
    ModelUsage.Label("Ollama · team/demo:1")=="Ollama · team/demo:1","Invalid or missing model fallback.");
Check(byModel.Current(Guid.NewGuid())==null && (byModel with { Sessions=[byModel.Sessions[0]] }).Current(metered.ChatId)==null,
    "A new, evicted or other-device chat invented totals.");
var byRole=JsonSerializer.Deserialize<UsageReport>("""
    {"total":{"calls":3,"input":25,"output":5,"cost":0},"actors":[
      {"actor":"luma","calls":1,"input":20,"output":2,"measured":1,"cost":0},
      {"actor":"delegated","calls":2,"input":5,"output":3,"measured":2,"cost":0}],
     "sessions":[{"id":"c9c4ea73-54d2-498f-ab78-29bb4cd370eb","category":"Chat","here":true,
        "calls":1,"input":20,"output":2,"measured":1,"cost":0,"work":[
          {"actor":"luma","target":"Desk","host":"Studio","provider":"Claude Code","calls":1,"input":20,
           "output":2,"measured":1,"cost":0,"execution":{"model":"team/v2","effort":"high","permission":"read-only",
           "reported":{"model":true,"effort":true}}}]},
        {"id":"ba593926-d5a5-40b2-bafd-194ad046c74c","category":"Chat","here":true,"work":[
          {"actor":"delegated","parentChatId":"c9c4ea73-54d2-498f-ab78-29bb4cd370eb","calls":1,"input":3,"output":1,"measured":1,"cost":0},
          {"actor":"delegated","parentChatId":"c9c4ea73-54d2-498f-ab78-29bb4cd370eb","calls":1,"input":2,"output":2,"measured":1,"cost":0}]}]}
    """,JsonSerializerOptions.Web)!;
var currentRole=byRole.Current(metered.ChatId)!;
Check(currentRole.ModelDetails().Contains("Luma · Desk · Claude Code via Studio · team/v2 · Effort high · Permissions read-only (configured)") &&
    byRole.RoleTotals().Contains("Delegated task · 2 calls · 8 tokens") &&
    byRole.Delegated(metered.ChatId).Contains("1 recent delegated task · 2 calls · 8 tokens") &&
    currentRole.TokenLabel=="22 tokens" && byRole.Total.Calls==3,"Incorrect route, permission or delegated totals.");
var otherSender=byRole.Sessions[1] with {Here=false};
Check((byRole with {Sessions=[currentRole,otherSender]}).Delegated(metered.ChatId)=="" &&
    byModel.RoleTotals()=="" && byModel.Delegated(metered.ChatId)=="","Other-device and historical work must stay separate.");
Check(new UsageSettings("https://private.invalid","private","/private",null).Summary()=="","Unexpected route metadata.");
Check(new UsageSettings(null,null,null,null,"cli").Summary()=="CLI defaults for model, effort and permissions","CLI defaults missing.");
Check(new UsageSettings("test-v1",null,"automatic",new ReportedSettings(Model:true),"cli").Summary()==
    "test-v1 · Effort CLI default · Permissions automatic (configured)","Mixed run settings were mislabeled.");
var cliSettings=JsonSerializer.Deserialize<UsageSettings>("""
    {"model":"gpt-test","effort":"high","permission":"automatic","cliDefault":{"model":true,"effort":true}}
    """,JsonSerializerOptions.Web)!;
Check(cliSettings.Summary()=="gpt-test (CLI default) · Effort high (CLI default) · Permissions automatic (configured)",
    "Resolved CLI defaults should be labeled independently.");
Check((cliSettings with {Reported=new ReportedSettings(Model:true),CliDefault=new ReportedSettings(Model:true,Permission:true)}).Summary()==
    "gpt-test · Effort high (configured) · Permissions automatic (CLI default)","A reported setting takes precedence over its default.");
Check(new UsageSettings(null,null,null,null,"private").Summary()=="","Untrusted default source.");
var ordinary=JsonSerializer.Deserialize<ChatTurn>("""
    {"chatId":"c9c4ea73-54d2-498f-ab78-29bb4cd370eb","turnId":"25e1caf9-852b-4687-90bd-e9b9cb3aeada",
     "state":"complete","target":"mac","detail":"Done","updatedAt":"2026-12-13T12:13:14Z",
     "usage":{"requests":1,"calls":1,"measured":1,"external":1,"input":35,"output":5,"cached":10,
       "cacheWrite":3,"reportedCosts":1,"reportedUSD":0.01,"cost":0.01}}
    """,JsonSerializerOptions.Web)!;
Check(ordinary.TurnUsage is { Calls:1,ReportedCosts:1,ReportedUSD:0.01m } regular &&
    regular.Summary(false).StartsWith("40 tokens  ·  Reported ") && regular.Details().Contains("Provider reported") &&
    !regular.Details().Contains("Estimated costs") && (metered with { Usage=regular }).TurnUsage==counters,
    "A regular Chat receipt borrowed Agent counters or treated a reported amount as an estimate.");
var withoutUsage=ordinary with { Usage=null };
Check(withoutUsage.TurnUsage==null && withoutUsage.RefreshReceipt(ordinary)==ordinary &&
    withoutUsage.RefreshReceipt(ordinary with { TurnId=Guid.NewGuid() })==null &&
    withoutUsage.RefreshReceipt(ordinary with { Agent=metered.Agent })==null,
    "Late regular Chat counts crossed a turn or mode boundary.");
Console.WriteLine("Chat and Agent receipts, model breakdown, cache subsets, provider cost and absent sessions passed.");
Console.WriteLine("Chat IDs, switching targets, account totals, session isolation and legacy decoding passed.");
Console.WriteLine("issue-auto-invite");
var siblingInvite = Invite.Parse(Console.ReadLine()!.Replace("127.0.0.1","192.168.9.5"));
using var receiver = new Hub(new Session(origin,siblingInvite.Pin,"",""));
await receiver.Pair(siblingInvite.Code,"Spare PC");
var saved = receiver.Session;
void Persist(Session session) { saved = JsonSerializer.Deserialize<Session>(JsonSerializer.Serialize(session))!; }
var receiverState = await receiver.State();
var spare = (await hub.State()).Devices.Single(d => d.Id == receiverState.Self);
var cool = new ResourceSample(8,5);
await hub.ReportResources(sample with { CpuPercent=96 });
await receiver.ReportResources(cool);
async Task<PlacementOffer> Offer(string text) {
    var response = await hub.Ask(text,initial.Self);
    return (await hub.State()).Offers.Single(o=>o.Id==response.OfferId);
}
var manualOffer = await Offer("Note manual");
Check(manualOffer.AutoRun && saved.AccountId=="owner","Paired devices should support approved notes.");
var manualJob = (await hub.Place(manualOffer,spare)).Job!;
Check(!manualJob.AccountRun && !manualJob.CapacityRun && manualJob.ApprovedUntil==null &&
    !receiver.EligibleApproval(await receiver.State(),manualJob,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),
    "Review-only placement received an approval.");
// Model a delayed device snapshot after the coordinator has cleared an approval.
var delayedJob=manualJob with { AccountRun=true, CapacityRun=true, FromAccountId=receiverState.Account!.Id,
    ApprovedUntil=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+60000 };
var delayedState=receiverState with { Jobs=[delayedJob] };
int delayedRuns=0;
try {
    await receiver.RunApproved(delayedState,_=>{ delayedRuns++; return "Unexpected action"; },Persist);
    throw new Exception("Stale automatic claim was treated as a new manual approval.");
} catch (UserError error) when (error.Status==409) { }
Check(delayedRuns==0 && (await receiver.State()).Jobs.Single(j=>j.Id==manualJob.Id).Status=="pending",
    "A delayed automatic claim must leave the job available for manual review.");
await receiver.Resolve(manualJob,"declined");
var autoOffer = await Offer("Note small green book");
var approvedJob = (await hub.Place(autoOffer,spare,true)).Job!;
Check(approvedJob.AccountRun && approvedJob.CapacityRun,"Approval was not marked for the receiving PC.");
var previousChat = receiver.ChatId;
var preview = await receiver.State(reportResources:false);
Check(preview.Jobs.Single(j=>j.Id==approvedJob.Id).Status=="pending" && receiver.ChatId==previousChat,
    "Manual refresh must not claim a queued action or switch chats.");
long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
Check(receiver.EligibleApproval(preview,approvedJob,now),"Expected approved note.");
var olderApproval=approvedJob with { AccountRun=false,CapacityRun=false };
Check(receiver.EligibleApproval(preview,olderApproval,now) &&
    !receiver.EligibleApproval(preview,olderApproval with { Action="launch",Value="Notepad" },now),
    "Older coordinator approvals must remain limited to notes and timers.");
foreach (var invalid in new[] {
    approvedJob with { ApprovedUntil=now }, approvedJob with { ApprovedUntil=null },
    approvedJob with { FromAccountId=null }, approvedJob with { FromAccountId="other" },
    approvedJob with { Target=initial.Self }, approvedJob with { Status="running" },
    approvedJob with { Action="timer", Value="86401" }, approvedJob with { Action="timer", Value="0" },
    approvedJob with { Action="launch", Value="Notepad" }, approvedJob with { Action="clipboard" },
    approvedJob with { Action="open_url", Value="https://example.org" }
}) Check(!receiver.EligibleApproval(preview,invalid,now),"Ineligible approved job accepted.");
var forged = preview with { Devices=preview.Devices.Select(d=>d.Id==approvedJob.From ? d with { Shared=true } : d).ToArray() };
Check(!receiver.EligibleApproval(forged,approvedJob,now),"Mismatched sender account accepted.");
var webSource = preview with { Devices=preview.Devices.Where(d=>d.Id!=approvedJob.From).ToArray() };
Check(receiver.EligibleApproval(webSource,approvedJob,now),"Approved sender outside picker must use authenticated account ID.");
int approvedCalls = 0;
string Simulate(Job job) { approvedCalls++; return "Synthetic approved receipt"; }
Check((await receiver.RunApproved(preview,Simulate,Persist))?.Status=="done","Automatic claim failed.");
Check(await receiver.RunApproved(preview,Simulate,Persist)==null,"Attempted twice in one session.");
using (var resumedClient=new Hub(saved))
    Check(await resumedClient.RunApproved(preview,Simulate,Persist)==null,"Attempted twice after restart.");
var timerOffer = await Offer("Set a timer for 5 minutes");
await hub.Place(timerOffer,spare,true);
var autoTimer = await receiver.State();
Check((await receiver.RunApproved(autoTimer,_=>{ approvedCalls++; throw new UserError("Synthetic failure"); },Persist))?.Status=="failed",
    "Failed action must produce a failure receipt.");
Check(await receiver.RunApproved(autoTimer,Simulate,Persist)==null && approvedCalls==2,"Automatic retry after failure.");
var nextOffer=await Offer("Note withdraw");
var nextJob=(await hub.Place(nextOffer,spare,true)).Job!;
var prior=await receiver.State();
await hub.Resolve(nextJob,"cancelled");
try { await receiver.RunApproved(prior,Simulate,Persist); throw new Exception("Cancelled approval claimed."); }
catch (UserError) { }
Check(approvedCalls==2,"Withdrawal must block a stale claim.");
await receiver.Unpair();
await hub.ReportResources(sample);
Console.WriteLine("Approved alternatives, manual review, account validation, duplicate suppression, failed receipts and withdrawal passed.");
async Task<Goal> Until(string id, Func<Goal,bool> ready) {
    // The goal worker advances once a second. Keep this multi-device fixture
    // comfortably within the normal per-minute request budget.
    for (int i = 0; i < 12; i++) {
        await Task.Delay(1000);
        var g = (await hub.State()).Goals!.Single(candidate => candidate.Id == id);
        if (ready(g)) return g;
    }
    throw new Exception("Timed out waiting for goal progress");
}
var routine = await hub.Preview("routine", "Open Notepad\nTile window left",initial.Self);
Check(routine.State == "planned" && routine.Steps.Length == 2, "Expected a preview with two stages.");
var tomorrow = TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow.AddDays(1),sg.Clock);
await hub.CreateSchedule(routine,"Weekly plan",tomorrow,sg,"weekly",0);
var schedule = (await hub.State()).Schedules!.Single();
Check(schedule.Status=="active" && schedule.AutoRun && schedule.GoalId==routine.Id &&
    schedule.Cadence=="weekly" && schedule.TimeZone==sg.Id,"Schedule creation failed.");
await hub.ScheduleCommand("pause",schedule.Id);
Check((await hub.State()).Schedules!.Single().Status=="paused","Expected paused schedule.");
await hub.ScheduleCommand("resume",schedule.Id);
Check((await hub.State()).Schedules!.Single().Status=="active","Expected resumed schedule.");
await hub.ScheduleCommand("run",schedule.Id);
string runId = (await hub.State()).Schedules!.Single().LastGoalId;
Check(!string.IsNullOrEmpty(runId) && runId != routine.Id,"Expected new goal for the scheduled run.");
var firstRun = await Until(runId,g => g.Steps[0].JobId != null);
var firstRequest = (await hub.State()).Jobs.Single(j => j.Id == firstRun.Steps[0].JobId);
Check(firstRequest.Status=="pending" && firstRequest.AccountRun,"Scheduled peer should receive an authorized action.");
await hub.ScheduleCommand("remove",schedule.Id);
Check((await hub.State()).Schedules!.Length==0,"Expected schedule removal.");
await hub.Change("cancel",runId);
await hub.Change("remove",runId);
try { await hub.CreateSchedule(routine,"Short",tomorrow,sg,"interval",4); throw new Exception("Short interval accepted."); }
catch (UserError) { }
Console.WriteLine("Schedule create, pause, resume, run, target approval and remove passed.");
await hub.Change("start",routine.Id);
var queued = await Until(routine.Id,g => g.Steps[0].JobId != null);
var pending = (await hub.State()).Jobs.Single(j => j.Id == queued.Steps[0].JobId);
await hub.Resolve(pending,"declined");
await Until(routine.Id,g => g.State == "blocked");
await hub.Change("retry",routine.Id);
var resumed = await Until(routine.Id,g => g.Steps[0].JobId != null);
Check(resumed.Steps[0].JobId != pending.Id,"Expected a new job on explicit retry.");
await hub.Approve((await hub.State()).Jobs.Single(j => j.Id == resumed.Steps[0].JobId),DryRun);
var second = await Until(routine.Id,g => g.Steps[1].JobId != null);
Check(second.Index == 1 && second.Steps[0].State == "done", "Ordered progression failed.");
await hub.Change("cancel",routine.Id);
await hub.Change("remove",routine.Id);
var writing = await hub.Preview("write","Write a short welcome.",initial.Self);
await hub.Change("start",writing.Id);
var ready = await Until(writing.Id,g => g.State == "review");
Check(ready.Draft == "Deterministic draft.", "Expected a saved draft.");
var goalUsage = (await hub.State()).Metrics!.Sessions.Single(r => r.Id == writing.Id);
Check(goalUsage.Calls == 3 && goalUsage.Input > 0 && goalUsage.Output > 0 && goalUsage.Cost == 0,
      "Missing local model estimates for the writing goal.");
Check((await hub.Change("accept",writing.Id)).State == "complete", "Expected an accepted goal.");
await hub.Change("remove",writing.Id);
Check((await hub.State()).Goals!.Length == 0, "Expected goal removal.");
Console.WriteLine("Goals passed. Preview, start, approval, ordered progression, stop, retry, review, accept and remove.");
// Navigation and app restart must recover a status, never replay the request.
string savedChat = "";
hub.NewChat(value => savedChat=JsonSerializer.Serialize(value));
var firstSession = await hub.State();
Check(firstSession.ChatSessions != null && firstSession.Latest(hub.ChatId) == null,"Session capability missing.");
var started = await hub.SendTurn(firstSession,"Begin a fixture story","mac");
Check(started.Background && started.Session is { Working:true } && started.Session.ChatId == hub.ChatId,
    "Long model call did not yield a running turn.");
var active = started.Session!;
var running = await hub.State();
Check(running.Latest(hub.ChatId)?.TurnId == active.TurnId,"Active chat disappeared on refresh.");
Check(CloudPolling.Delay(running with { Jobs=[],Goals=[],Pool=null },false,200000,0)==8000,
    "Idle poll cadence while waiting on a running turn.");
var ticket = JsonSerializer.Deserialize<Session>(savedChat)!;
using (var recovered = new Hub(ticket)) {
    var latest = (await recovered.State()).Latest(recovered.ChatId)!;
    Check(latest.TurnId == active.TurnId && (await recovered.CheckTurn(latest)).Result == null,
        "Reopened chat must observe the same in-flight turn.");
    var redirect = await recovered.SendTurn(running,"What can you do?","mac",latest);
    Check(redirect.Session is { Active:false } && redirect.Session.TurnId != latest.TurnId &&
        !string.IsNullOrWhiteSpace(redirect.Reply),"Steering did not return an independent replacement.");
    Check((await recovered.CheckTurn(latest)).Session.State == "stopped","Old turn remained active after steering.");
    try {
        await recovered.SendTurn(running,"Stale revision","mac",latest);
        throw new Exception("Stale revision was sent.");
    } catch(UserError) { }
    var done = (await recovered.State()).Latest(recovered.ChatId)!;
    Check(done == redirect.Session && (await recovered.CheckTurn(done)).Result?.Reply == redirect.Reply,
        "Unable to restore the final answer.");
}
var afterSteer = await hub.State();
var previousId = hub.ChatId;
hub.NewChat();
{
    var priorTurn = afterSteer.Latest(previousId)!;
    var foreignChat = Guid.NewGuid();
    var missing = Guid.NewGuid();
    var old = priorTurn with { ChatId=Guid.NewGuid(), UpdatedAt=priorTurn.UpdatedAt.AddDays(-1), State="waiting" };
    var paused = priorTurn with { ChatId=Guid.NewGuid(), UpdatedAt=priorTurn.UpdatedAt.AddMinutes(-1),
        State="stopped", Agent=new("Fixture",0,[],Paused:true) };
    var report = afterSteer.Metrics!;
    var counts = report.Current(previousId)!;
    var listed = afterSteer with {
        ChatSessions=[priorTurn,old,paused,active,priorTurn with { Self="another",ChatId=foreignChat },
            priorTurn with { ChatId=Guid.Empty },priorTurn with { ChatId=missing,TurnId=Guid.Empty }],
        Metrics=report with { Sessions=[counts with { Here=false,Requests=999 }, counts,
            counts with { Id=foreignChat.ToString(),Here=false }, counts with { Id=missing.ToString(),Here=true }] }
    };
    Check(listed.RetainedChats.SequenceEqual([old,priorTurn,paused]) && paused.ChatLabel=="Paused" &&
        old.ChatLabel=="Waiting" && listed.ChatUsage(previousId)==counts && listed.ChatUsage(foreignChat)==null,
        "Chats must deduplicate by sender and chat, keep active work first and ignore other-device usage.");
    Check((listed with { Metrics=null }).RetainedChats.Count()==3 &&
        !(listed with { ChatSessions=null }).RetainedChats.Any(),"Missing usage must not hide chats or invent unavailable history.");
    var beforeOpen=hub.ChatId;
    foreach (var rejectedId in new[] { Guid.Empty,foreignChat,missing }) {
        try {
            hub.ReopenChat(listed,rejectedId,_=>throw new Exception("Unavailable chat was saved."));
            throw new Exception("Unavailable chat was opened.");
        } catch (UserError) { }
    }
    Check(hub.ChatId==beforeOpen,"Rejected chat selection changed the current chat.");
}
try { await hub.CheckTurn(active,true); throw new Exception("Cross-chat stop accepted."); } catch(UserError) { }
try { hub.ReopenChat(afterSteer,Guid.NewGuid(),_=>{}); throw new Exception("Unknown chat accepted."); } catch(UserError) { }
hub.ReopenChat(afterSteer,previousId,value => savedChat=JsonSerializer.Serialize(value));
var stopMe = await hub.SendTurn(afterSteer,"Begin a fixture story","mac");
var stopped = await hub.CheckTurn(stopMe.Session!,true);
Check(stopped.Session.State == "stopped" && stopped.Result?.Reply.Contains("Stopped") == true,"Missing stop result.");
var finalState = await hub.State();
Check(finalState.Latest(hub.ChatId)?.State == "stopped" && finalState.Metrics!.Current(hub.ChatId)?.Requests == 3,
    "Reopening, stopping, or a late model reply replayed a turn.");
var queuedTurn = await hub.SendTurn(finalState,"Note a pending request",initial.Self);
Check(queuedTurn.Session?.State == "waiting" && queuedTurn.Job?.Status == "pending","Expected a device-bound turn.");
var withdrawn = await hub.CheckTurn(queuedTurn.Session!,true);
Check(withdrawn.Session.State == "stopped" && withdrawn.Result?.Job?.Status == "cancelled",
    "Stopping a pending turn did not withdraw its action.");
Console.WriteLine("Background chat, exact-turn steering, Stop, pending cancellation and restart recovery passed.");
await hub.Unpair();
Console.WriteLine("Windows protocol passed. TLS pairing, state, clipboard preferences, local claim, receipt, decline, cancel and unpair.");
