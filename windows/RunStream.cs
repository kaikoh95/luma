using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Luma;

sealed record RunEvent(long Seq,string Kind,string Text,string State,string? Target = null);
readonly record struct PauseWindow((Guid Chat,Guid Turn) Key,long Serial,bool Available);
sealed record RunPacket(ChatTurn Session,RunEvent[] Events,
    [property:JsonRequired] long Cursor,[property:JsonRequired] bool Ended);

sealed partial class Hub {
    // Watch holds the connection for up to nine seconds on the coordinator.
    // Use the existing pairing and encryption, with its own cancellation token.
    public async Task<RunPacket> WatchTurn(Guid chatId,Guid turnId,long after,CancellationToken cancel) {
        static UserError Invalid() => new("Progress is unavailable. Check the latest result.",400);
        string self = Session.DeviceId;
        if (self.Length==0 || ChatId!=chatId || turnId==Guid.Empty || after<0) throw Invalid();
        var packet = await Call<RunPacket>("/v1/sessions",new { op="watch",chatId,turnId,after },cancel,17);
        cancel.ThrowIfCancellationRequested();
        var turn = packet.Session;
        VerifyTurn(turn,chatId,turnId);
        if (self!=Session.DeviceId || turn.Self!=null && turn.Self!=self ||
            turn.Agent?.Live!=true || turn.Agent.Serial!=packet.Cursor || packet.Cursor<0 ||
            packet.Ended==turn.Working || packet.Events is not { Length: <= 128 }) throw Invalid();
        long last = 0;
        foreach (var item in packet.Events) {
            if (item==null || item.Seq<=last || item.Seq>packet.Cursor ||
                item.Kind is not ("progress" or "tool" or "job" or "terminal") ||
                item.Text is not { Length: >0 and <=220 } || Regex.IsMatch(item.Text,@"\p{C}") ||
                string.IsNullOrEmpty(item.State)) throw Invalid();
            last = item.Seq;
        }
        return packet;
    }
}

// Only two public labels survive a read. No prompts, model output, raw step
// details, credentials or watch data enter the pairing or the saved receipt.
sealed record LiveStep(string Text,string? Previous,string Target,DateTimeOffset? StartedAt,long? StepCount) {
    public static string Elapsed(DateTimeOffset? started,DateTimeOffset now) {
        if (!started.HasValue) return "";
        var minutes = (long)(now-started.Value).TotalMinutes;
        if (minutes<1) return "Under 1 min";
        if (minutes<60) return $"{minutes:N0} min";
        return $"{minutes/60:N0} hr" + (minutes%60==0 ? "" : $" {minutes%60:N0} min");
    }
}

// Follow and Stop run on the form's UI context. Never hold the ordinary state
// reader, mutate a turn, or replay a user request from this loop.
sealed class RunStream(Action<bool> changed) {
    sealed class Reader(Hub hub,Snapshot state,ChatTurn turn) {
        public readonly Hub Hub = hub;
        public readonly string Self = state.Self, Account = state.Account!.Id;
        public readonly (Guid Chat,Guid Turn) Key = turn.ReceiptKey();
        public readonly HashSet<string> Devices = state.Devices.Select(d=>d.Id).ToHashSet();
        public readonly CancellationTokenSource Cancel = new();
        public long Cursor, Floor = turn.Agent!.Serial!.Value;
        public LiveStep? Step;
        public PauseWindow? Pause;
    }
    Reader? active;
    public LiveStep? Current => active is {} reader && reader.Cursor>=reader.Floor ? reader.Step : null;
    public PauseWindow? Checkpoint => active?.Pause;

    public void Stop() {
        var old = active;
        active = null;
        old?.Cancel.Cancel();
        old?.Cancel.Dispose();
    }

    public void Follow(Hub? hub,Snapshot? state,ChatTurn? turn,bool foreground) {
        if (!foreground || hub==null || state?.Account?.Id!="owner" || state.Self!=hub.Session.DeviceId ||
            !state.Devices.Any(d=>d.Id==state.Self && !d.Shared && d.AccountId==state.Account.Id) ||
            turn is not { Working:true, Agent.Live:true } || turn.ChatId!=hub.ChatId ||
            turn.Self!=null && turn.Self!=state.Self || state.Agent?.Enabled!=true ||
            state.Latest(hub.ChatId) is not { Working:true, Agent.Live:true, Agent.Serial:>=0 } current ||
            current.TurnId!=turn.TurnId || current.Self!=null && current.Self!=state.Self ||
            !state.Devices.Any(d=>d.Id==current.Target)) {
            Stop();
            return;
        }
        if (active is {} prior && prior.Hub==hub && prior.Self==state.Self && prior.Account==state.Account.Id &&
            prior.Key==current.ReceiptKey() && prior.Devices.SetEquals(state.Devices.Select(d=>d.Id))) {
            prior.Floor = Math.Max(prior.Floor,current.Agent.Serial.Value);
            return;
        }
        Stop();
        active = new Reader(hub,state,current);
        _ = Read(active);
    }

    async Task Read(Reader reader) {
        var cancel = reader.Cancel.Token;
        bool Valid() => active==reader && !cancel.IsCancellationRequested &&
            reader.Hub.Session.DeviceId==reader.Self && reader.Hub.ChatId==reader.Key.Chat;
        int failures = 0;
        try {
            while (Valid()) {
                long start = Environment.TickCount64;
                int backoff = 0;
                try {
                    var packet = await reader.Hub.WatchTurn(reader.Key.Chat,reader.Key.Turn,reader.Cursor,cancel);
                    if (!Valid()) return;
                    failures = 0;
                    if (packet.Cursor>=reader.Floor && (packet.Ended || packet.Cursor>reader.Cursor)) {
                        reader.Pause = new(reader.Key,packet.Cursor,!packet.Ended &&
                            packet.Session.Agent is { CanPause:true,Pending:null });
                        if (packet.Ended) {
                            reader.Step=null;
                            changed(true); // State and status own the final receipt.
                            return;
                        }
                        foreach (var item in packet.Events) {
                            if (item.Seq<=reader.Cursor) continue;
                            var target = item.Target ?? packet.Session.Target;
                            if (!reader.Devices.Contains(target)) throw new UserError("Device unavailable.",403);
                            var previous = reader.Step;
                            reader.Step = new(item.Text,item.Text==previous?.Text ? previous.Previous : previous?.Text,
                                target,packet.Session.Agent?.StartedAt,packet.Session.Agent?.StepCount);
                        }
                        reader.Floor = reader.Cursor = packet.Cursor;
                        changed(false);
                    }
                } catch (Exception e) {
                    if (!Valid()) return;
                    if (e is Revoked or UserError { Status:400 or 401 or 403 or 404 or 405 or 410 or 501 }) {
                        reader.Step = null;
                        reader.Pause = null;
                        changed(false); // Ordinary state sync owns revocation and older coordinators.
                        return;
                    }
                    backoff = e is UserError { Status:429 } ? 15000 : Math.Min(12000,500<<Math.Min(failures++,5));
                }
                int wait = (int)Math.Max(backoff,250-(Environment.TickCount64-start));
                if (wait>0) await Task.Delay(wait,cancel);
            }
        } catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
    }
}
