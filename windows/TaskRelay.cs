using System.Buffers.Text;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Luma;

// The relay sees only a private routing ID and ciphertext. Local and cloud requests
// share no fallback or redirect paths, and bearer credentials never leave the box.
static class TaskRelay {
    public const string Origin = "https://luma.kaikoh.io";
    public const int MaxResponse = 1 << 20;
    public const string NoClips = "Update the coordinator to sync your clipboard over encrypted tasks.";
    public const string DirectUpload = "Sharing new files and images requires direct Wi-Fi or Tailscale.";
    const string Invalid = "Unable to verify the encrypted reply. Check History on the coordinator before submitting again.";
    static readonly JsonSerializerOptions Web = JsonSerializerOptions.Web;
    static readonly string[] Operations = ["pair","state","resources","ask","sessions","placement","shares","unpair","destinations","goals","schedules","connector"];

    static (string Op,string? Id) Operation(string route) {
        if (route == "/v1/clips") return ("clips",null);
        if (route.StartsWith("/v1/",StringComparison.Ordinal) && Operations.Contains(route[4..]))
            return (route[4..],null);
        if (route.Split('/') is ["","v1","jobs",var id,"resolve"] && Guid.TryParseExact(id,"D",out _))
            return ("resolve",id);
        throw new UserError("This feature requires a direct connection.");
    }

    static string Seal(AesGcm cipher,string pin,Dictionary<string,object> payload) {
        byte[] plain = JsonSerializer.SerializeToUtf8Bytes(payload,Web);
        try {
            var bytes = new byte[12 + plain.Length + 16];
            RandomNumberGenerator.Fill(bytes.AsSpan(0,12));
            cipher.Encrypt(bytes.AsSpan(0,12),plain,bytes.AsSpan(12,plain.Length),bytes.AsSpan(12+plain.Length),
                Encoding.UTF8.GetBytes("luma.task.v1:request:"+pin));
            return Base64Url.EncodeToString(bytes);
        } finally { CryptographicOperations.ZeroMemory(plain); }
    }

    static T Unseal<T>(AesGcm cipher,string pin,string request,string? encoded) {
        if (string.IsNullOrEmpty(encoded) || encoded.Length > MaxResponse ||
            encoded.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))) throw new UserError(Invalid);
        var bytes = Base64Url.DecodeFromChars(encoded);
        if (bytes.Length <= 28) throw new UserError(Invalid);
        var plain = new byte[bytes.Length - 28];
        try {
            cipher.Decrypt(bytes.AsSpan(0,12),bytes.AsSpan(12,plain.Length),bytes.AsSpan(12+plain.Length),plain,
                Encoding.UTF8.GetBytes("luma.task.v1:response:"+pin));
            using var response = JsonDocument.Parse(plain);
            var root = response.RootElement;
            if (root.GetProperty("request").GetString()!=request || !root.GetProperty("status").TryGetInt32(out int status)
                || !root.TryGetProperty("data",out var data) || status is < 100 or > 599) throw new UserError(Invalid);
            if (status == 401) throw new Revoked();
            if (status is < 200 or >= 300) throw new UserError("The coordinator declined this task. Refresh and review its status.",status);
            return data.Deserialize<T>(Web) ?? throw new UserError(Invalid);
        } finally { CryptographicOperations.ZeroMemory(plain); }
    }

    public static async Task<T> Call<T>(HttpClient client,Session session,string route,object? body,CancellationToken cancel = default) {
        if (session.Endpoint != Origin || !Regex.IsMatch(session.Pin,@"\A[0-9a-f]{64}\z")) throw new UserError(Invalid);
        var (op,id) = Operation(route);
        var data = JsonSerializer.SerializeToElement(body ?? new {},Web);
        string request = Guid.NewGuid().ToString("D");
        var payload = new Dictionary<string,object> {
            ["request"]=request, ["at"]=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), ["op"]=op, ["data"]=data
        };
        string? secret = op=="pair" ? data.GetProperty("code").GetString() : session.Token;
        if (string.IsNullOrWhiteSpace(secret)) throw new UserError("Pair this device again.");
        if (op!="pair") payload["token"]=secret;
        if (id!=null) payload["id"]=id;
        byte[] secretBytes=Encoding.UTF8.GetBytes(secret);
        byte[] key=SHA256.HashData(secretBytes);
        CryptographicOperations.ZeroMemory(secretBytes);
        try {
            using var cipher=new AesGcm(key,16);
            string box = Seal(cipher,session.Pin,payload);
            using var message=new HttpRequestMessage(HttpMethod.Post,Origin+"/api/tasks") {
                Content=JsonContent.Create(new { op=op=="connector" ? "connectorSend" : "send",pin=session.Pin,box })
            };
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            timeout.CancelAfter(TimeSpan.FromSeconds(50));
            using var response = await client.SendAsync(message,timeout.Token);
            timeout.Token.ThrowIfCancellationRequested();
            if (!response.IsSuccessStatusCode)
                throw new UserError("Cloud task delivery failed. Check the coordinator and activity before submitting again.",(int)response.StatusCode);
            using var envelope = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(timeout.Token));
            return Unseal<T>(cipher,session.Pin,request,envelope.RootElement.GetProperty("box").GetString());
        } catch (Exception e) when (e is CryptographicException or FormatException or JsonException
            or InvalidOperationException or KeyNotFoundException or ArgumentException) {
            throw new UserError(Invalid);
        } finally { CryptographicOperations.ZeroMemory(key); }
    }
}
