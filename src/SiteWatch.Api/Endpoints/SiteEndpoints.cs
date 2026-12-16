using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Data;
using SiteWatch.Api.Domain;
using SiteWatch.Api.Services;

namespace SiteWatch.Api.Endpoints;

public record CreateSiteDto(string Name, string Url);
public record SiteSummaryDto(Guid Id, string Name, string Url, bool? IsUp, DateTimeOffset? LastCheckedAt, double? Uptime24h, int? AvgResponseMs24h, int OpenIncidents);
public record CheckDto(DateTimeOffset CheckedAt, bool IsUp, int? StatusCode, int? ResponseMs, int? SslDaysLeft, string? Error, JsonElement? Details);
public record IncidentDto(long Id, DateTimeOffset StartedAt, DateTimeOffset? ResolvedAt, int? DurationMinutes, string Cause);

public static class SiteEndpoints
{
    public static RouteGroupBuilder MapSites(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/sites").WithTags("Sites").RequireAuthorization();

        g.MapGet("/", async (ClaimsPrincipal me, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            var userId = me.UserId();
            var since = clock.GetUtcNow().AddHours(-24);
            var sites = await db.Sites.AsNoTracking().Where(s => s.UserId == userId).OrderBy(s => s.Name).ToListAsync(ct);
            var ids = sites.Select(s => s.Id).ToList();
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
                return new SiteSummaryDto(s.Id, s.Name, s.Url, s.IsUp, s.LastCheckedAt, uptime, avg, open.GetValueOrDefault(s.Id));
            });
        });

        g.MapPost("/", async (CreateSiteDto dto, ClaimsPrincipal me, AppDbContext db, CancellationToken ct) =>
        {
            var name = (dto.Name ?? "").Trim();
            var url = (dto.Url ?? "").Trim();
            var errors = new Dictionary<string, string[]>();
            if (name.Length is 0 or > 120) errors["name"] = new[] { "Give the site a name (up to 120 characters)." };
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
                errors["url"] = new[] { "Enter a full address starting with http:// or https://." };
            if (errors.Count > 0) return Results.ValidationProblem(errors);

            var userId = me.UserId();
            if (await db.Sites.AnyAsync(s => s.UserId == userId && s.Url == url, ct))
                return Results.Problem("You're already watching this address.", statusCode: StatusCodes.Status409Conflict);

            var site = new Site { UserId = userId, Name = name, Url = url };
            db.Sites.Add(site);
            await db.SaveChangesAsync(ct);
            return Results.Created($"/api/sites/{site.Id}", new SiteSummaryDto(site.Id, site.Name, site.Url, null, null, null, null, 0));
        });

        g.MapDelete("/{id:guid}", async (Guid id, ClaimsPrincipal me, AppDbContext db, CancellationToken ct) =>
        {
            var userId = me.UserId();
            var site = await db.Sites.SingleOrDefaultAsync(s => s.Id == id && s.UserId == userId, ct);
            if (site is null) return Results.NotFound();
            db.Sites.Remove(site);
            await db.SaveChangesAsync(ct);
            return Results.NoContent();
        });

        g.MapGet("/{id:guid}/checks", async (Guid id, int? limit, ClaimsPrincipal me, AppDbContext db, CancellationToken ct) =>
        {
            var userId = me.UserId();
            if (!await db.Sites.AnyAsync(s => s.Id == id && s.UserId == userId, ct)) return Results.NotFound();
            var take = Math.Clamp(limit ?? 50, 1, 500);
            var rows = await db.Checks.AsNoTracking().Where(c => c.SiteId == id)
                .OrderByDescending(c => c.CheckedAt).Take(take)
                .ToListAsync(ct);
            return Results.Ok(rows.Select(c => new CheckDto(c.CheckedAt, c.IsUp, c.StatusCode, c.ResponseMs, c.SslDaysLeft, c.Error,
                c.Details is null ? null : JsonDocument.Parse(c.Details).RootElement.Clone())));
        });

        g.MapGet("/{id:guid}/incidents", async (Guid id, ClaimsPrincipal me, AppDbContext db, CancellationToken ct) =>
        {
            var userId = me.UserId();
            if (!await db.Sites.AnyAsync(s => s.Id == id && s.UserId == userId, ct)) return Results.NotFound();
            var rows = await db.Incidents.AsNoTracking().Where(i => i.SiteId == id)
                .OrderByDescending(i => i.StartedAt).Take(100).ToListAsync(ct);
            return Results.Ok(rows.Select(i => new IncidentDto(i.Id, i.StartedAt, i.ResolvedAt,
                i.Duration is { } d ? (int)Math.Round(d.TotalMinutes) : null, i.Cause)));
        });

        return g;
    }
}
