using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Data;
using SiteWatch.Api.Services;

namespace SiteWatch.Api.Endpoints;

public record TargetDto(Guid SiteId, string Url);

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

        g.MapGet("/targets", async (AppDbContext db, CancellationToken ct) =>
            await db.Sites.AsNoTracking().OrderBy(s => s.Id).Select(s => new TargetDto(s.Id, s.Url)).ToListAsync(ct));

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
