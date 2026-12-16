using System.Text.Json;

namespace Luma;

// The review is ephemeral. Only the human's follow-up and references to the
// original chat, turn and machine can be sent back. A review is used once.
sealed record RecoveryRoute(string Self,Guid Chat,Guid Turn,string Target,string Machine,string Platform,
    string? Account,bool Shared,string Capabilities,AgentService Service) {
    public override string ToString() => "Agent destination";
}

sealed class Continuation(RecoveryRoute route,string? goal) {
    public RecoveryRoute Route { get; } = route;
    public string? Goal { get; } = goal;
    int used;
    public bool Take() => Interlocked.Exchange(ref used,1)==0;
}

sealed partial class Hub {
    static UserError WorkChanged() => new("This task or its permissions changed. Review the latest result.");

    bool CurrentOwnerTurn(Snapshot state,ChatTurn selected,out ChatTurn current) {
        current = state.Latest(ChatId)!;
        return state.CanUseAgent && state.Self==Session.DeviceId &&
            state.Devices.Any(d=>d.Id==state.Self && !d.Shared && d.AccountId=="owner") &&
            current?.Agent!=null && selected.Agent!=null && selected.ChatId==ChatId &&
            selected.TurnId==current.TurnId && selected.OriginalTarget==current.OriginalTarget &&
            (current.Self==null || current.Self==state.Self) && (selected.Self==null || selected.Self==state.Self);
    }

    public bool CanPause(Snapshot state,ChatTurn selected,PauseWindow? watch = null) {
        if (!CurrentOwnerTurn(state,selected,out var current) || !selected.Working || !current.Working) return false;
        // A newer authenticated watch may report a short checkpoint between
        // normal polls. The server still decides atomically at Pause time.
        if (watch is {} live && live.Key==current.ReceiptKey() && current.Agent!.Serial is long serial && live.Serial>serial)
            return live.Available;
        return selected.Agent is { CanPause:true,Pending:null } && current.Agent is { CanPause:true,Pending:null };
    }

    public async Task<TurnStatus> PauseTurn(Snapshot state,ChatTurn selected,PauseWindow? watch = null) {
        if (!CanPause(state,selected,watch)) throw WorkChanged();
        var response = await Call<TurnStatus>("/v1/sessions",new { op="pause",selected.ChatId,selected.TurnId });
        VerifyTurn(response.Session,selected.ChatId,selected.TurnId);
        if (!response.Session.Paused || response.Session.OriginalTarget!=selected.OriginalTarget)
            throw new UserError("Pause was not confirmed. Check the latest result.");
        return response;
    }

    RecoveryRoute? Route(Snapshot state,ChatTurn selected) {
        if (!CurrentOwnerTurn(state,selected,out var current) || !selected.Resumable || !current.Resumable ||
            current.State!=selected.State || current.Agent!.Provider!=selected.Agent!.Provider) return null;
        // Never use Snapshot.Target here. Falling back to this PC would move the task.
        var device = state.Targets.FirstOrDefault(d=>d.Id==current.OriginalTarget);
        if (device==null || !device.Online || state.Agent!.RunRevision is { Length:0 or >512 }) return null;
        return new(state.Self,ChatId,current.TurnId,device.Id,device.Label,device.Platform,
            device.AccountId,device.Shared,string.Join(',',device.Capabilities.Order(StringComparer.Ordinal)),state.Agent);
    }

    public bool CanContinue(Snapshot state,ChatTurn selected) => Route(state,selected)!=null;

    public async Task<Continuation> ReviewContinuation(Snapshot state,ChatTurn selected) {
        var route = Route(state,selected) ?? throw WorkChanged();
        // The original goal is available only on an authorized exact-turn
        // status. Keep it out of ChatTurn, session storage, stamps and logs.
        var result = await Call<JsonElement>("/v1/sessions",new { op="status",selected.ChatId,selected.TurnId });
        if (!result.TryGetProperty("session",out var raw)) throw WorkChanged();
        var turn = raw.Deserialize<ChatTurn>(JsonSerializerOptions.Web) ?? throw WorkChanged();
        VerifyTurn(turn,selected.ChatId,selected.TurnId);
        if (Route(state,turn)!=route) throw WorkChanged();
        string? goal = null;
        if (raw.GetProperty("agent").TryGetProperty("goal",out var value) && value.ValueKind!=JsonValueKind.Null) {
            if (value.ValueKind!=JsonValueKind.String || value.GetString() is not { Length:>0 and <=2000 } text ||
                text.Contains('\0')) throw WorkChanged();
            goal = text;
        }
        return new(route,goal);
    }

    public async Task<Proposal> ContinueTurn(Continuation review,string text) {
        var route = review.Route;
        if (string.IsNullOrWhiteSpace(text) || text.Length>2000 || text.Trim().Equals("Agent:",StringComparison.OrdinalIgnoreCase))
            throw new UserError("Enter a follow-up of up to 2,000 characters.");
        if (!review.Take() || route.Chat!=ChatId || route.Self!=Session.DeviceId) throw WorkChanged();
        // A dialog may stay open through a provider change or revocation.
        // Revalidate and send once. A timeout must never trigger a retry.
        var fresh = await State();
        if (fresh.Latest(ChatId) is not {} latest || Route(fresh,latest)!=route) throw WorkChanged();
        var turnId = Guid.NewGuid();
        var data = new Dictionary<string,object> {
            ["chatId"]=route.Chat,["turnId"]=turnId,["resumeTurnId"]=route.Turn,
            ["target"]=route.Target,["agent"]=true,["text"]=text,["background"]=true,["modelFirst"]=true
        };
        if (route.Service.RunRevision is {} revision) data["agentRevision"] = revision;
        var response = await Call<Proposal>("/v1/ask",data);
        VerifyTurn(response.Session,route.Chat,turnId);
        if (response.Session!.OriginalTarget!=route.Target) throw WorkChanged();
        return response;
    }
}
