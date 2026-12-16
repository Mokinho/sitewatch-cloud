using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;

namespace SiteWatch.Api.Services;

/// <summary>
/// One on-demand check of a site ("Check now"): status, response time and certificate expiry.
/// Scheduled checks run in the Python checker; this keeps the button instant.
/// </summary>
public interface ISiteProbe
{
    Task<CheckResultDto> ProbeAsync(Guid siteId, string url, CancellationToken ct = default);
}

public class SiteProbe(TimeProvider clock, ILogger<SiteProbe> log) : ISiteProbe
{
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(15);
    public const string UserAgent = "Mozilla/5.0 (compatible; SiteWatchCloud/1.0; +https://github.com/Mokinho/sitewatch-cloud)";

    public async Task<CheckResultDto> ProbeAsync(Guid siteId, string url, CancellationToken ct = default)
    {
        DateTime? certExpires = null;
        using var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = true,
            MaxAutomaticRedirections = 5,
            ConnectTimeout = TimeSpan.FromSeconds(10),
            // Checked at connect time, after DNS, so a hostname can't be pointed at an internal address.
            ConnectCallback = ConnectPublicOnlyAsync,
            SslOptions = new SslClientAuthenticationOptions
            {
                RemoteCertificateValidationCallback = (_, cert, _, errors) =>
                {
                    if (cert is X509Certificate2 c2) certExpires ??= c2.NotAfter.ToUniversalTime();
                    else if (cert is not null) certExpires ??= new X509Certificate2(cert).NotAfter.ToUniversalTime();
                    return errors == SslPolicyErrors.None;
                }
            }
        };
        using var http = new HttpClient(handler) { Timeout = Timeout };
        // Browser-like headers make firewall challenges less likely; the product token still identifies the monitor.
        http.DefaultRequestHeaders.UserAgent.ParseAdd(UserAgent);
        http.DefaultRequestHeaders.Accept.ParseAdd("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
        http.DefaultRequestHeaders.AcceptLanguage.ParseAdd("en-MY,en;q=0.9");

        var started = Stopwatch.GetTimestamp();
        var at = clock.GetUtcNow();
        int? ssl() => certExpires is { } exp ? (int)Math.Floor((exp - at.UtcDateTime).TotalDays) : null;
        try
        {
            using var res = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
            var ms = (int)Stopwatch.GetElapsedTime(started).TotalMilliseconds;
            var code = (int)res.StatusCode;
            if (code < 400) return new CheckResultDto(siteId, at, true, code, ms, ssl(), null);

            // A firewall challenge means the site answered: report it as up, with a note, not as an outage.
            var body = await ReadStartAsync(res, ct);
            if (BotProtection.Detect(code, res.Headers, res.Content.Headers, body) is { } firewall)
            {
                var details = System.Text.Json.JsonSerializer.SerializeToElement(new
                {
                    checks = new Dictionary<string, object>
                    {
                        ["http"] = new { title = "Uptime", status = "warn", summary = $"Reachable, but {firewall} bot protection challenged the monitor (HTTP {code})", data = new { statusCode = code, firewall } },
                    },
                });
                return new CheckResultDto(siteId, at, true, code, ms, ssl(), null, details);
            }
            return new CheckResultDto(siteId, at, false, code, ms, ssl(), $"HTTP {code}");
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or BlockedAddressException)
        {
            var blocked = ex as BlockedAddressException ?? ex.InnerException as BlockedAddressException;
            var reason = ex switch
            {
                _ when blocked is not null => blocked.Message,
                TaskCanceledException => "Timed out",
                HttpRequestException { InnerException: System.Security.Authentication.AuthenticationException } => "SSL certificate is invalid",
                HttpRequestException { HttpRequestError: HttpRequestError.NameResolutionError } => "Domain does not resolve",
                HttpRequestException { HttpRequestError: HttpRequestError.ConnectionError } => "Connection refused",
                _ => "Unreachable"
            };
            log.LogInformation("Probe of {Url} failed: {Reason}", url, reason);
            return new CheckResultDto(siteId, at, false, null, null, ssl(), reason);
        }
    }

    /// <summary>First 32 KB of the body: enough to recognise a challenge page without downloading a whole site.</summary>
    private static async Task<string> ReadStartAsync(HttpResponseMessage res, CancellationToken ct)
    {
        try
        {
            await using var stream = await res.Content.ReadAsStreamAsync(ct);
            var buffer = new byte[32 * 1024];
            var read = 0;
            int n;
            while (read < buffer.Length && (n = await stream.ReadAsync(buffer.AsMemory(read), ct)) > 0) read += n;
            return System.Text.Encoding.UTF8.GetString(buffer, 0, read);
        }
        catch (Exception ex) when (ex is IOException or HttpRequestException)
        {
            return "";
        }
    }

    private static async ValueTask<Stream> ConnectPublicOnlyAsync(SocketsHttpConnectionContext ctx, CancellationToken ct)
    {
        var addresses = await Dns.GetHostAddressesAsync(ctx.DnsEndPoint.Host, ct);
        var target = addresses.FirstOrDefault(IsPublic)
            ?? throw new BlockedAddressException(addresses.Length == 0 ? "Domain does not resolve" : "Private or internal addresses can't be checked");
        var socket = new Socket(target.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        try
        {
            await socket.ConnectAsync(new IPEndPoint(target, ctx.DnsEndPoint.Port), ct);
            return new NetworkStream(socket, ownsSocket: true);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    /// <summary>True for addresses on the public internet; false for loopback, private, link-local and similar ranges.</summary>
    public static bool IsPublic(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip)) return false;
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            return !(b[0] == 0 || b[0] == 10 || b[0] == 127
                || (b[0] == 100 && b[1] >= 64 && b[1] <= 127)   // carrier-grade NAT
                || (b[0] == 169 && b[1] == 254)                 // link-local, cloud metadata
                || (b[0] == 172 && b[1] >= 16 && b[1] <= 31)
                || (b[0] == 192 && b[1] == 168)
                || b[0] >= 224);                                // multicast and reserved
        }
        if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast || ip.Equals(IPAddress.IPv6None) || ip.Equals(IPAddress.IPv6Any)) return false;
        var first = ip.GetAddressBytes()[0];
        return (first & 0xFE) != 0xFC; // fc00::/7 unique local
    }
}

public class BlockedAddressException(string message) : HttpRequestException(message);
