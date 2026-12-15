using System.Buffers.Binary;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text;
using System.Text.RegularExpressions;

namespace Luma;

record UploadResult(bool Ok, Clip Clip);
record Attachment(string Name, byte[] Bytes);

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
    async Task<HttpResponseMessage> SendMedia(HttpRequestMessage request, CancellationToken token) {
        if (Cloud) throw new UserError(TaskRelay.NoClips);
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
        using var req = new HttpRequestMessage(HttpMethod.Get,"/v1/clips/"+clip.Id);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(110));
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
}
