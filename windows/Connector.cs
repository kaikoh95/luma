using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Channels;
using Microsoft.Win32.SafeHandles;

namespace Luma;

// The door for agents on Windows. Node cannot give a pipe an owner or see who connects, so this app holds both
// pipes: luma-door for agents and luma-hub for the hub it started. For each agent it takes the hub's waiting
// connection, writes the secret and one line that says who the agent is, and then hands bytes on in both ways.
[SupportedOSPlatform("windows")]
sealed class Connector : IDisposable {
    public const int MaxLine = 256 * 1024, MaxPeerLine = 16 * 1024, Agents = 16, Links = 32;

    const uint PIPE_ACCESS_DUPLEX = 0x3, FILE_FLAG_OVERLAPPED = 0x40000000, FILE_FLAG_FIRST_PIPE_INSTANCE = 0x80000,
        PIPE_REJECT_REMOTE_CLIENTS = 0x8, PIPE_UNLIMITED_INSTANCES = 255,
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TOKEN_QUERY = 0x8;
    const int ERROR_INVALID_PARAMETER = 87;
    static readonly Regex Door = new(@"^\\\\\.\\pipe\\luma-door-[0-9a-f]{32}$", RegexOptions.CultureInvariant);

    /// The name for agents, which the hub writes into the route file.
    public string DoorName { get; }
    /// The name and the secret that go to the hub in its start line, as pipe:{name, secret}. The secret is
    /// written to the hub as the first line of each connection in exactly this text.
    public string HubName { get; }
    public string Secret { get; }

    readonly CancellationTokenSource stop = new();
    readonly Channel<NamedPipeServerStream> hubs = Channel.CreateBounded<NamedPipeServerStream>(1);
    SafePipeHandle? door, hub;
    int open;

    Connector(string doorName, SafePipeHandle door, string hubName, SafePipeHandle hub) {
        DoorName = doorName;
        HubName = hubName;
        this.door = door;
        this.hub = hub;
        Secret = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
    }

    static string Name(string kind) =>
        @"\\.\pipe\luma-" + kind + "-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));

    /// Both pipes under new names. null where a name is taken: then there is no door.
    public static Connector? Open() {
        string doorName = Name("door"), hubName = Name("hub");
        var door = Instance(doorName, true);
        var hub = door == null ? null : Instance(hubName, true);
        if (door == null || hub == null) {
            door?.Dispose();
            return null;
        }
        return new Connector(doorName, door, hubName, hub);
    }

    /// One instance of a pipe for the present user alone, which no remote client reaches. The descriptor is the
    /// one of PipeOptions.CurrentUserOnly: the owner of the token owns it and the user has every right. With
    /// first, a name that any program holds already makes this fail, so nobody stands on the name before us.
    internal static SafePipeHandle? Instance(string name, bool first) {
        using var me = WindowsIdentity.GetCurrent();
        if (me.Owner == null || me.User == null) return null;
        string rights = $"O:{me.Owner.Value}D:P(A;;GA;;;{me.User.Value})";
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(rights, 1, out IntPtr descriptor, out _)) return null;
        try {
            var attributes = new SecurityAttributes {
                Length = Marshal.SizeOf<SecurityAttributes>(), Descriptor = descriptor, Inherit = 0
            };
            IntPtr handle = CreateNamedPipeW(name,
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
                PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES, 65536, 65536, 0, ref attributes);
            return handle == IntPtr.Zero || handle == new IntPtr(-1) ? null : new SafePipeHandle(handle, true);
        } finally {
            LocalFree(descriptor);
        }
    }

    /// Serves until Dispose. hubPid is the Node that this app started: no other program gets the secret or an agent.
    public Task Run(int hubPid) {
        var first = (Door: door!, Hub: hub!);
        door = hub = null;
        return Task.WhenAll(
            Accept(HubName, first.Hub, async pipe => {
                if (ClientPid(pipe) != (uint)hubPid) {
                    pipe.Dispose();
                    return;
                }
                try { await hubs.Writer.WriteAsync(pipe, stop.Token); }
                catch (Exception e) when (e is OperationCanceledException or ChannelClosedException) { pipe.Dispose(); }
            }),
            Accept(DoorName, first.Door, pipe => {
                _ = Serve(pipe);
                return Task.CompletedTask;
            }));
    }

    async Task Accept(string name, SafePipeHandle handle, Func<NamedPipeServerStream, Task> each) {
        SafePipeHandle? waiting = handle;
        try {
            while (waiting != null && !stop.IsCancellationRequested) {
                var pipe = new NamedPipeServerStream(PipeDirection.InOut, true, false, waiting);
                waiting = null;
                bool came = true;
                try { await pipe.WaitForConnectionAsync(stop.Token); }
                catch (IOException) { came = false; } // A client that came and went.
                catch (Exception e) when (e is OperationCanceledException or ObjectDisposedException) {
                    pipe.Dispose();
                    return;
                }
                // The next instance is made before this one can close, so the name is never free for another program.
                waiting = Instance(name, false);
                if (came && waiting != null) await each(pipe);
                else pipe.Dispose();
            }
        } finally {
            waiting?.Dispose();
        }
    }

    async Task Serve(NamedPipeServerStream agent) {
        try {
            using (agent) {
                if (Interlocked.Increment(ref open) > Agents) return;
                string? line = PeerLine(ClientPid(agent));
                if (line == null) return;
                using var wait = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
                wait.CancelAfter(2000);
                using var hub = await hubs.Reader.ReadAsync(wait.Token);
                await hub.WriteAsync(Encoding.UTF8.GetBytes(Secret + "\n" + line + "\n"), stop.Token);
                // Leaving this block closes both ends together.
                await Pump(agent, agent, hub, stop.Token);
            }
        } catch (Exception e) when (e is IOException or OperationCanceledException or ObjectDisposedException
            or ChannelClosedException) {
        } finally {
            Interlocked.Decrement(ref open);
        }
    }

    /// Hands bytes on in both ways until one way ends. The caller then closes both ends.
    internal static async Task Pump(Stream read, Stream write, Stream pipe, CancellationToken token) {
        using var both = CancellationTokenSource.CreateLinkedTokenSource(token);
        try { await await Task.WhenAny(Copy(read, pipe, both.Token), Copy(pipe, write, both.Token)); }
        finally { both.Cancel(); }
    }

    /// Ends at the end of from, and at a line of more than 256 KiB.
    internal static async Task Copy(Stream from, Stream to, CancellationToken token) {
        var buffer = new byte[65536];
        int line = 0;
        while (true) {
            int count = await from.ReadAsync(buffer, token);
            if (count == 0) return;
            for (int at = 0; at < count; at++) {
                if (buffer[at] == 10) line = 0;
                else if (++line > MaxLine) return;
            }
            await to.WriteAsync(buffer.AsMemory(0, count), token);
            await to.FlushAsync(token);
        }
    }

    // The peer line.

    internal enum Found { Yes, Gone, Hidden }
    internal readonly record struct Seen(uint Pid, string Path, long Began, uint Parent);

    /// The chain from a process up through its parents. whole is true where it was followed to its end: no parent
    /// is left, or the parent began after the child, which is another program under a reused PID and no parent.
    internal static (List<Seen> Chain, bool Whole) Follow(uint pid, Func<uint, (Found, Seen)> look) {
        var chain = new List<Seen>();
        var (found, first) = look(pid);
        if (found != Found.Yes) return (chain, false);
        chain.Add(first);
        while (chain.Count < Links) {
            var child = chain[^1];
            if (child.Parent == 0) return (chain, true);
            var (state, parent) = look(child.Parent);
            if (state == Found.Gone || (state == Found.Yes && parent.Began > child.Began)) return (chain, true);
            if (state == Found.Hidden || chain.Any(one => one.Pid == parent.Pid)) return (chain, false);
            chain.Add(parent);
        }
        return (chain, false);
    }

    /// {v:1, peer:{pid, uid, path, chain:[{pid, path}], whole}} in at most 16 KiB. A chain that is too long loses
    /// its far end and is then not whole.
    internal static string? Line(string uid, List<Seen> chain, bool whole) {
        chain = [.. chain];
        while (chain.Count > 0) {
            string line = JsonSerializer.Serialize(new {
                v = 1,
                peer = new {
                    pid = chain[0].Pid, uid, path = chain[0].Path,
                    chain = chain.Select(one => new { pid = one.Pid, path = one.Path }).ToArray(), whole
                }
            });
            if (Encoding.UTF8.GetByteCount(line) <= MaxPeerLine) return line;
            chain.RemoveAt(chain.Count - 1);
            whole = false;
        }
        return null;
    }

    static string? PeerLine(uint pid) {
        using var me = WindowsIdentity.GetCurrent();
        string? uid = pid == 0 ? null : UserOf(pid);
        // The pipe admits the present user alone, and the line never says another.
        if (uid == null || uid != me.User?.Value) return null;
        var (chain, whole) = Follow(pid, Look);
        return Line(uid, chain, whole);
    }

    static uint ClientPid(PipeStream pipe) =>
        GetNamedPipeClientProcessId(pipe.SafePipeHandle, out uint pid) ? pid : 0;

    internal static (Found, Seen) Look(uint pid) {
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (process == IntPtr.Zero)
            return (Marshal.GetLastWin32Error() == ERROR_INVALID_PARAMETER ? Found.Gone : Found.Hidden, default);
        try {
            var basic = new Basic();
            if (!GetProcessTimes(process, out long began, out _, out _, out _) ||
                NtQueryInformationProcess(process, 0, ref basic, Marshal.SizeOf<Basic>(), out _) != 0)
                return (Found.Hidden, default);
            return (Found.Yes, new Seen(pid, PathOf(process), began, (uint)basic.Parent));
        } finally {
            CloseHandle(process);
        }
    }

    static string PathOf(IntPtr process) {
        var text = new char[32768];
        uint size = (uint)text.Length;
        return QueryFullProcessImageNameW(process, 0, text, ref size) ? new string(text, 0, (int)size) : "";
    }

    static string? UserOf(uint pid) {
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (process == IntPtr.Zero) return null;
        try {
            if (!OpenProcessToken(process, TOKEN_QUERY, out IntPtr token)) return null;
            try {
                using var who = new WindowsIdentity(token);
                return who.User?.Value;
            } finally {
                CloseHandle(token);
            }
        } finally {
            CloseHandle(process);
        }
    }

    // The mode --connector-dial, which the launcher of an agent runs.

    /// Luma.exe --connector-dial <name>: connects to the pipe for agents, checks that its server is this very
    /// Luma.exe under the same user, and hands standard input and output on. 0 at the end, 1 where there is no door.
    public static async Task<int> Dial(string name, Stream? input = null, Stream? output = null) {
        // Only a pipe of this computer under the name that the hub gave: a remote name fails here.
        if (!Door.IsMatch(name)) return 1;
        try {
            using var pipe = new NamedPipeClientStream(".", name[@"\\.\pipe\".Length..], PipeDirection.InOut,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            await pipe.ConnectAsync(2000);
            if (!ServerIsLuma(pipe)) return 1;
            using var from = input ?? Console.OpenStandardInput();
            using var to = output ?? Console.OpenStandardOutput();
            await Pump(from, to, pipe, CancellationToken.None);
            return 0;
        } catch (Exception e) when (e is IOException or TimeoutException or UnauthorizedAccessException
            or OperationCanceledException or ObjectDisposedException) {
            return 1;
        }
    }

    /// The server of the pipe runs from the path of this program and as the present user.
    static bool ServerIsLuma(PipeStream pipe) {
        using var me = WindowsIdentity.GetCurrent();
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out uint pid) || UserOf(pid) is not { } user ||
            user != me.User?.Value) return false;
        var (found, server) = Look(pid);
        return found == Found.Yes && server.Path.Length > 0 &&
            string.Equals(server.Path, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase);
    }

    public void Dispose() {
        stop.Cancel();
        hubs.Writer.TryComplete();
        while (hubs.Reader.TryRead(out var waiting)) waiting.Dispose();
        door?.Dispose();
        hub?.Dispose();
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes {
        public int Length;
        public IntPtr Descriptor;
        public int Inherit;
    }

    // PROCESS_BASIC_INFORMATION
    [StructLayout(LayoutKind.Sequential)]
    struct Basic {
        public IntPtr Exit, Peb, Affinity, Priority;
        public UIntPtr Pid, Parent;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateNamedPipeW(string name, uint open, uint mode, uint instances, uint outSize,
        uint inSize, uint timeout, ref SecurityAttributes attributes);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string text, uint revision,
        out IntPtr descriptor, out uint size);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long began, out long ended, out long kernel, out long user);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, [Out] char[] path, ref uint size);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int kind, ref Basic basic, int size, out int used);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
}
