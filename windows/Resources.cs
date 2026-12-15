using System.Runtime.InteropServices;
using System.Text.Json.Serialization;

namespace Luma;

// Never send process lists, drive names, file paths, hardware IDs or usernames.
record ResourceSample(
    int Cores,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] double? CpuPercent = null,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] long? MemoryTotalBytes = null,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] long? MemoryAvailableBytes = null,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] long? DiskTotalBytes = null,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] long? DiskAvailableBytes = null,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingDefault)] bool AutoRun = false);

readonly record struct CpuTicks(ulong Idle, ulong Kernel, ulong User) {
    public double? BusySince(CpuTicks? previous) {
        if (previous is not CpuTicks prior || Idle < prior.Idle || Kernel < prior.Kernel || User < prior.User)
            return null;
        // GetSystemTimes includes idle time in kernel time.
        double total = (double)(Kernel - prior.Kernel) + (User - prior.User);
        double idle = Idle - prior.Idle;
        return total > 0 && idle <= total ? Math.Round((total - idle) * 100 / total, 1) : null;
    }
}

sealed class WindowsResources {
    CpuTicks? previous;
    [StructLayout(LayoutKind.Sequential)]
    struct MemoryStatus {
        public uint Length, MemoryLoad;
        public ulong TotalPhysical, AvailablePhysical, TotalPageFile, AvailablePageFile,
            TotalVirtual, AvailableVirtual, AvailableExtendedVirtual;
    }

    [DllImport("kernel32.dll", ExactSpelling=true)]
    static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);

    [DllImport("kernel32.dll", ExactSpelling=true)]
    static extern bool GetSystemTimes(out ulong idle, out ulong kernel, out ulong user);

    public ResourceSample Read() {
        var sample = new ResourceSample(Environment.ProcessorCount);
        if (!OperatingSystem.IsWindows()) return sample;
        if (GetSystemTimes(out var idle,out var kernel,out var user)) {
            var now = new CpuTicks(idle,kernel,user);
            sample = sample with { CpuPercent = now.BusySince(previous) };
            previous = now;
        }
        var memory = new MemoryStatus { Length = (uint)Marshal.SizeOf<MemoryStatus>() };
        if (GlobalMemoryStatusEx(ref memory) && memory.TotalPhysical is > 0 and <= long.MaxValue
            && memory.AvailablePhysical <= memory.TotalPhysical)
            sample = sample with { MemoryTotalBytes=(long)memory.TotalPhysical, MemoryAvailableBytes=(long)memory.AvailablePhysical };
        try {
            if (Path.GetPathRoot(Environment.SystemDirectory) is string root && root.Length > 0) {
                var disk = new DriveInfo(root);
                if (disk.DriveType == DriveType.Fixed && disk.IsReady) {
                    var total = disk.TotalSize;
                    var available = disk.AvailableFreeSpace;
                    if (total > 0 && available >= 0 && available <= total)
                        sample = sample with { DiskTotalBytes=total, DiskAvailableBytes=available };
                }
            }
        } catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException) {
            // A disk without readable free-space data still contributes CPU and RAM.
        }
        return sample;
    }
}

// One instance per pairing. The regular dashboard poll schedules a background
// sample every three successful ~3 second polls, with no work during outages.
sealed class ResourceReporter(Func<ResourceSample> capture, Func<ResourceSample,Task> send) {
    long? last;
    bool sending;
    Task<ResourceSample?>? sampling;
    public void RequestRefresh() => last = null;

    // A slow volume or a missing counter must never hold up cloud requests.
    // Don't start another reader if an earlier sample is still blocked.
    public async Task<ResourceSample?> ForCloudState() {
        if (sampling is { IsCompleted:false }) return null;
        sampling = Task.Run(() => {
            try { return capture(); }
            catch (Exception) { return null; }
        });
        try { return await sampling.WaitAsync(TimeSpan.FromMilliseconds(350)); }
        catch (TimeoutException) { return null; }
    }
    public async Task ReportIfDue(long milliseconds) {
        if (sending || (last.HasValue && milliseconds-last.Value < 9000)) return;
        sending = true;
        last = milliseconds;
        try {
            var sample = await Task.Run(capture);
            await send(sample);
        } catch (Exception) {
            // Optional endpoint. A failed sample must never interfere with review or receipts.
        } finally { sending = false; }
    }
}

static class CloudPolling {
    public const int Active = 8000, Idle = 25000, IdleAfter = 60000;
    public static int Delay(Snapshot? state,bool foreground,long sinceActivity,long sinceCheck) {
        bool waiting = state?.Jobs.Any(j => j.Status is "pending" or "running") == true
            || state?.Goals?.Any(g => g.State is "active" or "running") == true || state?.Offers.Length > 0
            || state?.ChatSessions?.Any(t => t.Active) == true;
        int cadence = waiting || (foreground && sinceActivity < IdleAfter) ? Active : Idle;
        return (int)Math.Max(250,cadence - Math.Max(0,sinceCheck));
    }
}
