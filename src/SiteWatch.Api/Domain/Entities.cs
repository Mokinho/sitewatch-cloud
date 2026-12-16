namespace SiteWatch.Api.Domain;

public class User
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Name { get; set; } = "";
    public string Email { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public List<Site> Sites { get; set; } = new();
}

public class Site
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid UserId { get; set; }
    public User? User { get; set; }
    public string Name { get; set; } = "";
    public string Url { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public int CheckIntervalMinutes { get; set; } = 15;
    public bool IsActive { get; set; } = true;

    /// <summary>Last known state, kept on the site so dashboards don't scan the check history.</summary>
    public bool? IsUp { get; set; }
    public DateTimeOffset? LastCheckedAt { get; set; }
    public int? LastStatusCode { get; set; }
    public int? LastResponseMs { get; set; }
    public int? SslDaysLeft { get; set; }
    public string? LastError { get; set; }
    /// <summary>Latest result of every check (JSON), merged across fast and deep runs.</summary>
    public string? LatestDetails { get; set; }

    public List<Check> Checks { get; set; } = new();
    public List<Incident> Incidents { get; set; } = new();
}

/// <summary>One result from the checker: is the site reachable, how fast, and how long its certificate has left.</summary>
public class Check
{
    public long Id { get; set; }
    public Guid SiteId { get; set; }
    public DateTimeOffset CheckedAt { get; set; }
    public bool IsUp { get; set; }
    public int? StatusCode { get; set; }
    public int? ResponseMs { get; set; }
    public int? SslDaysLeft { get; set; }
    public string? Error { get; set; }
    /// <summary>Extra results as JSON (DNS records, domain expiry, headers grade...). New checks add keys here, no schema change.</summary>
    public string? Details { get; set; }
}

/// <summary>A period when a site was down. Open while ResolvedAt is null.</summary>
public class Incident
{
    public long Id { get; set; }
    public Guid SiteId { get; set; }
    public DateTimeOffset StartedAt { get; set; }
    public DateTimeOffset? ResolvedAt { get; set; }
    public string Cause { get; set; } = "";

    public TimeSpan? Duration => ResolvedAt is { } end ? end - StartedAt : null;
}
