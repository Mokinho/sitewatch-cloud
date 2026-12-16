using System.Text.Json;
using System.Text.Json.Nodes;

namespace SiteWatch.Api.Services;

/// <summary>
/// Keeps the latest result of every check on the site. Fast runs only carry some checks, so results
/// from the last deep run are kept until they are replaced. Also flags DNS changes (new IPs or nameservers),
/// which can mean a hijacked domain or an unannounced host move.
/// </summary>
public static class DetailsMerger
{
    public static readonly TimeSpan DnsChangeWindow = TimeSpan.FromHours(24);

    public record MergeResult(string Json, string? DnsChange);

    public static MergeResult Merge(string? previousJson, JsonElement incoming, DateTimeOffset checkedAt)
    {
        var previous = Parse(previousJson);
        var next = JsonNode.Parse(incoming.GetRawText())!.AsObject();
        var prevChecks = previous?["checks"] as JsonObject;
        var newChecks = next["checks"] as JsonObject ?? new JsonObject();
        next["checks"] = newChecks;

        foreach (var (_, node) in newChecks)
            if (node is JsonObject c) c["checkedAt"] = checkedAt.ToString("O");

        string? change = null;
        if (newChecks["dns"] is JsonObject newDns && prevChecks?["dns"] is JsonObject oldDns)
            change = CompareDns(oldDns, newDns, checkedAt);

        if (prevChecks is not null)
            foreach (var (key, node) in prevChecks)
                if (!newChecks.ContainsKey(key) && node is not null)
                    newChecks[key] = node.DeepClone();

        return new MergeResult(next.ToJsonString(), change);
    }

    private static string? CompareDns(JsonObject oldDns, JsonObject newDns, DateTimeOffset at)
    {
        if (newDns["status"]?.GetValue<string>() == "fail") return null;
        var newData = newDns["data"] as JsonObject ?? new JsonObject();
        newDns["data"] = newData;
        var oldData = oldDns["data"] as JsonObject;

        string? change = null;
        if (oldDns["status"]?.GetValue<string>() is "pass" or "warn")
        {
            var parts = new List<string>();
            var (oldIps, newIps) = (Set(oldData, "A", "AAAA"), Set(newData, "A", "AAAA"));
            if (oldIps.Count > 0 && !oldIps.SetEquals(newIps)) parts.Add($"IP {string.Join(", ", oldIps)} → {string.Join(", ", newIps)}");
            var (oldNs, newNs) = (Set(oldData, "NS"), Set(newData, "NS"));
            if (oldNs.Count > 0 && newNs.Count > 0 && !oldNs.SetEquals(newNs)) parts.Add($"nameservers {string.Join(", ", oldNs)} → {string.Join(", ", newNs)}");
            if (parts.Count > 0) change = string.Join("; ", parts);
        }

        if (change is not null)
        {
            newData["changedAt"] = at.ToString("O");
            newData["change"] = change;
        }
        else if (oldData?["changedAt"]?.GetValue<string>() is { } when && DateTimeOffset.TryParse(when, out var t) && at - t < DnsChangeWindow)
        {
            newData["changedAt"] = when;
            newData["change"] = oldData["change"]?.DeepClone();
        }

        if (newData["change"]?.GetValue<string>() is { } c)
        {
            newDns["status"] = "warn";
            newDns["summary"] = "Changed: " + c;
        }
        return change;
    }

    private static HashSet<string> Set(JsonObject? data, params string[] types)
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (data?["records"] is not JsonObject records) return set;
        foreach (var t in types)
            if (records[t] is JsonArray arr)
                foreach (var v in arr) if (v?.GetValue<string>() is { } s) set.Add(s);
        return set;
    }

    private static JsonObject? Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonNode.Parse(json) as JsonObject; } catch (JsonException) { return null; }
    }

    /// <summary>Status of each check ("pass", "warn", "fail", "error") from stored details.</summary>
    public static Dictionary<string, string> Statuses(string? json)
    {
        var result = new Dictionary<string, string>();
        if (Parse(json)?["checks"] is JsonObject checks)
            foreach (var (key, node) in checks)
                if (node?["status"]?.GetValue<string>() is { } s) result[key] = s;
        return result;
    }
}
