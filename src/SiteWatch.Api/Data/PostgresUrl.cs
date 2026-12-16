namespace SiteWatch.Api.Data;

/// <summary>Accepts the postgresql://user:pass@host/db?sslmode=require URLs that Neon and Render hand out.</summary>
public static class PostgresUrl
{
    public static string? FirstSet(params string?[] values) => values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));

    public static string? ToNpgsql(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        value = value.Trim();
        if (!value.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase) && !value.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
            return value;

        var uri = new Uri(value);
        var userInfo = uri.UserInfo.Split(':', 2);
        var query = System.Web.HttpUtility.ParseQueryString(uri.Query);
        var parts = new List<string>
        {
            $"Host={uri.Host}",
            $"Port={(uri.Port > 0 ? uri.Port : 5432)}",
            $"Database={Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'))}",
            $"Username={Uri.UnescapeDataString(userInfo[0])}",
        };
        if (userInfo.Length > 1) parts.Add($"Password={Uri.UnescapeDataString(userInfo[1])}");
        var ssl = query["sslmode"];
        parts.Add($"SSL Mode={(string.IsNullOrEmpty(ssl) ? "Require" : ssl switch { "require" => "Require", "verify-full" => "VerifyFull", "verify-ca" => "VerifyCA", "disable" => "Disable", "prefer" => "Prefer", _ => "Require" })}");
        // Neon's free tier suspends idle databases; keep the pool small and allow time to wake up.
        parts.Add("Maximum Pool Size=5");
        parts.Add("Timeout=30");
        return string.Join(';', parts);
    }
}
