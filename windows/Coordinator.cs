using System.Diagnostics;

namespace Luma;

static class Coordinator {
    // Only the fixed local launcher is accepted. No shell, PATH lookup, user input or invitation.
    public static ProcessStartInfo Launcher(string appFolder) {
        var root = Path.GetFullPath(Path.Combine(appFolder,"coordinator"));
        var runtime = Path.Combine(root,"node.exe");
        if (!File.Exists(runtime) || !File.Exists(Path.Combine(root,"hub","server.js")))
            throw new UserError("Extract the complete Windows package with its coordinator folder next to Luma.exe.");
        var launch = new ProcessStartInfo(runtime) {
            WorkingDirectory = root,
            UseShellExecute = false,
            CreateNoWindow = true,
            ArgumentList = { "--no-maglev-osr", "--disable-sigusr1", "hub/server.js", "--open" }
        };
        // The bundled coordinator uses its own modules and launch settings.
        launch.Environment.Remove("NODE_PATH");
        launch.Environment.Remove("NODE_OPTIONS");
        return launch;
    }

    public static async Task Open() {
        using var child = Process.Start(Launcher(AppContext.BaseDirectory))
            ?? throw new UserError("Windows could not start the coordinator.");
        // With an existing coordinator the launcher exits after opening its private dashboard.
        await Task.Delay(1300);
        if (child.HasExited && child.ExitCode != 0)
            throw new UserError("The coordinator didn’t start. Check the extracted package and try again.");
    }
}
