using System.Net;
using System.Net.Sockets;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Data;
using SiteWatch.Api.Domain;
using SiteWatch.Api.Services;

namespace SiteWatch.Api.Endpoints;

public record CreateSiteDto(string Name, string Url, int? CheckIntervalMinutes = null, bool? IsActive = null);
public record UpdateSiteDto(string? Name, string? Url, int? CheckIntervalMinutes, bool? IsActive);
public record SiteSummaryDto(
    Guid Id, string Name, string Url, bool? IsUp, DateTimeOffset? LastCheckedAt, double? Uptime24h, int? AvgResponseMs24h, int OpenIncidents,
    int CheckIntervalMinutes = 20, bool IsActive = true, int? LastStatusCode = null, int? LastResponseMs = null, int? SslDaysLeft = null,
    string? LastError = null, DateTimeOffset? CreatedAt = null, JsonElement? Details = null);
public record CheckDto(DateTimeOffset CheckedAt, bool IsUp, int? StatusCode, int? ResponseMs, int? SslDaysLeft, string? Error, JsonElement? Details);
public record IncidentDto(long Id, DateTimeOffset StartedAt, DateTimeOffset? ResolvedAt, int? DurationMinutes, string Cause);
public record DnsRecordDto(string Type, string Value);
public record DnsDto(string Host, IReadOnlyList<DnsRecordDto> Records);
/// <summary>Issues: for each check (domain, dns, headers, ...), how many active sites currently warn or fail it.</summary>
public record SummaryDto(int Sites, int Up, int Down, int Paused, double? Uptime24h, int? AvgResponseMs24h, int SslExpiringSoon, Dictionary<string, int>? Issues = null);
public record MetaDto(int[] Intervals, int DefaultInterval, int MaxSites);

public static class SiteEndpoints
{
    // The checker runs every 20 minutes on GitHub Actions, which keeps the free API host within its monthly hours.
    public static readonly int[] Intervals = { 20, 30, 60 };
    public const int DefaultInterval = 20;
    public const int SslWarningDays = 14;

    public static int MaxSites(IConfiguration config) => config.GetValue("Limits:MaxSites", 10);

    public static RouteGroupBuilder MapSites(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/meta", (IConfiguration config) => new MetaDto(Intervals, DefaultInterval, MaxSites(config))).WithTags("Sites");

        app.MapGet("/api/summary", async (ClaimsPrincipal me, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            var userId = me.UserId();
            var sites = await db.Sites.AsNoTracking().Where(s => s.UserId == userId).ToListAsync(ct);
            var ids = sites.Select(s => s.Id).ToList();
            var since = clock.GetUtcNow().AddHours(-24);
            var checks = await db.Checks.AsNoTracking().Where(c => ids.Contains(c.SiteId) && c.CheckedAt >= since)
                .Select(c => new { c.IsUp, c.ResponseMs }).ToListAsync(ct);
            var active = sites.Where(s => s.IsActive).ToList();
            var times = checks.Where(c => c.IsUp && c.ResponseMs.HasValue).Select(c => c.ResponseMs!.Value).ToList();
            return new SummaryDto(
                sites.Count,
                active.Count(s => s.IsUp == true),
                active.Count(s => s.IsUp == false),
                sites.Count - active.Count,
                checks.Count == 0 ? null : Math.Round(100.0 * checks.Count(c => c.IsUp) / checks.Count, 2),
                times.Count == 0 ? null : (int)Math.Round(times.Average()),
                active.Count(s => s.SslDaysLeft is { } d && d <= SslWarningDays),
                active.SelectMany(s => DetailsMerger.Statuses(s.LatestDetails))
                    .Where(kv => kv.Value is "warn" or "fail")
                    .GroupBy(kv => kv.Key).ToDictionary(g => g.Key, g => g.Count()));
        }).RequireAuthorization().WithTags("Sites");

        var g = app.MapGroup("/api/sites").WithTags("Sites").RequireAuthorization();

        g.MapGet("/", async (ClaimsPrincipal me, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            var sites = await db.Sites.AsNoTracking().Where(s => s.UserId == me.UserId()).OrderBy(s => s.Name).ToListAsync(ct);
            return await SummariseAsync(db, clock, sites, ct);
        });

        g.MapGet("/{id:guid}", async (Guid id, ClaimsPrincipal me, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            var site = await FindAsync(db, id, me, ct, track: false);
            return site is null ? Results.NotFound() : Results.Ok((await SummariseAsync(db, clock, new[] { site }, ct))[0]);
        });

        g.MapPost("/", async (CreateSiteDto dto, ClaimsPrincipal me, AppDbContext db, IConfiguration config, ICheckQueue checks, CancellationToken ct) =>
        {
            var userId = me.UserId();
            var site = new Site { UserId = userId };
            var errors = Apply(site, dto.Name, dto.Url, dto.CheckIntervalMinutes ?? DefaultInterval, dto.IsActive ?? true, creating: true);
            if (errors.Count > 0) return Results.ValidationProblem(errors);

            if (await db.Sites.CountAsync(s => s.UserId == userId, ct) >= MaxSites(config))
                return Results.ValidationProblem(new Dictionary<string, string[]> { ["url"] = new[] { $"You can watch up to {MaxSites(config)} sites. Remove one to add another." } });
            if (await db.Sites.AnyAsync(s => s.UserId == userId && s.Url == site.Url, ct))
                return Results.ValidationProblem(new Dictionary<string, string[]> { ["url"] = new[] { "You're already watching this address." } });

            db.Sites.Add(site);
            await db.SaveChangesAsync(ct);
            if (site.IsActive) checks.Enqueue(site.Id);
            return Results.Created($"/api/sites/{site.Id}", ToDto(site, null, null, 0));
        });

        g.MapPatch("/{id:guid}", async (Guid id, UpdateSiteDto dto, ClaimsPrincipal me, AppDbContext db, TimeProvider clock, ICheckQueue checks, CancellationToken ct) =>
        {
            var site = await FindAsync(db, id, me, ct);
            if (site is null) return Results.NotFound();
            var oldUrl = site.Url;
            var wasActive = site.IsActive;
            var errors = Apply(site, dto.Name ?? site.Name, dto.Url ?? site.Url, dto.CheckIntervalMinutes ?? site.CheckIntervalMinutes, dto.IsActive ?? site.IsActive, creating: false);
            if (errors.Count > 0) return Results.ValidationProblem(errors);
            if (site.Url != oldUrl && await db.Sites.AnyAsync(s => s.UserId == site.UserId && s.Url == site.Url && s.Id != site.Id, ct))
                return Results.ValidationProblem(new Dictionary<string, string[]> { ["url"] = new[] { "You're already watching this address." } });
            if (site.Url != oldUrl) { site.IsUp = null; site.SslDaysLeft = null; site.LatestDetails = null; site.LastStatusCode = null; site.LastResponseMs = null; site.LastError = null; }
            await db.SaveChangesAsync(ct);
            if (site.IsActive && (site.Url != oldUrl || !wasActive)) checks.Enqueue(site.Id);
            return Results.Ok((await SummariseAsync(db, clock, new[] { site }, ct))[0]);
        });

        g.MapDelete("/{id:guid}", async (Guid id, ClaimsPrincipal me, AppDbContext db, CancellationToken ct) =>
        {
            var site = await FindAsync(db, id, me, ct);
            if (site is null) return Results.NotFound();
            db.Sites.Remove(site);
            await db.SaveChangesAsync(ct);
            return Results.NoContent();
        });

        g.MapPost("/{id:guid}/check", async (Guid id, ClaimsPrincipal me, AppDbContext db, ISiteProbe probe, CheckIngestService ingest, TimeProvider clock, CancellationToken ct) =>
        {
            var site = await FindAsync(db, id, me, ct, track: false);
            if (site is null) return Results.NotFound();
            if (!site.IsActive) return Results.Problem("This site is paused. Resume it to check it.", statusCode: StatusCodes.Status409Conflict);
            var result = await probe.ProbeAsync(site.Id, site.Url, ct);
            await ingest.IngestAsync(new[] { result }, ct);
            var fresh = await db.Sites.AsNoTracking().SingleAsync(s => s.Id == id, ct);
            return Results.Ok((await SummariseAsync(db, clock, new[] { fresh }, ct))[0]);
        });

        g.MapGet("/{id:guid}/checks", async (Guid id, int? limit, int? hours, ClaimsPrincipal me, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            if (await FindAsync(db, id, me, ct, track: false) is null) return Results.NotFound();
            var query = db.Checks.AsNoTracking().Where(c => c.SiteId == id);
            if (hours is { } h) { var since = clock.GetUtcNow().AddHours(-Math.Clamp(h, 1, 24 * 30)); query = query.Where(c => c.CheckedAt >= since); }
            var rows = await query.OrderByDescending(c => c.CheckedAt).Take(Math.Clamp(limit ?? (hours is null ? 50 : 500), 1, 1000)).ToListAsync(ct);
            return Results.Ok(rows.Select(c => new CheckDto(c.CheckedAt, c.IsUp, c.StatusCode, c.ResponseMs, c.SslDaysLeft, c.Error,
                c.Details is null ? null : JsonDocument.Parse(c.Details).RootElement.Clone())));
        });

        g.MapGet("/{id:guid}/incidents", async (Guid id, ClaimsPrincipal me, AppDbContext db, CancellationToken ct) =>
        {
            if (await FindAsync(db, id, me, ct, track: false) is null) return Results.NotFound();
            var rows = await db.Incidents.AsNoTracking().Where(i => i.SiteId == id)
                .OrderByDescending(i => i.StartedAt).Take(100).ToListAsync(ct);
            return Results.Ok(rows.Select(i => new IncidentDto(i.Id, i.StartedAt, i.ResolvedAt,
                i.Duration is { } d ? (int)Math.Round(d.TotalMinutes) : null, i.Cause)));
        });

        g.MapGet("/{id:guid}/dns", async (Guid id, ClaimsPrincipal me, AppDbContext db, CancellationToken ct) =>
        {
            var site = await FindAsync(db, id, me, ct, track: false);
            if (site is null) return Results.NotFound();
            var host = new Uri(site.Url).IdnHost;
            IPAddress[] addresses;
            try { addresses = await Dns.GetHostAddressesAsync(host, ct); }
            catch (SocketException) { addresses = Array.Empty<IPAddress>(); }
            var records = addresses.Distinct()
                .OrderBy(a => a.AddressFamily == AddressFamily.InterNetworkV6)
                .Select(a => new DnsRecordDto(a.AddressFamily == AddressFamily.InterNetworkV6 ? "AAAA" : "A", a.ToString()))
                .ToList();
            return Results.Ok(new DnsDto(host, records));
        });

        return g;
    }

    private static Task<Site?> FindAsync(AppDbContext db, Guid id, ClaimsPrincipal me, CancellationToken ct, bool track = true)
    {
        var userId = me.UserId();
        var q = track ? db.Sites : db.Sites.AsNoTracking();
        return q.SingleOrDefaultAsync(s => s.Id == id && s.UserId == userId, ct);
    }

    private static Dictionary<string, string[]> Apply(Site site, string? name, string? url, int interval, bool active, bool creating)
    {
        var errors = new Dictionary<string, string[]>();
        name = (name ?? "").Trim();
        url = (url ?? "").Trim();
        if (name.Length is 0 or > 120) errors["name"] = new[] { "Give the site a name (up to 120 characters)." };
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) || string.IsNullOrEmpty(uri.Host))
            errors["url"] = new[] { "Enter a full address starting with http:// or https://." };
        else if (uri.IsLoopback || (IPAddress.TryParse(uri.Host.Trim('[', ']'), out var ip) && !SiteProbe.IsPublic(ip)))
            errors["url"] = new[] { "Private or internal addresses can't be monitored." };
        if (!Intervals.Contains(interval) && (creating || interval != site.CheckIntervalMinutes))
            errors["check_interval_minutes"] = new[] { $"Choose one of: {string.Join(", ", Intervals)} minutes." };
        if (errors.Count > 0) return errors;

        site.Name = name;
        site.Url = url;
        site.CheckIntervalMinutes = interval;
        site.IsActive = active;
        return errors;
    }

    private static SiteSummaryDto ToDto(Site s, double? uptime, int? avg, int open) =>
        new(s.Id, s.Name, s.Url, s.IsUp, s.LastCheckedAt, uptime, avg, open, s.CheckIntervalMinutes, s.IsActive,
            s.LastStatusCode, s.LastResponseMs, s.SslDaysLeft, s.LastError, s.CreatedAt,
            s.LatestDetails is null ? null : JsonDocument.Parse(s.LatestDetails).RootElement.Clone());

    private static async Task<List<SiteSummaryDto>> SummariseAsync(AppDbContext db, TimeProvider clock, IReadOnlyCollection<Site> sites, CancellationToken ct)
    {
        var ids = sites.Select(s => s.Id).ToList();
        var since = clock.GetUtcNow().AddHours(-24);
        var checks = await db.Checks.AsNoTracking()
            .Where(c => ids.Contains(c.SiteId) && c.CheckedAt >= since)
            .Select(c => new { c.SiteId, c.IsUp, c.ResponseMs })
            .ToListAsync(ct);
        var open = await db.Incidents.AsNoTracking()
            .Where(i => ids.Contains(i.SiteId) && i.ResolvedAt == null)
            .GroupBy(i => i.SiteId).Select(x => new { x.Key, Count = x.Count() })
            .ToDictionaryAsync(x => x.Key, x => x.Count, ct);

        return sites.Select(s =>
        {
            var mine = checks.Where(c => c.SiteId == s.Id).ToList();
            double? uptime = mine.Count == 0 ? null : Math.Round(100.0 * mine.Count(c => c.IsUp) / mine.Count, 2);
            var times = mine.Where(c => c.ResponseMs.HasValue).Select(c => c.ResponseMs!.Value).ToList();
            int? avg = times.Count == 0 ? null : (int)Math.Round(times.Average());
            return ToDto(s, uptime, avg, open.GetValueOrDefault(s.Id));
        }).ToList();
    }
}
