using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Luma;

record Note(string Text, DateTimeOffset Created);

static class Vault {
    static readonly string DirectoryPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Luma");
    public static T? Read<T>(string name) {
        string file = Path.Combine(DirectoryPath, name);
        if (!File.Exists(file)) return default;
        byte[] clear = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
        try { return JsonSerializer.Deserialize<T>(clear); }
        finally { CryptographicOperations.ZeroMemory(clear); }
    }
    public static void Write<T>(string name, T value) {
        Directory.CreateDirectory(DirectoryPath);
        string path = Path.Combine(DirectoryPath, name);
        byte[] clear = JsonSerializer.SerializeToUtf8Bytes(value);
        try {
            File.WriteAllBytes(path + ".new", ProtectedData.Protect(clear, null, DataProtectionScope.CurrentUser));
            File.Move(path + ".new", path, true);
        } finally { CryptographicOperations.ZeroMemory(clear); }
    }
    public static void Forget() => File.Delete(Path.Combine(DirectoryPath, "session.bin"));
}

sealed class Desktop(Form form) {
    readonly List<System.Windows.Forms.Timer> timers = [];
    public int Timers => timers.Count;
    public string Execute(Job job) {
        var value = job.Value;
        if (string.IsNullOrWhiteSpace(value) || value.Length > 2048 || value.Contains('\0'))
            throw new UserError("Invalid action value.");
        switch (job.Action) {
            case "note":
                var notes = Vault.Read<List<Note>>("notes.bin") ?? [];
                notes.Insert(0, new Note(value, DateTimeOffset.Now));
                Vault.Write("notes.bin", notes);
                return "Saved to Luma Notes on this PC.";
            case "clipboard":
                Clipboard.SetText(value);
                return "Copied to this PC.";
            case "timer":
                if (!int.TryParse(value, out var seconds) || seconds is < 1 or > 86400)
                    throw new UserError("Choose a duration up to 24 hours.");
                var timer = new System.Windows.Forms.Timer { Interval = seconds * 1000 };
                timer.Tick += (_, _) => {
                    timer.Stop();
                    timers.Remove(timer);
                    timer.Dispose();
                    System.Media.SystemSounds.Asterisk.Play();
                    MessageBox.Show(form, "Your timer has finished.", "Luma", MessageBoxButtons.OK, MessageBoxIcon.Information);
                };
                timers.Add(timer);
                timer.Start();
                return "Timer started. Keep Luma open.";
            case "open_url":
                if (value.Any(char.IsWhiteSpace) || value.Contains('\\') ||
                    !Uri.TryCreate(value, UriKind.Absolute, out var link) || link.Scheme != "https" ||
                    link.Host.Length == 0 || link.UserInfo != "")
                    throw new UserError("Only complete HTTPS links without credentials are supported.");
                Shell(link.AbsoluteUri);
                return "Sent the link to your browser.";
            case "maps":
                Shell("https://www.bing.com/maps?q=" + Uri.EscapeDataString(value));
                return "Sent the search to Bing Maps.";
            case "launch":
                Launch(value);
                return $"Asked Windows to open {value}.";
            case "window":
                return Arrange(form.Handle, value);
            default: throw new UserError("Unsupported Windows action.");
        }
    }

    static void Shell(string address) => Process.Start(new ProcessStartInfo(address) { UseShellExecute = true })?.Dispose();
    static void Launch(string name) {
        string file = name switch {
            "Notepad" => Path.Combine(Environment.SystemDirectory, "notepad.exe"),
            "Calculator" => Path.Combine(Environment.SystemDirectory, "calc.exe"),
            "Paint" => Path.Combine(Environment.SystemDirectory, "mspaint.exe"),
            "Explorer" => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"),
            "Edge" => "microsoft-edge:",
            "Settings" => "ms-settings:",
            _ => throw new UserError("Unsupported Windows application.")
        };
        Shell(file);
    }

    [DllImport("user32.dll")] static extern nint GetWindow(nint handle, uint command);
    [DllImport("user32.dll")] static extern nint GetShellWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint handle);
    [DllImport("user32.dll")] static extern bool IsIconic(nint handle);
    [DllImport("user32.dll")] static extern bool IsZoomed(nint handle);
    [DllImport("user32.dll")] static extern bool ShowWindow(nint handle, int command);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint handle, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(nint handle, out Bounds bounds);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowTextLength(nint handle);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint handle, nint after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern nint GetClipboardOwner();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(nint hwnd, uint property, out int value, int size);
    [StructLayout(LayoutKind.Sequential)] struct Bounds { public int Left, Top, Right, Bottom; }

    static string Arrange(nint owner, string placement) {
        if (placement is not ("left" or "right" or "maximize" or "center"))
            throw new UserError("Choose left, right, center or maximize.");
        var current = owner;
        HashSet<nint> visited = [];
        while ((current = GetWindow(current, 2)) != 0 && visited.Add(current)) {
            if (current == GetShellWindow() || !IsWindowVisible(current) || IsIconic(current) || GetWindow(current, 4) != 0
                || GetWindowTextLength(current) == 0 || !GetWindowRect(current, out var size)
                || size.Right - size.Left < 100 || size.Bottom - size.Top < 60) continue;
            GetWindowThreadProcessId(current, out var pid);
            if (pid == Environment.ProcessId || pid == 0) continue;
            if (DwmGetWindowAttribute(current, 14, out int cloaked, 4) == 0 && cloaked != 0) continue;
            using var process = Process.GetProcessById((int)pid);
            if (process.ProcessName is "ShellExperienceHost" or "SearchHost" or "StartMenuExperienceHost") continue;
            if (placement == "maximize") {
                ShowWindow(current, 3);
                if (!IsZoomed(current)) throw new UserError("This window cannot be maximized.");
            } else {
                if (IsZoomed(current)) ShowWindow(current, 9);
                if (!GetWindowRect(current, out size)) throw new UserError("Window is unavailable.");
                var area = Screen.FromHandle(current).WorkingArea;
                var target = area;
                switch (placement) {
                    case "left": target.Width = area.Width / 2; break;
                    case "right": target.X += area.Width / 2; target.Width -= area.Width / 2; break;
                    case "center":
                        target.Width = Math.Min(area.Width, size.Right - size.Left);
                        target.Height = Math.Min(area.Height, size.Bottom - size.Top);
                        target.X += (area.Width - target.Width) / 2;
                        target.Y += (area.Height - target.Height) / 2;
                        break;
                }
                if (!SetWindowPos(current, 0, target.X, target.Y, target.Width, target.Height, 0x0014))
                    throw new UserError("Windows denied this move. Try a regular app window behind Luma.");
            }
            return $"Requested {placement} placement for {process.ProcessName}.";
        }
        throw new UserError("Open a regular app window behind Luma first.");
    }

    public static bool CaptureAllowed(bool explorerOnly=false,bool requireOwner=false) {
        var data = Clipboard.GetDataObject();
        if (data==null || data.GetFormats(false).Any(format => Regex.IsMatch(format,
            @"(?i)ExcludeClipboardContentFromMonitorProcessing|CanIncludeInClipboardHistory|CanUploadToCloudClipboard|password|keepass|bitwarden|private|confidential|transient|concealed"))) return false;
        var source = GetClipboardOwner();
        if (source == 0) return !explorerOnly && !requireOwner;
        GetWindowThreadProcessId(source, out var owner);
        if (owner == Environment.ProcessId) return false;
        using var process = Process.GetProcessById((int)owner);
        if (explorerOnly) return string.Equals(process.MainModule?.FileName,
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe"), StringComparison.OrdinalIgnoreCase);
        return !Regex.IsMatch(process.ProcessName, "(?i)password|bitwarden|keepass|dashlane|lastpass|keeper|protonpass");
    }

    public static string? CopyCandidate(bool automatic=false) {
        var data=Clipboard.GetDataObject();
        if (data==null || !data.GetDataPresent(DataFormats.UnicodeText,false) ||
            Clipboard.ContainsFileDropList() || !CaptureAllowed(requireOwner:automatic)) return null;
        var text = Clipboard.GetText(TextDataFormat.UnicodeText);
        return Privacy.Eligible(text) ? text : null;
    }
}
