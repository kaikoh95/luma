using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using System.Runtime.InteropServices;

namespace Luma;

enum LinkState { Off, Enabled, Other, Unavailable }

static class LinkRegistration {
    const string Classes = @"Software\Classes";
    const string Key = Classes + @"\luma";
    const string Selection = @"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\luma\UserChoice";
    const string Owner = "LumaOwner";
    const string Verb = @"shell\open\command";
    static string Executable => Environment.ProcessPath ?? throw new InvalidOperationException();

    public static LinkState State() {
        try {
            using var ours = Registry.CurrentUser.OpenSubKey(Key);
            if (ours != null) return Matches(ours) ? LinkState.Enabled : LinkState.Other;
            using var existing = Registry.ClassesRoot.OpenSubKey("luma");
            using var choice = Registry.CurrentUser.OpenSubKey(Selection);
            if (existing != null || choice != null) return LinkState.Other;
            _ = ScreenLinks.Command(Executable);
            return LinkState.Off;
        } catch { return LinkState.Unavailable; }
    }

    // Only the exact tree written by this executable may be removed.
    static bool Matches(RegistryKey root) {
        using var shell = root.OpenSubKey("shell");
        using var open = shell?.OpenSubKey("open");
        using var command = open?.OpenSubKey("command");
        return root.ValueCount == 3 && root.SubKeyCount == 1 &&
            shell is { ValueCount: 0, SubKeyCount: 1 } && open is { ValueCount: 0, SubKeyCount: 1 } &&
            command is { ValueCount: 1, SubKeyCount: 0 } &&
            ScreenLinks.Owns(Executable, root.GetValue(""), root.GetValue("URL Protocol"), root.GetValue(Owner),
                command.GetValue("", null, RegistryValueOptions.DoNotExpandEnvironmentNames));
    }

    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int RegCreateKeyExW(SafeRegistryHandle parent, string name, int reserved, string? keyClass,
        int options, int access, IntPtr security, out SafeRegistryHandle result, out int disposition);

    public static void SetEnabled(bool enable) {
        if (State() != (enable ? LinkState.Off : LinkState.Enabled)) return;
        using var classes = Registry.CurrentUser.OpenSubKey(Classes, writable: true) ?? throw new IOException();
        if (enable) {
            // Check REG_CREATED_NEW_KEY before writing, even when a second installer races us.
            const int readWrite = 0x2001f, created = 1;
            var result = RegCreateKeyExW(classes.Handle, "luma", 0, null, 0, readWrite, IntPtr.Zero,
                out var handle, out var disposition);
            using (handle) {
                if (result != 0 || disposition != created) throw new IOException();
                using var root = RegistryKey.FromHandle(handle);
                root.SetValue(Owner, ScreenLinks.Marker);
                root.SetValue("", ScreenLinks.Description);
                using var command = root.CreateSubKey(Verb);
                command.SetValue("", ScreenLinks.Command(Executable));
                root.SetValue("URL Protocol", "");
            }
        } else {
            using var current = classes.OpenSubKey("luma");
            if (current == null || !Matches(current)) return;
            classes.DeleteSubKeyTree("luma");
        }
    }
}
