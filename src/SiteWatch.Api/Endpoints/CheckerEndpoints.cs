using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Data;
using SiteWatch.Api.Services;

namespace SiteWatch.Api.Endpoints;

public record TargetDto(Guid SiteId, string Url, int CheckIntervalMinutes);

/// <summary>Machine-to-machine endpoints for the Python checker, protected by a shared key in the X-Checker-Key header.</summary>
public static class CheckerEndpoints
{
    public const string Header = "X-Checker-Key";

    public static RouteGroupBuilder MapChecker(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/checker").WithTags("Checker").AddEndpointFilter(async (ctx, next) =>
        {
            var expected = ctx.HttpContext.RequestServices.GetRequiredService<IConfiguration>()["Checker:Key"];
            var given = ctx.HttpContext.Request.Headers[Header].ToString();
            if (string.IsNullOrEmpty(expected) || !FixedEquals(given, expected)) return Results.Unauthorized();
            return await next(ctx);
        });

        // Active sites whose interval has passed. ?all=true returns every active site (useful for a manual run).
        g.MapGet("/targets", async (bool? all, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            var now = clock.GetUtcNow();
            var sites = await db.Sites.AsNoTracking().Where(s => s.IsActive)
                .Select(s => new { s.Id, s.Url, s.CheckIntervalMinutes, s.LastCheckedAt }).ToListAsync(ct);
            // One minute of slack so a cron that fires slightly early still picks the site up.
            return sites.Where(s => all == true || s.LastCheckedAt is null || s.LastCheckedAt <= now.AddMinutes(1 - s.CheckIntervalMinutes))
                .OrderBy(s => s.LastCheckedAt ?? DateTimeOffset.MinValue)
                .Select(s => new TargetDto(s.Id, s.Url, s.CheckIntervalMinutes)).ToList();
        });

        g.MapPost("/results", async (List<CheckResultDto> results, CheckIngestService ingest, CancellationToken ct) =>
        {
            if (results.Count is 0 or > 1000) return Results.BadRequest(new { error = "Send between 1 and 1000 results." });
            return Results.Ok(await ingest.IngestAsync(results, ct));
        });

        return g;
    }

    private static bool FixedEquals(string a, string b) =>
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));
}
