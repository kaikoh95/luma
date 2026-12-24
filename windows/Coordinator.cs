using System.Buffers.Text;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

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
        // With an existing coordinator the launcher exits after opening its private dashboard. One that does
        // not answer is given up after 1.8 s, so the wait is longer than that. A hub that started goes on.
        using var limit = new CancellationTokenSource(4000);
        try { await child.WaitForExitAsync(limit.Token); } catch (OperationCanceledException) { }
        // The launch channel ends with 1 where a Luma that holds the port does not answer on it.
        if (child.HasExited && child.ExitCode == 1)
            throw new UserError("Another Luma is still running, perhaps from before the update. "
                +"End it or restart the computer, then open Luma again.");
        if (child.HasExited && child.ExitCode != 0)
            throw new UserError("The coordinator didn’t start. Check the extracted package and try again.");
    }

    public sealed record Piped(Process Child,string Token,string Proof,string Instance);

    static string Secret() => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));

    // The second start, which nothing calls until the connector is turned on. Launcher and Open stay as they are.
    // The hub gets its start line on its input: the bearer, the proof, the instance, the pipe for agents and the
    // press door. The caller keeps Child.StandardInput open: its end closes that pipe and the press door and
    // nothing else, so the hub goes on when the window closes.
    public static Piped LauncherWithPipe(string appFolder,string pipeName,string pipeSecret) {
        var launch = Launcher(appFolder);
        launch.RedirectStandardInput = true;
        var started = new Piped(Process.Start(launch) ?? throw new UserError("Luma could not start its coordinator."),
            Secret(),Secret(),Guid.NewGuid().ToString("D"));
        try {
            // linkKey is always written, as null: without the field the hub ends with no start line.
            var line = JsonSerializer.SerializeToUtf8Bytes(new Dictionary<string,object?> {
                ["type"]="start", ["token"]=started.Token, ["proof"]=started.Proof, ["instance"]=started.Instance,
                ["linkKey"]=null, ["wrapKey"]=null,
                ["pipe"]=new Dictionary<string,object?> { ["name"]=pipeName, ["secret"]=pipeSecret }, ["press"]=true
            });
            var input = started.Child.StandardInput.BaseStream;
            input.Write(line);
            input.WriteByte((byte)'\n');
            input.Flush();
            return started;
        } catch {
            try { started.Child.Kill(); } catch (InvalidOperationException) { }
            started.Child.Dispose();
            throw;
        }
    }
}
