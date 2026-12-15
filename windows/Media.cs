using System.Buffers.Binary;
using System.Buffers.Text;
using System.Security.Cryptography;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text;
using System.Text.RegularExpressions;

namespace Luma;

record UploadResult(bool Ok, Clip Clip);
record Attachment(string Name, byte[] Bytes);
record ClipCapture(string AccountId, bool Text, bool Media);
record ClipPage(Clip[] Clips, string? ClipCursor = null);
record ClipChunk(string Id,int? Offset,string Bytes);
record ClipAck(bool Ok);

static class ClipHistory {
    public static readonly int[] Choices = [7,30,90,0];
    public static string Duration(int days) => days == 0 ? "Unlimited" : $"{days} days";
    public static bool Shorter(int from,int to) => to != 0 && (from == 0 || to < from);
    public static bool Cursor(string? value) => value is { Length: > 0 and <= 512 } && !value.Any(char.IsControl);
    // A zero Windows sequence means the change number was unavailable.
    // Baseline again rather than reading whatever was there on startup.
    public static bool Changed(ref uint previous,uint current) {
        bool changed = previous != 0 && current != 0 && current != previous;
        previous = current;
        return changed;
    }
}

// The two optional Windows formats carry DWORDs. Zero forbids sharing or
// history, one permits it. An unreadable marker must never count as absent.
static class ClipPrivacy {
    public static bool Allowed(bool excluded,int? history,int? upload,bool automatic,bool hasOwner) =>
        !excluded && history is null or 1 && upload is null or 1 &&
        (!automatic || hasOwner || upload==1);

    public static bool PublicFormats(string[] formats) => formats.Length>0 &&
        !formats.Any(name=>Regex.IsMatch(name,
            @"(?i)ExcludeClipboardContentFromMonitorProcessing|password|keepass|bitwarden|private|confidential|transient|concealed"));
    public static bool PublicSource(string name) => !string.IsNullOrWhiteSpace(name) &&
        !Regex.IsMatch(name,"(?i)password|bitwarden|keepass|dashlane|lastpass|keeper|protonpass");
}

// A clipboard lock can cover more than one timer tick. Retry local reads
// only, never the network write. A new sequence supersedes any pending read.
sealed class ClipWatch {
    uint sequence;
    bool retry;
    int attempts;
    byte[]? last;
    bool lastMedia;
    long recorded;

    public void Reset(uint current) {
        sequence=current;
        retry=false;
        last=null;
    }

    public bool Begin(uint current) {
        if (ClipHistory.Changed(ref sequence,current)) attempts=0;
        else if (!retry || current==0) { retry=false; return false; }
        retry=false;
        attempts++;
        return true;
    }

    public bool Locked(uint current) => retry=current!=0 && sequence==current && attempts<4;

    // Some sync providers re-publish a copy under a new sequence or with
    // Windows line endings. Keep only a short-lived digest in this pairing.
    public bool NewText(string value,long now) =>
        Remember(Encoding.UTF8.GetBytes(value.ReplaceLineEndings("\n")),false,now);
    public bool NewMedia(byte[] bytes,long now) => Remember(bytes,true,now);

    bool Remember(byte[] bytes,bool media,long now) {
        var digest=SHA256.HashData(bytes);
        if (last!=null && lastMedia==media && now-recorded is >=0 and <30000 && last.AsSpan().SequenceEqual(digest))
            return false;
        last=digest;
        lastMedia=media;
        recorded=now;
        return true;
    }
}

static class Media {
    public const int MaxBytes = 32 * 1024 * 1024;
    public static int Size(long length) => length is >= 1 and <= MaxBytes
        ? (int)length : throw new UserError("Choose a non-empty file up to 32 MiB.");

    public static string SafeName(string name) {
        if (string.IsNullOrWhiteSpace(name) || name.Length > 180 || Encoding.UTF8.GetByteCount(name) > 240 || name != name.Trim()
            || name.EndsWith('.') || name.StartsWith('.') || Path.IsPathRooted(name)
            || name.IndexOfAny(['\\','/',':','*','?','"','<','>','|']) >= 0
            || Regex.IsMatch(name, @"[\p{Cc}\p{Cf}]|(?i)^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)"))
            throw new UserError("Choose a simple filename without folder names or special characters.");
        return name;
    }

    public static string Mime(string filename) => Path.GetExtension(filename).ToLowerInvariant() switch {
        ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg", ".gif" => "image/gif",
        ".bmp" => "image/bmp", ".webp" => "image/webp", ".heic" => "image/heic",
        ".mp4" => "video/mp4", ".mov" => "video/quicktime", ".webm" => "video/webm",
        ".mp3" => "audio/mpeg", ".m4a" => "audio/mp4", ".wav" => "audio/wav", ".ogg" => "audio/ogg",
        ".pdf" => "application/pdf", ".txt" => "text/plain", _ => "application/octet-stream"
    };

    public static bool Fits(int width,int height) => width is > 0 and <= 8192 && height is > 0 and <= 8192
        && (long)width * height <= 16_777_216;

    // Check image headers before handing anything to GDI+. Unknown or animated
    // formats stay available as files without being decoded for the clipboard.
    public static (int Width,int Height)? RasterSize(ReadOnlySpan<byte> data) {
        static (int,int)? Result(int width,int height) => Fits(width,height) ? (width,height) : null;
        if (data.Length < 24 || data.Length > MaxBytes) return null;
        if (data[..8].SequenceEqual(new byte[]{137,80,78,71,13,10,26,10})
            && data[12..16].SequenceEqual("IHDR"u8) && BinaryPrimitives.ReadInt32BigEndian(data[8..]) == 13)
            return Result(BinaryPrimitives.ReadInt32BigEndian(data[16..]), BinaryPrimitives.ReadInt32BigEndian(data[20..]));
        if (data.Length >= 54 && data[..2].SequenceEqual("BM"u8) && BinaryPrimitives.ReadInt32LittleEndian(data[14..]) == 40)
            return Result(BinaryPrimitives.ReadInt32LittleEndian(data[18..]), BinaryPrimitives.ReadInt32LittleEndian(data[22..]));
        if (data[0] != 0xff || data[1] != 0xd8) return null;
        int i=2;
        while (i+8 < data.Length && data[i] == 0xff) {
            while (i < data.Length && data[i]==0xff) i++;
            if (i+8 >= data.Length) return null;
            var tag=data[i++];
            int length=BinaryPrimitives.ReadUInt16BigEndian(data[i..]);
            if (length < 2 || i+length > data.Length || tag == 0xda || tag == 0xd9) return null;
            if (tag is 0xc0 or 0xc1 or 0xc2 && length>=8)
                return Result(BinaryPrimitives.ReadUInt16BigEndian(data[(i+5)..]), BinaryPrimitives.ReadUInt16BigEndian(data[(i+3)..]));
            i+=length;
        }
        return null;
    }
}

sealed partial class Hub {
    string? cloudClipAccount;
    bool cloudSync;

    string? LocalAccount(Snapshot state) =>
        state.Self == Session.DeviceId && state.Account is { Id.Length: > 0 } account &&
        state.Devices.Any(d=>d.Id == state.Self && !d.Shared && d.AccountId == account.Id && d.Platform == "windows")
        ? account.Id : null;

    // Never trust a legacy state packet to turn on cloud sharing. Clip
    // contents are requested separately while the Clipboard page is open.
    Snapshot CloudClipState(Snapshot state) {
        cloudClipAccount = state.ClipSyncV1 ? LocalAccount(state) : null;
        cloudSync = cloudClipAccount!=null && state.ClipSync;
        return state with { ClipSyncV1=cloudClipAccount!=null, ClipSync=cloudSync, Clips=[], ClipCursor=null,
            ClipRetentionDays=cloudClipAccount!=null ? state.ClipRetentionDays : null,
            ClipRevision=cloudSync ? state.ClipRevision : null };
    }

    Task<T> CloudClips<T>(object request,bool setting=false,CancellationToken cancel=default) {
        if (!Cloud || cloudClipAccount==null) throw new UserError(TaskRelay.NoClips);
        if (!setting && !cloudSync) throw new UserError("Enable clipboard sync on this PC first.");
        return Call<T>("/v1/clips",request,cancel);
    }

    async Task<Ok> UpdateCloudClips(object request,bool setting=false) {
        var result=await CloudClips<ClipAck>(request,setting);
        if (!result.Ok) throw new UserError("Clipboard update unconfirmed. Refresh before trying again.");
        return new Ok();
    }

    string? ClipAccount(Snapshot state) =>
        state.ClipSync && (!Cloud || cloudSync && state.ClipSyncV1 && cloudClipAccount==state.Account?.Id)
        ? LocalAccount(state) : null;

    public ClipCapture? CaptureFor(Snapshot state) =>
        Session.Capture is { } capture && ClipAccount(state) is string id && capture.AccountId == id
            ? (Cloud ? capture with { Media=false } : capture) : null;

    public void SetCapture(Snapshot state,bool text,bool media,Action<Session> save) {
        if (Cloud && media) throw new UserError(TaskRelay.DirectUpload);
        if (ClipAccount(state) is not string id)
            throw new UserError("Check this PC’s account and clipboard sync.");
        var updated = Session with { Capture = new ClipCapture(id,text,media) };
        // On a failed save never begin monitoring a new kind of data. Stop in
        // memory immediately if the user was trying to switch something off.
        try { save(updated); }
        catch {
            Session = Session with { Capture=null };
            throw new UserError("Automatic sharing paused. Windows couldn’t save your choice. Try again before restarting.");
        }
        Session = updated;
    }

    public async Task Retention(Snapshot state,int days) {
        if (ClipAccount(state) is not string account || state.ClipRetentionDays is not int current ||
            !ClipHistory.Choices.Contains(current) || !ClipHistory.Choices.Contains(days))
            throw new UserError("Check your account’s clipboard settings.");
        if (days == current) return;
        var fresh = await State();
        if (ClipAccount(fresh) != account || fresh.ClipRetentionDays != current)
            throw new UserError("Clipboard settings changed. Review the current time and try again.");
        if (Cloud) await UpdateCloudClips(new { op="set",retentionDays=days });
        else await Call<Ok>("/v1/clipboard",new { retentionDays = days });
    }

    static ClipPage ValidatePage(ClipPage page,string? before) {
        if (page.Clips is not { Length: <= 50 } || page.Clips.Any(c=>c == null || string.IsNullOrWhiteSpace(c.Id)) ||
            page.ClipCursor != null && (!ClipHistory.Cursor(page.ClipCursor) || page.ClipCursor == before))
            throw new UserError("Could not read older clipboard entries.");
        return page;
    }

    public async Task<Snapshot> LoadCloudClips(Snapshot state,Snapshot? previous) {
        if (!Cloud || ClipAccount(state) is not string account) return state;
        if (previous?.ClipsLoaded==true && ClipAccount(previous)==account &&
            state.ClipRevision.HasValue && state.ClipRevision==previous.ClipRevision &&
            state.ClipRetentionDays==previous.ClipRetentionDays) {
            return state with { Clips=previous.Clips,ClipCursor=previous.ClipCursor,ClipsLoaded=true };
        }
        var page=ValidatePage(await CloudClips<ClipPage>(new { op="list" }),null);
        return state with { Clips=page.Clips,ClipCursor=page.ClipCursor,ClipsLoaded=true };
    }

    public async Task<ClipPage> OlderClips(Snapshot state,string before) {
        if (ClipAccount(state) == null || !ClipHistory.Cursor(before))
            throw new UserError("Open recent clipboard history first.");
        var page = Cloud ? await CloudClips<ClipPage>(new { op="list",before })
            : await Call<ClipPage>("/v1/clipboard", new { before });
        return ValidatePage(page,before);
    }

    async Task<HttpResponseMessage> SendMedia(HttpRequestMessage request, CancellationToken token) {
        if (Cloud) throw new UserError(TaskRelay.DirectUpload);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Session.Token);
        var response = await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,token);
        if (response.IsSuccessStatusCode) return response;
        using (response) {
            if (response.StatusCode == HttpStatusCode.Unauthorized) throw new Revoked();
            if (response.Content.Headers.ContentLength is > 0 and <= 8192) {
                try {
                    using var error = JsonDocument.Parse(await response.Content.ReadAsStringAsync(token));
                    if (error.RootElement.TryGetProperty("error",out var value) && value.GetString() is string detail)
                        throw new UserError(detail);
                } catch (JsonException) { }
            }
            throw new UserError("File unavailable. Check sync, account and file size.");
        }
    }

    public async Task<Clip> Upload(Attachment file) {
        var name = Media.SafeName(file.Name);
        Media.Size(file.Bytes.LongLength);
        using var req = new HttpRequestMessage(HttpMethod.Post,"/v1/clips");
        req.Headers.Add("X-Luma-Filename",Uri.EscapeDataString(name));
        req.Content = new ByteArrayContent(file.Bytes);
        req.Content.Headers.ContentType = new MediaTypeHeaderValue(Media.Mime(name));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(110));
        using var response = await SendMedia(req,timeout.Token);
        await response.Content.LoadIntoBufferAsync(65536,timeout.Token);
        var result = await response.Content.ReadFromJsonAsync<UploadResult>(timeout.Token);
        if (result is not { Ok:true, Clip: not null } || result.Clip.Size != file.Bytes.Length)
            throw new UserError("Could not confirm the upload. Check your history before retrying.");
        return result.Clip;
    }

    public async Task<byte[]> Download(Clip clip) {
        if (!clip.Attachment || !Guid.TryParseExact(clip.Id,"D",out _)) throw new UserError("Invalid file reference.");
        var size = Media.Size(clip.Size);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(110));
        if (Cloud) return await CloudDownload(clip,size,timeout.Token);
        using var req = new HttpRequestMessage(HttpMethod.Get,"/v1/clips/"+clip.Id);
        using var response = await SendMedia(req,timeout.Token);
        if (response.Content.Headers.ContentLength is long length && length != size)
            throw new UserError("The attachment size changed. Refresh and try again.");
        using var body = await response.Content.ReadAsStreamAsync(timeout.Token);
        var result = new byte[size];
        await body.ReadExactlyAsync(result,timeout.Token);
        if (await body.ReadAsync(new byte[1],timeout.Token) != 0)
            throw new UserError("The file exceeded its advertised size.");
        return result;
    }

    async Task<byte[]> CloudDownload(Clip clip,int size,CancellationToken cancel) {
        static UserError Invalid() => new("Couldn’t verify this file. Refresh the clipboard and try again.");
        if (clip.Fingerprint is not { Length:64 } hash || !hash.All(char.IsAsciiHexDigit)) throw Invalid();
        var account=cloudClipAccount;
        var result=new byte[size];
        for (int offset=0;offset<size;) {
            var chunk=await CloudClips<ClipChunk>(new { op="read",id=clip.Id,offset },cancel:cancel);
            int expected=Math.Min(384*1024,size-offset);
            if (account!=cloudClipAccount || !cloudSync || chunk.Id!=clip.Id || chunk.Offset!=offset ||
                chunk.Bytes==null || chunk.Bytes.Length!=(expected*4+2)/3 ||
                chunk.Bytes.Any(c=>!(char.IsAsciiLetterOrDigit(c) || c is '-' or '_')) ||
                !Base64Url.TryDecodeFromChars(chunk.Bytes,result.AsSpan(offset,expected),out int received) ||
                received!=expected) throw Invalid();
            offset+=received;
        }
        if (!CryptographicOperations.FixedTimeEquals(SHA256.HashData(result),Convert.FromHexString(hash))) throw Invalid();
        return result;
    }
}
