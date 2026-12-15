using System.Globalization;
using System.Text.RegularExpressions;

namespace Luma;

sealed partial class Hub {
    public static bool CanApproveChoice(Snapshot snapshot,PlacementOffer offer,Device target) =>
        offer.AutoRun && target.Id == offer.Alternative && target.Id != offer.Original
        && snapshot.Candidate(offer,target.Id) == target && !target.Shared
        && snapshot.Account is { Id.Length: > 0 } account && target.AccountId == account.Id;

    public bool ReceivesApproved(Snapshot snapshot) =>
        Session.DeviceId == snapshot.Self && snapshot.Account is { Id.Length: > 0 } account
        && account.Id == Session.AutoRunAccount && snapshot.ThisPC.AccountId == account.Id;

    public void SetAutoRun(Snapshot snapshot,bool enabled,Action<Session> save) {
        if (Session.DeviceId != snapshot.Self || snapshot.Account is not { Id.Length: > 0 } account
            || snapshot.ThisPC.AccountId != account.Id)
            throw new UserError("Refresh this PC’s account and try again.");
        var updated = Session with { AutoRunAccount = enabled ? account.Id : null };
        save(updated);
        Session = updated;
        Resources.RequestRefresh();
    }

    // The account ID comes from the coordinator. A browser sender may be absent
    // from the device picker, but its account must still be present on the job.
    public bool EligibleApproval(Snapshot snapshot,Job job,long now) {
        if ((!job.AccountRun && !ReceivesApproved(snapshot)) || Session.DeviceId != snapshot.Self
            || snapshot.Account is not { Id.Length: > 0 } account || snapshot.ThisPC.Shared
            || snapshot.ThisPC.AccountId != account.Id || job.Target != Session.DeviceId || job.Status != "pending"
            || job.ApprovedUntil is not > 0 || job.ApprovedUntil <= now || job.ApprovedUntil > now + 90000
            || job.FromAccountId != account.Id || string.IsNullOrWhiteSpace(job.From)
            || !Guid.TryParseExact(job.Id,"D",out _) || !snapshot.ThisPC.Capabilities.Contains(job.Action)
            || string.IsNullOrWhiteSpace(job.Value) || job.Value.Length > 1800) return false;
        var source = snapshot.Devices.FirstOrDefault(d => d.Id == job.From);
        if (source != null && (source.Shared || source.AccountId != account.Id)) return false;
        if (Regex.IsMatch(job.Value,@"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]")) return false;
        return job.Action switch {
            "note" => true,
            "maps" or "clipboard" => job.AccountRun,
            "window" => job.AccountRun && job.Value is "left" or "right" or "center" or "maximize",
            "launch" => job.AccountRun && job.Value is "Notepad" or "Calculator" or "Paint" or "Explorer" or "Edge" or "Settings",
            "open_url" => job.AccountRun && job.Value.StartsWith("https://",StringComparison.OrdinalIgnoreCase)
                && !Regex.IsMatch(job.Value,@"[\\\s]") && Uri.TryCreate(job.Value,UriKind.Absolute,out var url)
                && url.Scheme == Uri.UriSchemeHttps && url.Host.Length > 0 && url.UserInfo.Length == 0,
            "timer" => int.TryParse(job.Value, NumberStyles.None,CultureInfo.InvariantCulture,out var seconds)
                && seconds is >= 1 and <= 86400,
            _ => false
        };
    }

    public async Task<Job?> RunApproved(Snapshot snapshot,Func<Job,string> perform,Action<Session> save) {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var job = snapshot.Jobs.FirstOrDefault(j => EligibleApproval(snapshot,j,now)
            && Session.AutoAttempts?.ContainsKey(j.Id) != true);
        if (job == null) return null;

        // Record intent before claiming. Even if the response is lost or the app
        // restarts, a failed attempt must return to manual review.
        var attempts = (Session.AutoAttempts ?? []).Where(pair => pair.Value > now)
            .ToDictionary(StringComparer.OrdinalIgnoreCase);
        attempts[job.Id] = job.ApprovedUntil!.Value;
        var updated = Session with { AutoAttempts = attempts };
        Session = updated;
        save(updated);
        return await Approve(job,claimed => {
            if (claimed.AccountRun != job.AccountRun || claimed.ApprovedUntil != job.ApprovedUntil || claimed.FromAccountId != job.FromAccountId
                || !EligibleApproval(snapshot,job,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()))
                throw new UserError("Approval changed or expired. No action was taken.");
            return perform(claimed);
        });
    }
}
