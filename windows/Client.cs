using System.Buffers.Text;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Luma;

record Account(string Id, string Name, string Role);
record Grant(string DeviceId, string AccountId, string[] Capabilities);
record Device(string Id, string Name, string Platform, bool Online, string[] Capabilities,
    string? AccountId, string? AccountName, bool Shared) {
    public string Label => Shared ? $"{AccountName}  ·  {Name}" : Name;
    // "mac" is the coordinator's stable wire ID on every host platform.
    public string Destination => Id == "mac" ? "Coordinator  ·  " + Label : Label;
    public override string ToString() => $"{Destination}  ·  {(Online ? "Online" : "Away")}";
}
record Job(string Id, string From, string Target, string Text, string Action, string Value,
    string Summary, string Status, string Result, DateTimeOffset CreatedAt,
    string? FromAccountName, string? FromDeviceName, long? ApprovedUntil = null, string? FromAccountId = null,
    bool AccountRun = false, bool CapacityRun = false);
record Clip(string Id, string From, string Text, DateTimeOffset CreatedAt,
    string? Kind = null, string? Name = null, string? Mime = null, long Size = 0, string? Fingerprint = null) {
    public bool Attachment => Kind is "image" or "video" or "audio" or "file";
    public string BaseName => Media.SafeName(Name ?? Text);
}
record Stage(string Kind, string Title, string State, string? Detail, string? JobId, string? Target);
record Goal(string Id, string Mode, string Brief, string Target, Stage[] Steps, int Index, string State,
    DateTimeOffset CreatedAt, string? Output) {
    public bool Schedulable => State is "planned" or "review" or "complete";
    public string Draft => Output ?? Steps.FirstOrDefault(s => s.Kind == "revise" && s.State == "done")?.Detail ?? "";
}
record GoalResult(Goal Goal);
record Schedule(string Id, string Name, string GoalId, string NextAt, string LastAt, string LastResult,
    string LastGoalId, string Status, string Cadence, int Minutes, string TimeZone, bool AutoRun);
record ScheduleZone(TimeZoneInfo Clock, string Id) {
    public static ScheduleZone SystemZone() {
        var clock = TimeZoneInfo.Local;
        if (clock.HasIanaId) return new(clock,clock.Id);
        if (TimeZoneInfo.TryConvertWindowsIdToIanaId(clock.Id,out var zone)) return new(clock,zone);
        return new(TimeZoneInfo.Utc, "UTC");
    }

    public string FirstAt(DateTime local) {
        var stamp = DateTime.SpecifyKind(local,DateTimeKind.Unspecified);
        if (Clock.IsInvalidTime(stamp) || Clock.IsAmbiguousTime(stamp))
            throw new UserError("Choose a unique time outside the daylight saving transition.");
        var utc = TimeZoneInfo.ConvertTimeToUtc(stamp,Clock);
        if (utc <= DateTime.UtcNow) throw new UserError("Choose a future time.");
        return utc.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'",System.Globalization.CultureInfo.InvariantCulture);
    }
}
record UsageTotals(long Requests, long Calls, long Input, long Output, decimal? Cost, long Failed = 0, long Ms = 0,
    long Measured = 0, long MissingUsage = 0, long Unavailable = 0, long External = 0, long Unpriced = 0,
    long Cached = 0, long CacheWrite = 0, long ReportedCosts = 0, decimal ReportedUSD = 0) {
    public string TokenCount => $"{Input + Output:N0}";
    public string TokenLabel => MissingUsage > 0 && Input + Output == 0 ? "Tokens unavailable" :
        (Measured + MissingUsage < Calls + Unavailable ? "≈ " : "") + TokenCount + " tokens" +
        (MissingUsage > 0 ? " · partial" : "");
    public string Split => MissingUsage>0 && Input+Output==0 ? "Input and output unknown" :
        $"Input  {Input:N0}  ·  Output  {Output:N0}";
    public string Cache => Cached>0 || CacheWrite>0 ?
        $"Included in input  ·  Cached tokens  {Cached:N0}  ·  Cache-write tokens  {CacheWrite:N0}" : "";
    public bool Priced => Cost>=0 && (Unpriced==0 || Cost>0);
    public bool Estimated => External>ReportedCosts+Unpriced;
    public static string Dollars(decimal value) => value is >0 and <0.000000000001m ?
        "< 0.000000000001 USD" : $"{value:0.00##########} USD";
    // ReportedUSD is already included in Cost. Other priced external calls
    // use saved rates. Legacy coordinators only supply the combined amount.
    public string Amount => !Priced ? "Unknown" :
        (Estimated ? "Est. " : ReportedCosts>0 ? "Reported " : "") +
        (Cost is >0 and <0.000001m ? "< 0.000001 USD" : $"{Cost:0.00####} USD") +
        (Unpriced>0 ? " + unknown" : "");
    public string Reported => ReportedCosts>0 && ReportedUSD>=0 && Priced ?
        $"Included in cost  ·  Provider reported {Dollars(ReportedUSD)} across {ReportedCosts:N0} " +
        (ReportedCosts==1 ? "call" : "calls") : "";
}
record ModelUsage(string? Model, long Calls, long Input, long Output, decimal? Cost,
    long Measured = 0, long MissingUsage = 0, long Unavailable = 0, long External = 0, long Unpriced = 0,
    long Cached = 0, long CacheWrite = 0, long ReportedCosts = 0, decimal ReportedUSD = 0)
    : UsageTotals(0,Calls,Input,Output,Cost,Measured:Measured,MissingUsage:MissingUsage,Unavailable:Unavailable,
        External:External,Unpriced:Unpriced,Cached:Cached,CacheWrite:CacheWrite,ReportedCosts:ReportedCosts,ReportedUSD:ReportedUSD) {
    public static string Label(string? name) =>
        name!=null && Regex.IsMatch(name,@"\A[\p{L}\p{N} .·_+-]{1,48} · [\w.-]+/[\w.-]+(?::[\w.-]+)?\z") && name.Length<=150
            ? name : AgentService.DisplayName(name);
    public string Line => $"{Label(Model)}  ·  {TokenLabel}  ·  {Amount}" +
        (Cache.Length>0 ? "\n"+Cache : "");
}
record ReportedSettings(bool Model=false,bool Effort=false,bool Permission=false);
record UsageSettings(string? Model,string? Effort,string? Permission,ReportedSettings? Reported,string? Defaults=null,
    ReportedSettings? CliDefault=null) {
    static string Field(string value,bool? confirmed,bool? cliDefault) =>
        value+(confirmed==true ? "" : cliDefault==true ? " (CLI default)" : " (configured)");
    public string Summary() {
        var fields=new List<string>();
        if (Defaults=="cli" && Model==null && Effort==null && Permission==null)
            return "CLI defaults for model, effort and permissions";
        if (Model is {Length:>0 and <=96} && Regex.IsMatch(Model,@"\A[\w][\w.-]*(?:/[\w-][\w.-]*)?(?::[\w.-]+)?\z") &&
            !Model.Contains("..") && !Regex.IsMatch(Model,@"(?i)\A(?:https?:|localhost:|[\w.-]+\.[a-z]{2,}(?:/|:)|(?:users|home|private|var|tmp|etc|opt|volumes)/)|\.gguf\z|(?:\A|[/:])(?:sk-|hf_|gh[pousr]_|xai-|github_pat_|AIza|AKIA|eyJ)"))
            fields.Add(Field(Model,Reported?.Model,CliDefault?.Model));
        else if (Defaults=="cli" && Model==null) fields.Add("Model CLI default");
        if (Effort is "none" or "minimal" or "low" or "medium" or "high" or "xhigh" or "max" or "ultra" or "persistent" or "adaptive" or "auto")
            fields.Add("Effort "+Field(Effort,Reported?.Effort,CliDefault?.Effort));
        else if (Defaults=="cli" && Effort==null) fields.Add("Effort CLI default");
        if (Permission!=null && Regex.IsMatch(Permission,@"\A(?!sk-|hf_|gh[pousr]_|xai-|github_pat_|AIza|AKIA)[A-Za-z][A-Za-z_-]{0,39}\z"))
            fields.Add("Permissions "+Field(Permission,Reported?.Permission,CliDefault?.Permission));
        else if (Defaults=="cli" && Permission==null) fields.Add("Permissions CLI default");
        return string.Join(" · ",fields);
    }
}
record UsageWork(string? Actor,long Calls,long Input,long Output,decimal? Cost,
    long Measured=0,long MissingUsage=0,long Unavailable=0,long External=0,long Unpriced=0,long ReportedCosts=0,
    string? Kind=null,string? Host=null,string? Target=null,string? Provider=null,string? Model=null,
    UsageSettings? Execution=null,string? ParentChatId=null)
    : UsageTotals(0,Calls,Input,Output,Cost,Measured:Measured,MissingUsage:MissingUsage,Unavailable:Unavailable,
        External:External,Unpriced:Unpriced,ReportedCosts:ReportedCosts) {
    public string Role => Actor switch {
        "luma"=>"Luma", "machine"=>"Machine agent", "delegated"=>"Delegated task",
        "earlier"=>"Earlier usage", _=>"Other AI work"
    };
    public string Counts => Calls+Unavailable==0 ? "No recorded calls" :
        $"{Calls:N0} "+(Calls==1 ? "call" : "calls")+$" · {TokenLabel} · {Amount}";
    static string Machine(string? name) => name is {Length:>0 and <=150} && !Regex.IsMatch(name,@"[\p{C}\p{Zl}\p{Zp}]|://") ? name.Trim() : "";
    public string Detail() {
        string kind=Kind switch {
            "goal"=>"Goal", "schedule"=>"Schedule", "browser"=>"Browser", "desktop"=>"App task",
            "notes"=>"Notes", "check"=>"Provider check", "plan"=>"Plan", _=>""
        };
        string target=Machine(Target),host=Machine(Host);
        string label=string.IsNullOrWhiteSpace(Provider) ? Model ?? "" : Provider;
        string provider=label.Length>0 ? ModelUsage.Label(label) : "";
        if (host.Length>0 && host!=target) provider=(provider.Length>0 ? provider : "AI")+" via "+host;
        string[] fields=[Role,kind,target,provider,Execution?.Summary() ?? "",Counts];
        return string.Join(" · ",fields.Where(s=>s.Length>0));
    }
}
record UsageEntry(string Id, string Category, DateTimeOffset UpdatedAt, long Requests, long Calls,
    long Input, long Output, decimal? Cost, bool? Here = null, long Failed = 0, long Ms = 0,
    long Measured = 0, long MissingUsage = 0, long Unavailable = 0, long External = 0, long Unpriced = 0,
    long Cached = 0, long CacheWrite = 0, long ReportedCosts = 0, decimal ReportedUSD = 0,
    string? Model = null, ModelUsage[]? Models = null, UsageWork[]? Work = null)
    : UsageTotals(Requests, Calls, Input, Output, Cost, Failed, Ms, Measured, MissingUsage, Unavailable, External, Unpriced,
        Cached,CacheWrite,ReportedCosts,ReportedUSD) {
    public bool IsCurrent(Guid chatId) => Here != false && Guid.TryParse(Id, out var id) && id == chatId;
    public string ModelDetails() {
        if (Work?.Any(w=>w?.Actor!=null && w.Actor!="earlier")==true)
            return string.Join("\n",Work.OfType<UsageWork>().Take(9).Select(w=>w.Detail()));
        var rows=(Models ?? []).OfType<ModelUsage>().Take(4).ToArray();
        if (rows.Length>1) return string.Join("\n",rows.Select(item=>item.Line));
        var label=rows.FirstOrDefault()?.Model ?? Model;
        return string.IsNullOrWhiteSpace(label) ? "" : "Model  ·  "+ModelUsage.Label(label);
    }
}
record UsageReport(UsageTotals Total, UsageEntry[] Sessions, UsageWork[]? Actors=null) {
    public UsageEntry? Current(Guid chatId) => Sessions.FirstOrDefault(row => row.IsCurrent(chatId));
    public string RoleTotals() => string.Join("\n",(Actors ?? []).OfType<UsageWork>().Take(5)
        .Select(item=>item.Role+" · "+item.Counts));
    // Child counters already contribute to account usage. Only the originating
    // sender can associate them with the current chat, never another device.
    public string Delegated(Guid chatId) {
        if (chatId==Guid.Empty || Current(chatId) is not {Here:true,Category:"Chat"}) return "";
        var tasks=new HashSet<Guid>();
        var work=new List<UsageWork>();
        foreach (var session in Sessions) {
            if (session.Here!=true || session.Category!="Chat" || !Guid.TryParse(session.Id,out var child) ||
                child==chatId || child==Guid.Empty || tasks.Contains(child)) continue;
            foreach (var item in session.Work ?? []) {
                if (item?.Actor!="delegated" || !Guid.TryParse(item.ParentChatId,out var parent) || parent!=chatId) continue;
                tasks.Add(child);
                work.Add(item);
            }
        }
        if (tasks.Count==0) return "";
        var total=new UsageWork("delegated",work.Sum(w=>w.Calls),work.Sum(w=>w.Input),work.Sum(w=>w.Output),
            work.Sum(w=>w.Cost ?? 0),work.Sum(w=>w.Measured),work.Sum(w=>w.MissingUsage),work.Sum(w=>w.Unavailable),
            work.Sum(w=>w.External),work.Sum(w=>w.Cost==null ? 1 : w.Unpriced),work.Sum(w=>w.ReportedCosts));
        return $"{tasks.Count:N0} recent delegated "+(tasks.Count==1 ? "task" : "tasks")+" · "+total.Counts+" · Counted separately";
    }
}
// Only known service labels and model families belong in notifications. Never echo custom URLs.
record AIService(string? Provider, string? Model, bool Enabled, bool Local) {
    public bool External => Enabled && !Local && Provider != "commands";
    public string Label {
        get {
            if (!Enabled || Provider == "commands") return "Choose a Chat model";
            var title = Provider switch {
                "apple" => "Apple Intelligence", "ollama" => "Ollama", "ollama-custom" => "Custom Ollama",
                "openai" => "OpenAI", "anthropic" => "Claude", "gemini" => "Gemini", "xai" => "Grok",
                _ => "AI provider"
            };
            if (Provider is "openai" or "anthropic" or "gemini" or "xai" &&
                Regex.IsMatch(Model ?? "",@"\A(?:gpt|o1|o3|o4|gemini|claude|grok)-[0-9a-z-]{1,28}(?:\.[0-9a-z-]{1,10})?\z"))
                title += " · " + Model;
            return External ? "External AI · " + title + "\nPrompts may go to this provider and incur charges." :
                "On coordinator · " + title;
        }
    }
}
record AgentService(bool Enabled,string? Name,bool External = true,bool StartInAgent = false,
    string? Provider = null,string? RunRevision = null) {
    public static string DisplayName(string? name) =>
        !string.IsNullOrWhiteSpace(name) && Regex.IsMatch(name,@"\A[\p{L}\p{N} .·_:@+-]{1,150}\z")
        ? name.Trim() : "Selected model";
    // Keep the disclosure ahead of any long model name in the two-line label.
    public string Label => (External
        ? "External AI · Task data may be shared and incur charges."
        : "Agent runs on the coordinator") + "\nAgent  ·  " + DisplayName(Name);
    public static bool Requested(string text) => text.TrimStart().StartsWith("Agent:",StringComparison.OrdinalIgnoreCase);
    public override string ToString() => Label;
}

// Keep a draft on its original service if Agent goes offline mid-edit.
sealed class ComposerMode {
    public bool Selected { get; private set; }
    public void Sync(Snapshot state,Guid chatId,bool hasDraft) {
        if (state.CanUseAgent || !hasDraft) Selected = state.CanUseAgent;
    }

    public (string Text,bool Warning) Disclosure(Snapshot state,string draft) {
        if (Selected || AgentService.Requested(draft)) {
            if (!state.CanUseAgent) return ("The provider is unavailable. Check the connection or start a new chat.",true);
            return (state.Agent!.Label,state.Agent.External);
        }
        return (state.Intelligence?.Label ?? "This coordinator does not report its AI provider.",
            state.Intelligence?.External == true);
    }
}

record AgentStep(string Title,string Detail,string State,string? Target=null,string? JobId=null) {
    public string Marker => State switch { "done" => "✓", "failed" => "!", _ => "…" };
    public string Line => Marker+"  "+Title+(string.IsNullOrWhiteSpace(Detail) ? "" : "  ·  "+Detail);
}

// The counters for the latest turn belong to either regular Chat or Agent.
// They are already included in the conversation total.
sealed record RunUsage(long Calls = -1, decimal? Cost = null, long Input = 0, long Output = 0,
    long Cached = 0, long CacheWrite = 0, long Failed = 0, long Ms = 0, long Measured = 0,
    long MissingUsage = 0, long Unavailable = 0, long External = 0, long Unpriced = 0,
    long ReportedCosts = 0, decimal ReportedUSD = 0)
    : UsageTotals(1,Calls,Input,Output,Cost,Failed,Ms,Measured,MissingUsage,Unavailable,External,Unpriced,
        Cached,CacheWrite,ReportedCosts,ReportedUSD) {
    public bool NoCalls => Calls == 0 && MissingUsage == 0 && Failed == 0;
    public string Summary(bool live,bool interrupted = false) {
        if (NoCalls) return interrupted ? "No completed calls recorded" : live ? "No completed calls yet" : "No model calls";
        return $"{TokenLabel}  ·  {(Priced ? Amount : "Cost unknown")}  ·  {Ms:N0} ms model time";
    }
    public string Details() {
        long estimated = Math.Max(0,Calls+Unavailable-Measured-MissingUsage);
        string amount = !Priced ? "Cost unknown" : (Unpriced>0 ? "Subtotal  " : "Cost  ") + Dollars(Cost!.Value);
        return $"Model calls  {Calls:N0}  ·  External attempts  {External:N0}  ·  Failed attempts  {Failed:N0}\n" +
            (Unavailable > 0 ? $"Unavailable attempts  {Unavailable:N0}  ·  Excluded from model calls\n" : "") +
            $"Token counts  {Measured:N0} reported  ·  {estimated:N0} estimated  ·  {MissingUsage:N0} missing\n" + Split +
            (Cache.Length > 0 ? "\n"+Cache : "") +
            "\n" + amount +
            (Unpriced > 0 ? $"  ·  Unpriced external attempts  {Unpriced:N0}" : "") +
            (Reported.Length > 0 ? "\n"+Reported : "") +
            (Priced && Estimated ? "\nEstimated costs use configured rates. Your provider’s bill may differ." : "");
    }
}

// Optional proof metadata must never prevent a turn or snapshot from loading.
// Retain just the counters, even when the coordinator supplies individual items.
[JsonConverter(typeof(AgentChecks.Converter))]
sealed record AgentChecks(long Total,long Verified) {
    public string Label => $"{Verified:N0} of {Total:N0} "+(Total==1 ? "check verified" : "checks verified");
    public sealed class Converter : JsonConverter<AgentChecks> {
        public override AgentChecks? Read(ref Utf8JsonReader reader,Type type,JsonSerializerOptions options) {
            using var data = JsonDocument.ParseValue(ref reader);
            var value = data.RootElement;
            if (value.ValueKind!=JsonValueKind.Object ||
                !value.TryGetProperty("total",out var n) || n.ValueKind!=JsonValueKind.Number ||
                !n.TryGetInt64(out long total) || total is <1 or >9_007_199_254_740_991 ||
                !value.TryGetProperty("verified",out var done) || done.ValueKind!=JsonValueKind.Number ||
                !done.TryGetInt64(out long verified) || verified<0 || verified>total) return null;
            return new(total,verified);
        }
        public override void Write(Utf8JsonWriter writer,AgentChecks value,JsonSerializerOptions options) {
            writer.WriteStartObject();
            writer.WriteNumber("total",value.Total);
            writer.WriteNumber("verified",value.Verified);
            writer.WriteEndObject();
        }
    }
}

sealed record AgentProgress(string? Provider,int MaxSteps,AgentStep[]? Steps,
    RunUsage? Usage = null,int Rounds = 0,bool AutoSteps = false,
    bool Live = false,long? Serial = null,DateTimeOffset? StartedAt = null,
    long? StepCount = null,long? ElapsedMs = null,AgentChecks? Checks = null,
    bool CanPause = false,bool Paused = false,bool Resume = false,string? Pending = null) {
    public IEnumerable<AgentStep> Recent => (Steps ?? []).TakeLast(3);
    // A watch can advance before the next state snapshot replaces the trace.
    // Count only the rows on screen, never infer the total from a compact list.
    public string StepLabel(long? live = null) {
        int available = Steps?.Length ?? 0, shown = Math.Min(3,available);
        long total = Math.Max(StepCount ?? -1,live ?? -1);
        if (total<available) return available>shown ? $"{shown} recent steps" : "";
        return $"{total:N0} "+(total==1 ? "step" : "steps")+
            (shown>0 && shown<total ? $"  ·  {shown} shown" : "");
    }
    public string RunTime() {
        if (ElapsedMs is not >=0) return "";
        long ms = ElapsedMs.Value, seconds = ms/1000, minutes = seconds/60;
        if (ms<1000) return $"{ms} ms";
        if (seconds<60) return $"{seconds} s";
        if (minutes<60) return $"{minutes} min"+(seconds%60==0 ? "" : $" {seconds%60} s");
        return $"{minutes/60:N0} hr"+(minutes%60==0 ? "" : $" {minutes%60} min");
    }
    // System.Text.Json allocates a fresh array on every poll. Compare values so
    // unchanged chats don't trigger a redraw or an extra status request.
    public bool Equals(AgentProgress? other) => other != null && Provider==other.Provider &&
        CanPause==other.CanPause && Paused==other.Paused && Resume==other.Resume && Pending==other.Pending &&
        MaxSteps==other.MaxSteps && Rounds==other.Rounds && AutoSteps==other.AutoSteps && Usage==other.Usage &&
        Live==other.Live && Serial==other.Serial && StartedAt==other.StartedAt &&
        StepCount==other.StepCount && ElapsedMs==other.ElapsedMs && Checks==other.Checks &&
        (Steps ?? []).SequenceEqual(other.Steps ?? []);
    public override int GetHashCode() => HashCode.Combine(Provider,MaxSteps,Steps?.Length ?? 0,Usage,Rounds,Serial,StepCount,(ElapsedMs,Checks));
    public override string ToString() => AgentService.DisplayName(Provider)+$"|{MaxSteps}|{Rounds}|{AutoSteps}|{Usage}|{Live}|{Serial}|{StartedAt:O}|{StepCount}|{ElapsedMs}|{Checks}|"+
        $"{CanPause}|{Paused}|{Resume}|{Pending!=null}|"+string.Join("|",Recent.Select(s=>s.Line));
}

record PoolMachine(string Id,ResourceSample? Metrics);
record PlacementOffer(string Id,string Original,string? Alternative,string Summary,long Expires,bool AutoRun = false);
record PoolSummary(PoolMachine[] Machines,PlacementOffer[]? Offers = null);
record Snapshot(string Self, Device[] Devices, Job[] Jobs, bool ClipSync, Clip[] Clips, bool CanThink,
    Goal[]? Goals, Account? Account, Account[]? Accounts, Grant[]? Shares, Schedule[]? Schedules, UsageReport? Metrics = null, PoolSummary? Pool = null, AIService? Intelligence = null,
    ChatTurn[]? ChatSessions = null, AgentService? Agent = null, int? ClipRetentionDays = null, string? ClipCursor = null,
    long? ClipRevision = null, bool ClipSyncV1 = false) {
    [JsonIgnore] public bool ClipsLoaded { get; init; }
    bool OwnChat(ChatTurn t) => t.ChatId != Guid.Empty && t.TurnId != Guid.Empty &&
        (t.Self == null || t.Self == Self);
    public ChatTurn? Latest(Guid chatId) => ChatSessions?.FirstOrDefault(t => t.ChatId == chatId && OwnChat(t));
    // The coordinator scopes turns to the pairing. Account usage may include
    // other devices and evicted chats, and is never authority to reopen one.
    [JsonIgnore] public IEnumerable<ChatTurn> RetainedChats => (ChatSessions ?? []).Where(OwnChat)
        .DistinctBy(t=>t.ChatId).OrderByDescending(t=>t.Active).ThenByDescending(t=>t.UpdatedAt);
    public UsageEntry? ChatUsage(Guid chatId) =>
        Metrics?.Sessions.FirstOrDefault(row=>row.Here==true && row.IsCurrent(chatId));
    public bool CanUseAgent => Account is { Id:"owner",Role:"owner" } && Agent?.Enabled == true && ChatSessions != null;
    public ResourceSample? Resources => Pool?.Machines?.FirstOrDefault(m => m.Id == Self)?.Metrics;
    public PlacementOffer[] Offers => Pool?.Offers ?? [];
    // Placement never falls back to this PC when the chosen machine goes away.
    public Device? Candidate(PlacementOffer offer,string? id) {
        if (id == null || !Offers.Contains(offer) || id != offer.Original && id != offer.Alternative) return null;
        return Targets.FirstOrDefault(d => d.Id == id && d.Online);
    }
    public Device ThisPC => Devices.First(d => d.Id == Self);
    public IEnumerable<Device> Targets => Devices.Where(d => d.Id == Self || d.Platform != "web" && d.Capabilities.Length > 0);
    // Only a fresh picker defaults to this PC. A removed choice needs review.
    public Device? Target(string? id) => id == null ? ThisPC : Targets.FirstOrDefault(d => d.Id == id);
    // An exact status response can arrive before the next state poll, or
    // reference a receipt older than the activity window. Older coordinators
    // return just the job from /ask, without a chat session.
    public Job? ChatReceipt(ChatTurn? turn,Job? response) {
        if (turn == null && ChatSessions != null || turn?.Active == true || turn?.Self is {} sender && sender != Self)
            return null;
        string? id = turn == null ? response?.Id : turn.JobId;
        if (string.IsNullOrEmpty(id)) return null;
        bool Matches(Job? job) => job != null && job.Id == id && job.From == Self &&
            (turn == null || job.Target == turn.Target) &&
            job.Status is "done" or "failed" or "declined" or "expired" or "cancelled";
        return Matches(response) ? response : Jobs.FirstOrDefault(j => Matches(j));
    }
    public string[] GrantedTo(string accountId) =>
        Shares?.FirstOrDefault(grant => grant.DeviceId == Self && grant.AccountId == accountId)?.Capabilities ?? [];
    public string Sender(Job job) {
        if (job.From == Self) return "This PC";
        var source = Devices.FirstOrDefault(d => d.Id == job.From);
        var device = job.FromDeviceName ?? source?.Name ?? "Disconnected device";
        var account = job.FromAccountName ?? source?.AccountName;
        return string.IsNullOrWhiteSpace(account) ? device : $"{account}  ·  {device}";
    }
}
record Session(string Endpoint, string Pin, string Token, string DeviceId,
    string? AccountId = null, Dictionary<string,long>? AutoAttempts = null, Guid? ChatId = null,
    ClipCapture? Capture = null) {
    // Preserve an existing pairing's account binding when reading an older vault.
    [JsonPropertyName("AutoRunAccount"),JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)]
    public string? PreviousAccount { get => null; init => AccountId ??= value; }
    public override string ToString() => "Luma pairing";
}
record Proposal(string Reply, Job? Job, string? OfferId = null, ChatTurn? Session = null, bool Background = false);
record ChatTurn(Guid ChatId, Guid TurnId, string State, string Target, string Detail,
    DateTimeOffset UpdatedAt, string? JobId = null, string? GoalId = null, AgentProgress? Agent = null, string? Self = null,
    string? RequestedTarget = null, RunUsage? Usage = null) {
    public RunUsage? TurnUsage => Agent == null ? Usage : Agent.Usage;
    public string OriginalTarget => RequestedTarget ?? Target;
    public bool Paused => State=="stopped" && Agent?.Paused==true;
    public bool Resumable => Agent is { Resume:true,Pending:null } && (State is "complete" or "failed" || Paused);
    public bool Working => State is "running" or "queued";
    public bool Active => Working || State == "waiting";
    [JsonIgnore] public string ChatLabel => Paused ? "Paused" : State switch {
        "running" => "Working", "queued" => "Queued", "waiting" => "Waiting", "review" => "Review",
        "complete" => "Complete", "stopped" => "Stopped", "failed" => "Needs attention", _ => "Recent"
    };
    public bool Interrupted => State is "stopped" or "failed";
    public (Guid Chat,Guid Turn) ReceiptKey() => (ChatId,TurnId);

    // A final count can arrive after Stop. Keep the full step history when
    // the state feed compacts it, without fetching the same reply again.
    public ChatTurn? RefreshReceipt(ChatTurn? latest) {
        if (latest==null || latest.Active || (latest with { Agent=Agent,Usage=Usage })!=this) return null;
        if (Agent==null) return latest.Agent==null ? latest : null;
        return latest.Agent is {} summary ? latest with { Agent=summary with {
            Steps=Agent.Steps, StepCount=summary.StepCount ?? Agent.StepCount,
            ElapsedMs=summary.ElapsedMs ?? Agent.ElapsedMs } } : null;
    }
}
record TurnStatus(ChatTurn Session, Proposal? Result);
record Receipt(Job Job);
record Ticket(string Token, string DeviceId, Account? Account = null, bool? ClipSync = null);
record Ok(bool Success = true);
class Revoked : Exception;
class UserError(string message,int? status = null) : Exception(message) {
    public int? Status { get; } = status;
}

record Invite(string Endpoint, string Pin, string Code) {
    public override string ToString() => "Luma invitation";
    const string Symbol = "[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]";
    static string? CompactCode(string text) {
        string key = Regex.Replace(text,@"[\s\uFEFF-]","");
        return key.Length==24 && Regex.IsMatch(key,@"\A"+Symbol+@"{24}\z") ? key.ToUpperInvariant() : null;
    }
    public static bool IsPrivate(string text) => text.Contains("luma://pair?",StringComparison.OrdinalIgnoreCase)
        || CompactCode(text)!=null || Regex.IsMatch(text,@"\b(?:"+Symbol+@"{4}[\s\uFEFF-]*){5}"+Symbol+@"{4}\b");

    public static Invite Parse(string text) {
        UserError Invalid() => new("Enter the pairing code or paste the private link from Luma.");
        if (text.Length<=1024 && CompactCode(text) is {} key) {
            // Matches hub/pairing-code.js. Only the public routing pin goes to the relay.
            byte[] bytes = Encoding.ASCII.GetBytes(key);
            try {
                byte[] Derive(string label) => HMACSHA256.HashData(bytes,Encoding.ASCII.GetBytes("luma.pair.v1:"+label));
                return new(TaskRelay.Origin,Convert.ToHexStringLower(Derive("pin")),Base64Url.EncodeToString(Derive("code")));
            } finally { CryptographicOperations.ZeroMemory(bytes); }
        }
        text = text.Trim();
        if (text.Length > 2048 || !Uri.TryCreate(text.Trim(), UriKind.Absolute, out var link)
            || link.Scheme != "luma" || link.Host != "pair" || link.Fragment != "" || link.UserInfo != ""
            || link.AbsolutePath is not ("" or "/") || !link.IsDefaultPort)
            throw Invalid();
        Dictionary<string,string> query = new();
        foreach (var pair in link.Query.TrimStart('?').Split('&')) {
            var parts = pair.Split('=', 2);
            if (parts.Length != 2 || !query.TryAdd(parts[0], Uri.UnescapeDataString(parts[1]))) throw Invalid();
        }
        if (query.Count != 3 || !query.TryGetValue("url", out var url) || !query.TryGetValue("pin", out var pin)
            || !query.TryGetValue("code", out var code) || !Regex.IsMatch(code, "^[a-zA-Z0-9_-]{20,100}\\z")
            || !Regex.IsMatch(pin, "^[a-fA-F0-9]{64}\\z")) throw Invalid();
        if (url == TaskRelay.Origin) {
            if (!text.StartsWith("luma://pair?",StringComparison.Ordinal) || text.Any(char.IsWhiteSpace)
                || text.Contains('#') || text.LastIndexOf('?')!=11 || !Regex.IsMatch(pin,@"\A[a-f0-9]{64}\z") || code.Length!=43)
                throw Invalid();
            return new(url,pin,code);
        }
        if (!Uri.TryCreate(url, UriKind.Absolute, out var host) || host.Scheme != Uri.UriSchemeHttps
            || host.AbsolutePath != "/" || host.UserInfo != "" || host.Query != "" || host.Fragment != ""
            || host.HostNameType != UriHostNameType.IPv4 || host.Port == 0)
            throw Invalid();
        var ip = IPAddress.Parse(host.Host).GetAddressBytes();
        if (!(ip[0] == 10 || ip[0] == 192 && ip[1] == 168 || ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31
            || ip[0] == 100 && ip[1] is >= 64 and <= 127))
            throw new UserError("Use a direct or cloud task invitation from the coordinator.");
        return new(host.GetLeftPart(UriPartial.Authority), pin.ToLowerInvariant(), code);
    }
}

sealed partial class Hub : IDisposable {
    public static readonly string[] Capabilities = ["note","clipboard","timer","open_url","maps","launch","window"];
    readonly HttpClient http;
    public ResourceReporter Resources { get; }
    public Session Session { get; private set; }
    public bool Cloud => Session.Endpoint == TaskRelay.Origin;
    public Guid ChatId => Session.ChatId!.Value;
    public void NewChat(Action<Session>? save = null) => SelectChat(Guid.NewGuid(),save);

    void SelectChat(Guid chatId,Action<Session>? save) {
        var selected = Session with { ChatId = chatId };
        save?.Invoke(selected);
        Session = selected;
    }

    public void ReopenChat(Snapshot state,Guid chatId,Action<Session> save) {
        if (state.Self != Session.DeviceId || chatId == Guid.Empty || state.Latest(chatId) == null)
            throw new UserError("This chat is unavailable on this PC.");
        SelectChat(chatId,save);
    }

    public Hub(Session session,HttpMessageHandler? fixture = null,Func<ResourceSample>? readResources = null) {
        Session = session.ChatId.GetValueOrDefault() == Guid.Empty ? session with { ChatId = Guid.NewGuid() } : session;
        Resources = new(readResources ?? new WindowsResources().Read,ReportResources);
        var origin = new Uri(session.Endpoint);
        if (origin.Scheme != "https" || (!Cloud && origin.HostNameType != UriHostNameType.IPv4))
            throw new UserError("Invalid pairing. Pair this PC again.");
        var handler = new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false, UseProxy=false };
        if (!Cloud) {
            var pin = Convert.FromHexString(session.Pin);
            if (pin.Length!=32) throw new UserError("Invalid pairing. Pair this PC again.");
            // Validate the exact leaf certificate from the coordinator's one-time invitation.
            // No HTTP data including the pairing code leaves the PC until this succeeds.
            handler.ServerCertificateCustomValidationCallback = (request, certificate, chain, status) =>
                certificate != null && request.RequestUri?.Authority == origin.Authority
                && CryptographicOperations.FixedTimeEquals(SHA256.HashData(certificate.RawData), pin);
        }
        if (fixture != null) handler.Dispose();
        http = new HttpClient(fixture ?? handler) { BaseAddress = origin, Timeout = TimeSpan.FromSeconds(120),
            MaxResponseContentBufferSize = Cloud ? TaskRelay.MaxResponse : 8 * 1024 * 1024 };
    }

    public async Task Pair(string code, string name, bool clipSync = true) {
        var request = new { code, name, platform = "windows", capabilities = Capabilities, clipSync };
        var ticket = await Call<Ticket>("/v1/pair",request);
        if (string.IsNullOrWhiteSpace(ticket.Token) || string.IsNullOrWhiteSpace(ticket.DeviceId))
            throw new UserError("Invalid pairing response.");
        var capture = (!Cloud || ticket.ClipSync==true) && clipSync && ticket.Account is { Id.Length: > 0 } account
            ? new ClipCapture(account.Id,true,!Cloud) : null;
        Session = new Session(Session.Endpoint,Session.Pin,ticket.Token,ticket.DeviceId,ticket.Account?.Id,ChatId:Guid.NewGuid(),Capture:capture);
        // Older coordinators didn't accept a clipboard preference at pairing.
        // Only reconcile on a fresh invitation, never when a user reconnects.
        if (!Cloud && ticket.ClipSync != clipSync) {
            try { await Sync(clipSync); }
            catch { try { await Unpair(); } catch { } throw; }
        }
    }

    async Task<T> Call<T>(string route, object? body = null,CancellationToken cancel = default,int seconds = 8) {
        if (Cloud) return await TaskRelay.Call<T>(http,Session,route,body,cancel);
        using var request = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, route);
        if (body != null) request.Content = JsonContent.Create(body);
        if (route != "/v1/pair") request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Session.Token);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(route == "/v1/ask" ? 47 : seconds));
        using var response = await http.SendAsync(request, timeout.Token);
        timeout.Token.ThrowIfCancellationRequested();
        if (response.StatusCode == HttpStatusCode.Unauthorized) throw new Revoked();
        if (!response.IsSuccessStatusCode) {
            string message = "The coordinator could not complete this request.";
            try {
                using var error = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                if (error.RootElement.TryGetProperty("error", out var value) && value.GetString() is string description)
                    message = description;
            } catch (JsonException) { }
            throw new UserError(message,(int)response.StatusCode);
        }
        return await response.Content.ReadFromJsonAsync<T>(timeout.Token) ?? throw new UserError("Empty response from the coordinator.");
    }

    // Older coordinators use this wire flag to show Approve & run. The client
    // still checks the exact account, action and approval before every claim.
    static ResourceSample WithCapabilities(ResourceSample sample) => sample with { AutoRun = true };
    public Task<Ok> ReportResources(ResourceSample sample) => Call<Ok>("/v1/resources",WithCapabilities(sample));

    public async Task<Snapshot> State(bool reportResources=true) {
        object? data = null;
        if (reportResources && Cloud && await Resources.ForCloudState() is ResourceSample sample)
            data = new { report=WithCapabilities(sample) };
        var state = await Call<Snapshot>("/v1/state",data);
        if (state.Self != Session.DeviceId) throw new Revoked();
        if (Session.AccountId != null && !MatchesAccount(state))
            throw new UserError("The paired account changed. Disconnect and pair this PC again.");
        return Cloud ? CloudClipState(state) : state;
    }
    public Task<Proposal> Ask(string text, string target) => Call<Proposal>("/v1/ask", new { text, target, chatId = ChatId, advise = true, modelFirst = true });
    // Never send an implicit steering request. The reviewed turn is the only one
    // the server may interrupt, even if a new result arrived while editing.
    public async Task<Proposal> SendTurn(Snapshot snapshot,string text,string target,ChatTurn? replace = null,bool agent = false) {
        if (snapshot.Self != Session.DeviceId) throw new Revoked();
        if (string.IsNullOrEmpty(target) || snapshot.Target(target)==null)
            throw new UserError("The selected device is unavailable. Choose a device before sending.");
        if ((agent || AgentService.Requested(text)) && !snapshot.CanUseAgent)
            throw new UserError("Check the provider connection before sending.");
        if (replace != null && (!replace.Active || replace.ChatId != ChatId || snapshot.Latest(ChatId)?.TurnId != replace.TurnId))
            throw new UserError("This turn changed. Check its result before steering.");
        if (snapshot.ChatSessions == null) return await Ask(text,target);
        var chatId = ChatId;
        var turnId = Guid.NewGuid();
        var data = new Dictionary<string,object> {
            ["text"]=text,["target"]=target,["chatId"]=chatId,["turnId"]=turnId,["background"]=true,["advise"]=true,["modelFirst"]=true
        };
        if (agent) data["agent"] = true;
        if (replace != null) {
            data["steer"] = true;
            data["previousTurnId"] = replace.TurnId;
        }
        var proposal = await Call<Proposal>("/v1/ask",data);
        VerifyTurn(proposal.Session,chatId,turnId);
        return proposal;
    }

    void VerifyTurn(ChatTurn? turn,Guid chatId,Guid turnId) {
        if (ChatId != chatId || turn == null || turn.ChatId != chatId || turn.TurnId != turnId ||
            turn.Self != null && turn.Self != Session.DeviceId ||
            turn.State is not ("running" or "queued" or "waiting" or "review" or "failed" or "complete" or "stopped"))
            throw new UserError("The chat changed. Check its status before sending again.");
    }

    public async Task<TurnStatus> CheckTurn(ChatTurn turn,bool stop = false) {
        if (turn.ChatId != ChatId || turn.TurnId == Guid.Empty || (stop && !turn.Active))
            throw new UserError("This request is no longer active in this chat.");
        var result = await Call<TurnStatus>("/v1/sessions",new { op=stop ? "stop" : "status",turn.ChatId,turn.TurnId });
        VerifyTurn(result.Session,turn.ChatId,turn.TurnId);
        return result;
    }

    public async Task<Proposal> Place(PlacementOffer offer,Device choice,bool approve = false) {
        var fresh = await State();
        var target = fresh.Candidate(offer,choice.Id);
        if (target == null || target.Label != choice.Label || target.AccountId != choice.AccountId || target.Shared != choice.Shared)
            throw new UserError("The machine choices changed or expired. Review the latest options.");
        if (approve && !CanApproveChoice(fresh,offer,target))
            throw new UserError("Run approval is unavailable. Review the destination again.");
        return await Call<Proposal>("/v1/placement",new { id=offer.Id, target=choice.Id, approve });
    }
    public Task<Ok> Discard(string id) => Call<Ok>("/v1/placement",new { id,target=(string?)null });
    public async Task<Goal> Preview(string mode, string brief, string target) =>
        (await Call<GoalResult>("/v1/goals", new { op = "create", mode, brief, target })).Goal;
    public async Task<Goal> Change(string op, string id) =>
        (await Call<GoalResult>("/v1/goals", new { op, id })).Goal;
    public Task<Ok> CreateSchedule(Goal goal,string name,DateTime first,ScheduleZone zone,string cadence,int minutes) {
        if (!goal.Schedulable) throw new UserError("Choose a planned goal, a goal in review or a finished goal.");
        if (name.Trim().Length is < 1 or > 60) throw new UserError("Choose a name up to 60 characters.");
        if (cadence == "interval" && (minutes < 5 || minutes > 10080))
            throw new UserError("Choose an interval from 5 to 10,080 minutes.");
        return Call<Ok>("/v1/schedules",new {
            op = "create", goalId = goal.Id, name = name.Trim(), firstAt = zone.FirstAt(first),
            cadence, minutes = cadence == "interval" ? minutes : 0, timeZone = zone.Id
        });
    }
    public Task<Ok> ScheduleCommand(string op,string id) => Call<Ok>("/v1/schedules",new { op,id });
    public Task<Ok> SetGrant(string accountId, string[] capabilities) =>
        Call<Ok>("/v1/shares", new { deviceId = Session.DeviceId, accountId, capabilities });
    public Task<Ok> Unpair() => Call<Ok>("/v1/unpair", new {});
    public Task<Ok> Sync(bool enabled) => Cloud ? UpdateCloudClips(new { op="set",enabled },setting:true) :
        Call<Ok>("/v1/clipboard", new { enabled });
    public Task<Ok> Share(string text) {
        if (Invite.IsPrivate(text)) throw new UserError("Keep pairing invitations out of clipboard history.");
        return Cloud ? UpdateCloudClips(new { op="share",text }) : Call<Ok>("/v1/clipboard", new { text });
    }
    public Task<Ok> Remove(string id) => Cloud ? UpdateCloudClips(new { op="delete",id }) :
        Call<Ok>("/v1/clipboard", new { delete = id });
    public async Task<Job> Resolve(Job job, string status, string result = "", long? approval = null) {
        if (!Guid.TryParseExact(job.Id, "D", out _)) throw new UserError("Invalid request identifier.");
        object data = approval.HasValue ? new { status, result, approval } : new { status, result };
        return (await Call<Receipt>($"/v1/jobs/{job.Id}/resolve", data)).Job;
    }

    // Receipts cross devices. Avoid exception details, local paths and application names.
    internal static string ActionFailure(string action, Exception error) {
        if (error is UserError) return error.Message;
        return action switch {
            "clipboard" => "Windows couldn’t replace the clipboard. Copy the text manually or try again later.",
            "open_url" or "maps" => "Couldn’t open the link. Check your default browser or choose another device.",
            "window" => "Windows couldn’t arrange the window. Try a regular app window behind Luma.",
            "launch" => "Windows couldn’t open this app. Check that it’s installed and allowed for your account.",
            "note" => "Couldn’t save the note. Check available storage and access to your app data.",
            _ => "Windows could not complete the action."
        };
    }

    public async Task<Job> Approve(Job preview, Func<Job, string> perform, long? approval = null) {
        if (preview.Target != Session.DeviceId || preview.Status != "pending") throw new UserError("Request is unavailable.");
        var claimed = await Resolve(preview, "running", approval:approval);
        if (claimed.Status != "running" || claimed.Target != Session.DeviceId || claimed.Id != preview.Id
            || claimed.Action != preview.Action || claimed.Value != preview.Value || claimed.From != preview.From)
            throw new UserError("Request changed. No action was taken.");
        string status = "done", result;
        try { result = perform(claimed); }
        catch (Exception error) {
            status = "failed";
            result = ActionFailure(claimed.Action,error);
        }
        // Never repeat an action if a connection drops while posting the receipt.
        try { return await Resolve(claimed, status, result); }
        catch (Revoked) { throw; }
        catch { throw new UserError(result + " Receipt unavailable. Check the device before retrying."); }
    }

    public void Dispose() => http.Dispose();
}

static class Privacy {
    public static bool Eligible(string text) {
        if (string.IsNullOrWhiteSpace(text) || text.Length > 1800 || text.Contains('\0')) return false;
        var value = text.Trim();
        if (Invite.IsPrivate(value)) return false;
        if (Regex.IsMatch(value, @"(?i)luma://|127\.0\.0\.1:9043|password|passcode|secret|bearer\s|private key|token\s*[=:]|otpauth:|api[ _-]?key|verification code|authorization:|[?&](?:code|key|sig|auth)=|://[^/\s]+@|^\d{4,8}$|\b(?:\d[ -]?){13,19}\b|[a-z0-9_+/=-]{30,}")) return false;
        return value.Length < 8 || value.Any(char.IsWhiteSpace) || value.StartsWith("https://")
            || !value.Any(char.IsDigit) || !value.Any(char.IsLetter)
            || !value.Any(c => char.IsUpper(c) || char.IsPunctuation(c) || char.IsSymbol(c));
    }
}
