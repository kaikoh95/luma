using Luma;

void Check(bool condition, string reason) {
    if (!condition) throw new Exception(reason);
}
var destinations = new Dictionary<string, ScreenPage> {
    ["usage"]=ScreenPage.Usage, ["home"]=ScreenPage.Home, ["pair"]=ScreenPage.Pair, ["settings"]=ScreenPage.Settings,
    ["accounts"]=ScreenPage.Accounts, ["devices"]=ScreenPage.Accounts, ["notes"]=ScreenPage.Notes,
    ["goals"]=ScreenPage.Goals, ["schedules"]=ScreenPage.Schedules, ["clipboard"]=ScreenPage.Clipboard
};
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
Check(initial.Devices.Single(d => d.Platform == "windows").Id == initial.Self, "Missing Windows device.");
Check(!initial.ClipSync, "Clipboard sharing must start off.");
await hub.Sync(true);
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
await member.Pair(memberInvite.Code,"Travel laptop");
var own = await hub.State();
var other = await member.State();
Check(own.Account?.Role == "owner" && other.Account?.Name == "Robin" && other.Account.Role == "member", "Wrong account identity.");
Check(other.Devices.Length == 1 && other.Target("mac").Id == other.Self, "The member should see only their own PC.");
Check(own.Accounts!.Single(a => a.Id == other.Account!.Id).Name == "Robin", "Directory is incomplete.");
await hub.Sync(true);
await member.Sync(true);
await hub.Share("A note for the owner");
await member.Share("A note for Robin");
Check((await member.State()).Clips.Single().Text == "A note for Robin", "Unexpected member clipboard history.");
Check((await hub.State()).Clips.Single().Text == "A note for the owner", "Unexpected owner clipboard history.");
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
Check((await member.State()).Clips.All(c => c.Id != image.Id), "Cross-account clip visible.");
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
var sharingNote = (await member.Ask("Note a shared idea",pc.Id)).Job!;
Check((await hub.Approve(sharingNote,_=>"Shared dry run")).Status == "done", "Shared approval failure.");
await hub.SetGrant(other.Account.Id,[]);
Check((await member.State()).Target(pc.Id).Id == other.Self, "Target should fall back to this PC after revoke.");
await member.Unpair();
await hub.Sync(false);
Console.WriteLine("Account-specific pairing, clipboard isolation, one-way attribution, grant update, approval and revoke passed.");
var chat = hub.ChatId;
Check(chat != member.ChatId, "Separate clients shared a chat ID.");
var proposal = await hub.Ask("open Notepad", initial.Self);
Check(proposal.Job is { Action: "launch", Value: "Notepad", Status: "pending" }, "Expected a pending Windows launch.");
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
Check((await hub.Resolve(note.Job!, "cancelled")).Status == "cancelled", "Outbound cancel failed.");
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
Check(legacy != null && legacy.Metrics == null, "Legacy hub metrics should remain optional.");
Console.WriteLine("Chat IDs, switching targets, account totals, session isolation and legacy decoding passed.");
async Task<Goal> Until(string id, Func<Goal,bool> ready) {
    for (int i = 0; i < 25; i++) {
        await Task.Delay(350);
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
Check(schedule.Status=="active" && !schedule.AutoRun && schedule.GoalId==routine.Id &&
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
Check(firstRequest.Status=="pending","Scheduled peer should wait for target approval.");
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
await hub.Unpair();
Console.WriteLine("Windows protocol passed. TLS pairing, state, opt-in clipboard, local claim, receipt, decline, cancel and unpair.");
