using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Text.RegularExpressions;

namespace Luma;

static class ClipboardFiles {
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Cache = Path.Combine(Local,"Luma","ClipCache");

    public static string DisplaySize(long size) => size switch {
        >= 1048576 => $"{size/1048576.0:0.##} MiB",
        >= 1024 => $"{size/1024.0:0.#} KiB",
        _ => $"{size} bytes"
    };

    static void RequireLocal(string path) {
        if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\") ||
            DriveInfo.GetDrives().All(d => d.DriveType != DriveType.Fixed ||
                !d.Name.Equals(Path.GetPathRoot(path),StringComparison.OrdinalIgnoreCase)))
            throw new UserError("Choose a local file on this PC.");
    }

    static void CheckDirectory(string directory) {
        for (var dir=new DirectoryInfo(directory);dir != null;dir=dir.Parent) {
            if ((dir.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new UserError("Choose a local folder without links.");
        }
    }

    static void CheckFile(string path) {
        RequireLocal(path);
        Media.SafeName(Path.GetFileName(path));
        CheckDirectory(Path.GetDirectoryName(path)!);
        var info = new FileInfo(path);
        if (!info.Exists || (info.Attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint |
            FileAttributes.Offline | FileAttributes.System | FileAttributes.Hidden))!=0)
            throw new UserError("Choose one regular file stored locally.");
        Media.Size(info.Length);
    }

    public static async Task<Attachment> Read(string path) {
        CheckFile(path);
        using var input = new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,81920,true);
        var bytes = new byte[Media.Size(input.Length)];
        await input.ReadExactlyAsync(bytes);
        return new(Media.SafeName(Path.GetFileName(path)),bytes);
    }

    public static async Task Write(string path,byte[] bytes) {
        RequireLocal(path);
        Media.SafeName(Path.GetFileName(path));
        CheckDirectory(Path.GetDirectoryName(path)!);
        Media.Size(bytes.LongLength);
        using var file = new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,81920,true);
        await file.WriteAsync(bytes);
    }

    public static async Task CopyFile(string name,byte[] bytes) {
        name = Media.SafeName(name);
        RequireLocal(Cache);
        Directory.CreateDirectory(Cache);
        CheckDirectory(Cache);
        var folder=Directory.CreateDirectory(Path.Combine(Cache,Guid.NewGuid().ToString("N")));
        var path = Path.Combine(folder.FullName,name);
        await Write(path,bytes);
        Clipboard.SetFileDropList(new StringCollection { path });
    }

    public static void Prune() {
        try {
            if (!Directory.Exists(Cache)) return;
            CheckDirectory(Cache);
            foreach (var dir in new DirectoryInfo(Cache).EnumerateDirectories()) {
                if (!Guid.TryParseExact(dir.Name,"N",out _) || dir.CreationTimeUtc>=DateTime.UtcNow.AddDays(-1)
                    || (dir.Attributes & FileAttributes.ReparsePoint)!=0) continue;
                // Only remove a single stale cache copy belonging to this application.
                var files=dir.EnumerateFiles().Take(2).ToArray();
                if (files.Length == 1 && (files[0].Attributes & FileAttributes.ReparsePoint)==0 &&
                    files[0].LastWriteTimeUtc < DateTime.UtcNow.AddDays(-1)) files[0].Delete();
                if (!dir.EnumerateFileSystemInfos().Any()) dir.Delete();
            }
        } catch (Exception error) when (error is IOException or UnauthorizedAccessException or UserError) { }
    }

    [DllImport("user32.dll")] static extern bool OpenClipboard(nint window);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern nint GetClipboardData(uint format);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("kernel32.dll")] static extern nuint GlobalSize(nint handle);
    [DllImport("kernel32.dll")] static extern nint GlobalLock(nint handle);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(nint handle);

    // Read only the standard DWORDs as bytes. Never deserialize arbitrary
    // clipboard objects. GlobalSize may include allocation padding.
    static int? Flag(string name) {
        uint format=RegisterClipboardFormat(name);
        if (format==0) return -1;
        if (!IsClipboardFormatAvailable(format)) return null;
        var handle=GetClipboardData(format);
        if (handle==0 || GlobalSize(handle)<4) return -1;
        var data=GlobalLock(handle);
        if (data==0) return -1;
        try { return Marshal.ReadInt32(data); }
        finally { GlobalUnlock(handle); }
    }

    public static bool Allowed(bool automatic,bool hasOwner) {
        if (!OpenClipboard(0)) throw new ExternalException();
        try {
            uint exclude=RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
            bool excluded=exclude==0 || IsClipboardFormatAvailable(exclude);
            return !excluded && ClipPrivacy.Allowed(excluded,Flag("CanIncludeInClipboardHistory"),
                Flag("CanUploadToCloudClipboard"),automatic,hasOwner);
        } finally { CloseClipboard(); }
    }

    static bool BoundedDib() {
        if (!OpenClipboard(0)) throw new ExternalException();
        try {
            var handle = GetClipboardData(8); // CF_DIB
            if (handle==0 || GlobalSize(handle) is < 40 or > 70_000_000) return false;
            var data = GlobalLock(handle);
            if (data==0) return false;
            try {
                int h=Marshal.ReadInt32(data,8);
                return Marshal.ReadInt32(data)>=40 && h!=int.MinValue &&
                    Media.Fits(Marshal.ReadInt32(data,4),Math.Abs(h));
            } finally { GlobalUnlock(handle); }
        } finally { CloseClipboard(); }
    }

    public static Attachment ImageOnClipboard(uint sequence) {
        if (!BoundedDib() || sequence!=Desktop.GetClipboardSequenceNumber())
            throw new UserError("Choose a smaller bitmap or share the original file.");
        using var bitmap = Clipboard.GetImage();
        if (bitmap==null || !Media.Fits(bitmap.Width,bitmap.Height) || sequence!=Desktop.GetClipboardSequenceNumber())
            throw new UserError("Choose a clipboard image up to 16 megapixels.");
        using var encoded = new MemoryStream();
        bitmap.Save(encoded,ImageFormat.Png);
        Media.Size(encoded.Length);
        return new($"Image {DateTime.Now:yyyy-MM-dd HHmmss}.png",encoded.ToArray());
    }

    public static Bitmap Decode(byte[] bytes) {
        var dimensions = Media.RasterSize(bytes) ?? throw new UserError("For this image type or size, use Copy file or Save.");
        using var source = new MemoryStream(bytes,false);
        using var image = Image.FromStream(source,false,true);
        if (image.Width != dimensions.Width || image.Height != dimensions.Height)
            throw new UserError("Unexpected image dimensions.");
        return new Bitmap(image);
    }

    public static bool AutoCandidate(string path) {
        if (!Desktop.CaptureAllowed(true)) return false;
        var profile=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string root=Path.GetFullPath(profile)+Path.DirectorySeparatorChar;
        if (!Path.GetFullPath(path).StartsWith(root,StringComparison.OrdinalIgnoreCase)) return false;
        var relative=Path.GetRelativePath(profile,path).Split(Path.DirectorySeparatorChar);
        if (relative.Length<2 || !new[]{"Documents","Pictures","Movies","Videos","Music","Desktop","Downloads"}
            .Contains(relative[0],StringComparer.OrdinalIgnoreCase)) return false;
        if (relative.Any(s=>s.StartsWith('.') || Regex.IsMatch(s,"(?i)password|secret|private|keychain|token"))) return false;
        return Media.Mime(path) is not ("application/octet-stream" or "text/plain");
    }
}
