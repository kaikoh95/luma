using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Luma;

record Account(string Id, string Name, string Role);
record Grant(string DeviceId, string AccountId, string[] Capabilities);
record Device(string Id, string Name, string Platform, bool Online, string[] Capabilities,
    string? AccountId, string? AccountName, bool Shared) {
    public string Label => Shared ? $"{AccountName}  ·  {Name}" : Platform == "macos" ? "Mac" : Name;
    public override string ToString() => $"{Label}  ·  {(Online ? "Online" : "Away")}";
}
record Job(string Id, string From, string Target, string Text, string Action, string Value,
    string Summary, string Status, string Result, DateTimeOffset CreatedAt,
    string? FromAccountName, string? FromDeviceName);
record Clip(string Id, string From, string Text, DateTimeOffset CreatedAt,
    string? Kind = null, string? Name = null, string? Mime = null, long Size = 0) {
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
record UsageTotals(long Requests, long Calls, long Input, long Output, decimal Cost, long Failed = 0, long Ms = 0) {
    public static readonly UsageTotals Empty = new(0,0,0,0,0);
    public string TokenCount => $"{Input + Output:N0}";
    public string Amount => $"{Cost:0.00####} USD";
}
record UsageEntry(string Id, string Category, DateTimeOffset UpdatedAt, long Requests, long Calls,
    long Input, long Output, decimal Cost, bool? Here = null, long Failed = 0, long Ms = 0) : UsageTotals(Requests, Calls, Input, Output, Cost, Failed, Ms) {
    public bool IsCurrent(Guid chatId) => Here != false && Guid.TryParse(Id, out var id) && id == chatId;
}
record UsageReport(UsageTotals Total, UsageEntry[] Sessions) {
    public UsageEntry? Current(Guid chatId) => Sessions.FirstOrDefault(row => row.IsCurrent(chatId));
}
record Snapshot(string Self, Device[] Devices, Job[] Jobs, bool ClipSync, Clip[] Clips, bool CanThink,
    Goal[]? Goals, Account? Account, Account[]? Accounts, Grant[]? Shares, Schedule[]? Schedules, UsageReport? Metrics = null) {
    public Device ThisPC => Devices.First(d => d.Id == Self);
    public Device Target(string? id) => Devices.FirstOrDefault(d => d.Id == id) ?? ThisPC;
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
record Session(string Endpoint, string Pin, string Token, string DeviceId);
record Proposal(string Reply, Job? Job);
record Receipt(Job Job);
record Ticket(string Token, string DeviceId);
record Ok(bool Success = true);
class Revoked : Exception;
class UserError(string message) : Exception(message);

record Invite(string Endpoint, string Pin, string Code) {
    public static Invite Parse(string text) {
        UserError Invalid() => new("Paste the full pairing link from your Mac’s Pair device panel.");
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
            || !Regex.IsMatch(pin, "^[a-fA-F0-9]{64}\\z")
            || !Uri.TryCreate(url, UriKind.Absolute, out var host) || host.Scheme != Uri.UriSchemeHttps
            || host.AbsolutePath != "/" || host.UserInfo != "" || host.Query != "" || host.Fragment != ""
            || host.HostNameType != UriHostNameType.IPv4 || host.Port == 0)
            throw Invalid();
        var ip = IPAddress.Parse(host.Host).GetAddressBytes();
        if (!(ip[0] == 10 || ip[0] == 192 && ip[1] == 168 || ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31
            || ip[0] == 100 && ip[1] is >= 64 and <= 127))
            throw new UserError("Use a private Wi-Fi or Tailscale address from the Mac hub.");
        return new(host.GetLeftPart(UriPartial.Authority), pin.ToLowerInvariant(), code);
    }
}

sealed partial class Hub : IDisposable {
    public static readonly string[] Capabilities = ["note","clipboard","timer","open_url","maps","launch","window"];
    readonly HttpClient http;
    public Session Session { get; private set; }
    public Guid ChatId { get; private set; } = Guid.NewGuid();
    public void NewChat() => ChatId = Guid.NewGuid();

    public Hub(Session session) {
        Session = session;
        var pin = Convert.FromHexString(session.Pin);
        var origin = new Uri(session.Endpoint);
        if (pin.Length != 32 || origin.Scheme != "https") throw new UserError("Invalid pairing. Pair this PC again.");
        var handler = new HttpClientHandler {
            AllowAutoRedirect = false, UseCookies = false, UseProxy = false,
            // Validate the exact leaf certificate from the Mac's one-time invitation.
            // No HTTP data including the pairing code leaves the PC until this succeeds.
            ServerCertificateCustomValidationCallback = (request, certificate, chain, status) =>
                certificate != null && request.RequestUri?.Authority == origin.Authority
                && CryptographicOperations.FixedTimeEquals(SHA256.HashData(certificate.RawData), pin)
        };
        http = new HttpClient(handler) { BaseAddress = origin, Timeout = TimeSpan.FromSeconds(120),
            MaxResponseContentBufferSize = 8 * 1024 * 1024 };
    }

    public async Task Pair(string code, string name) {
        var ticket = await Call<Ticket>("/v1/pair", new { code, name, platform = "windows", capabilities = Capabilities });
        if (string.IsNullOrWhiteSpace(ticket.Token) || string.IsNullOrWhiteSpace(ticket.DeviceId))
            throw new UserError("Invalid pairing response.");
        Session = Session with { Token = ticket.Token, DeviceId = ticket.DeviceId };
    }

    async Task<T> Call<T>(string route, object? body = null) {
        using var request = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, route);
        if (body != null) request.Content = JsonContent.Create(body);
        if (route != "/v1/pair") request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Session.Token);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(route == "/v1/ask" ? 47 : 8));
        using var response = await http.SendAsync(request, timeout.Token);
        if (response.StatusCode == HttpStatusCode.Unauthorized) throw new Revoked();
        if (!response.IsSuccessStatusCode) {
            string message = "The Mac could not complete this request.";
            try {
                using var error = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                if (error.RootElement.TryGetProperty("error", out var value) && value.GetString() is string description)
                    message = description;
            } catch (JsonException) { }
            throw new UserError(message);
        }
        return await response.Content.ReadFromJsonAsync<T>() ?? throw new UserError("Empty response from the Mac.");
    }

    public async Task<Snapshot> State() {
        var state = await Call<Snapshot>("/v1/state");
        if (state.Self != Session.DeviceId) throw new Revoked();
        return state;
    }
    public Task<Proposal> Ask(string text, string target) => Call<Proposal>("/v1/ask", new { text, target, chatId = ChatId });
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
            cadence, minutes = cadence == "interval" ? minutes : 0, timeZone = zone.Id, autoRun = false
        });
    }
    public Task<Ok> ScheduleCommand(string op,string id) => Call<Ok>("/v1/schedules",new { op,id });
    public Task<Ok> SetGrant(string accountId, string[] capabilities) =>
        Call<Ok>("/v1/shares", new { deviceId = Session.DeviceId, accountId, capabilities });
    public Task<Ok> Unpair() => Call<Ok>("/v1/unpair", new {});
    public Task<Ok> Sync(bool enabled) => Call<Ok>("/v1/clipboard", new { enabled });
    public Task<Ok> Share(string text) => Call<Ok>("/v1/clipboard", new { text });
    public Task<Ok> Remove(string id) => Call<Ok>("/v1/clipboard", new { delete = id });
    public async Task<Job> Resolve(Job job, string status, string result = "") {
        if (!Guid.TryParseExact(job.Id, "D", out _)) throw new UserError("Invalid request identifier.");
        return (await Call<Receipt>($"/v1/jobs/{job.Id}/resolve", new { status, result })).Job;
    }

    public async Task<Job> Approve(Job preview, Func<Job, string> perform) {
        if (preview.Target != Session.DeviceId || preview.Status != "pending") throw new UserError("Request is unavailable.");
        var claimed = await Resolve(preview, "running");
        if (claimed.Status != "running" || claimed.Target != Session.DeviceId || claimed.Id != preview.Id
            || claimed.Action != preview.Action || claimed.Value != preview.Value || claimed.From != preview.From)
            throw new UserError("Request changed. No action was taken.");
        string status = "done", result;
        try { result = perform(claimed); }
        catch (Exception error) {
            status = "failed";
            result = error is UserError ? error.Message : "Windows could not complete the action.";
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
        if (Regex.IsMatch(value, @"(?i)luma://|127\.0\.0\.1:9043|password|passcode|secret|bearer\s|private key|token\s*[=:]|otpauth:|api[ _-]?key|verification code|authorization:|[?&](?:code|key|sig|auth)=|://[^/\s]+@|^\d{4,8}$|\b(?:\d[ -]?){13,19}\b|[a-z0-9_+/=-]{30,}")) return false;
        return value.Length < 8 || value.Any(char.IsWhiteSpace) || value.StartsWith("https://")
            || !value.Any(char.IsDigit) || !value.Any(char.IsLetter)
            || !value.Any(c => char.IsUpper(c) || char.IsPunctuation(c) || char.IsSymbol(c));
    }
}
