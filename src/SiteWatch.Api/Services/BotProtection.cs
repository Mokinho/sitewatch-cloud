using System.Net.Http.Headers;
using System.Text.RegularExpressions;

namespace SiteWatch.Api.Services;

/// <summary>
/// Recognises answers from a bot firewall (Cloudflare, Sucuri, Imperva, Akamai). Such a response means
/// the site is online and reachable — the firewall just challenged the monitor because it runs in a data centre.
/// Treating it as "down" would raise false alarms for every site behind bot protection.
/// </summary>
public static partial class BotProtection
{
    [GeneratedRegex(@"Just a moment\.\.\.|Verifying you are human|cf-browser-verification|challenge-platform|Attention Required! \| Cloudflare", RegexOptions.IgnoreCase)]
    private static partial Regex Cloudflare();

    [GeneratedRegex(@"Sucuri WebSite Firewall|Access Denied - Sucuri", RegexOptions.IgnoreCase)]
    private static partial Regex Sucuri();

    [GeneratedRegex(@"Incapsula incident ID|_Incapsula_Resource", RegexOptions.IgnoreCase)]
    private static partial Regex Imperva();

    /// <summary>Returns the firewall's name when the response is a bot challenge, otherwise null.</summary>
    public static string? Detect(int statusCode, HttpResponseHeaders? headers, HttpContentHeaders? contentHeaders, string body)
    {
        if (statusCode is not (403 or 429 or 503)) return null;
        string? Header(string name) =>
            headers?.TryGetValues(name, out var v) == true ? string.Join(",", v)
            : contentHeaders?.TryGetValues(name, out var c) == true ? string.Join(",", c) : null;

        var server = Header("Server") ?? "";
        if (Header("cf-mitigated") is { } m && m.Contains("challenge", StringComparison.OrdinalIgnoreCase)) return "Cloudflare";
        if (server.Contains("cloudflare", StringComparison.OrdinalIgnoreCase) && Cloudflare().IsMatch(body)) return "Cloudflare";
        if (Header("X-Sucuri-ID") is not null || Sucuri().IsMatch(body)) return "Sucuri";
        if (Header("X-Iinfo") is not null || Imperva().IsMatch(body)) return "Imperva";
        if (server.Contains("AkamaiGHost", StringComparison.OrdinalIgnoreCase) && statusCode == 403) return "Akamai";
        return null;
    }
}
