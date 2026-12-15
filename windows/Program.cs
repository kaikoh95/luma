namespace Luma;

static class Program {
    // Named events carry a single known destination, never a command line or an invitation.
    static readonly NamedWaitHandleOptions Scope = new() { CurrentUserOnly=true, CurrentSessionOnly=true };
    static string Signal(ScreenPage page) => "Luma.Companion.Screen." + page;

    [STAThread]
    static void Main(string[] args) {
        if (args is ["--assist"]) {
            ScreenShare.Run();
            return;
        }
        var page = ScreenLinks.Parse(args);
        if (args.Length > 0 && (page == null || LinkRegistration.State() != LinkState.Enabled)) return;
        using var singleton = new Mutex(true, @"Local\Luma.Companion.Desktop", out var created);
        if (!created) {
            if (page != null) {
                try {
                    if (EventWaitHandle.TryOpenExisting(Signal(page.Value), Scope, out var signal)) {
                        using (signal) signal.Set();
                        return;
                    }
                } catch (UnauthorizedAccessException) { }
            }
            MessageBox.Show("Luma is already open. Find it on your taskbar.", "Luma");
            return;
        }
        ApplicationConfiguration.Initialize();
        using var window = new MainWindow(page);
        var signals = new List<(EventWaitHandle Signal, RegisteredWaitHandle Listener)>();
        window.Shown += (_,_) => {
            foreach (var destination in Enum.GetValues<ScreenPage>()) {
                try {
                    var signal = new EventWaitHandle(false, EventResetMode.AutoReset, Signal(destination), Scope);
                    var listener = ThreadPool.RegisterWaitForSingleObject(signal, (_,_) => {
                        try {
                            window.BeginInvoke(() => {
                                if (!window.IsDisposed && LinkRegistration.State() == LinkState.Enabled)
                                    window.OpenScreen(destination);
                            });
                        } catch (InvalidOperationException) { } // Window closed during activation.
                    }, null, Timeout.Infinite, false);
                    signals.Add((signal, listener));
                } catch (Exception e) when (e is UnauthorizedAccessException or IOException or WaitHandleCannotBeOpenedException) {
                    // The main window remains usable if Windows cannot establish warm activation.
                }
            }
        };
        try { Application.Run(window); }
        finally {
            foreach (var entry in signals) {
                entry.Listener.Unregister(null);
                entry.Signal.Dispose();
            }
        }
    }
}
