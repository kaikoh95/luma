namespace Luma;

// One opt-in per approved local window. The helper's UI thread owns both
// calls, so a worker, remote command or second share cannot renew the lease.
sealed class ScreenPower(Func<uint,uint> setThreadState) : IDisposable {
    const uint Continuous=0x80000000;
    const uint SystemRequired=0x00000001;
    const uint DisplayRequired=0x00000002;
    const uint Requirements=SystemRequired|DisplayRequired;
    uint restore;
    bool decided,closed;

    public bool Active => restore!=0;

    public void Begin(bool localChoice) {
        if(closed || decided) return;
        decided=true;
        if(!localChoice) return;
        uint previous=setThreadState(Continuous|Requirements);
        // A zero result is a failed request. Never claim the screen will
        // stay available or change power policy to compensate.
        if(previous!=0) restore=Continuous|(previous&Requirements);
    }

    public void Dispose() {
        closed=true;
        if(!Active) return;
        uint flags=restore;
        restore=0;
        setThreadState(flags);
    }
}
