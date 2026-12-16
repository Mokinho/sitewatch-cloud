using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Data;
using SiteWatch.Api.Domain;
using SiteWatch.Api.Events;

namespace SiteWatch.Api.Services;

public record CheckResultDto(Guid SiteId, DateTimeOffset CheckedAt, bool IsUp, int? StatusCode, int? ResponseMs, int? SslDaysLeft, string? Error, JsonElement? Details = null);

public record IngestSummary(int Accepted, int Unknown, int Opened, int Resolved);

/// <summary>
/// Stores check results from the checker, opens an incident when a site goes down and
/// resolves it when the site comes back, and publishes an event for each change.
/// </summary>
public class CheckIngestService(AppDbContext db, IEventPublisher events)
{
    public async Task<IngestSummary> IngestAsync(IReadOnlyList<CheckResultDto> results, CancellationToken ct = default)
    {
        var ids = results.Select(r => r.SiteId).Distinct().ToList();
        var sites = await db.Sites.Where(s => ids.Contains(s.Id)).ToDictionaryAsync(s => s.Id, ct);
        var open = await db.Incidents.Where(i => ids.Contains(i.SiteId) && i.ResolvedAt == null)
                                     .ToDictionaryAsync(i => i.SiteId, ct);

        int accepted = 0, unknown = 0, opened = 0, resolved = 0;
        var outbox = new List<SiteEvent>();

        foreach (var raw in results.OrderBy(r => r.CheckedAt))
        {
            var r = raw with { CheckedAt = raw.CheckedAt.ToUniversalTime() };
            if (!sites.TryGetValue(r.SiteId, out var site)) { unknown++; continue; }
            accepted++;

            db.Checks.Add(new Check
            {
                SiteId = r.SiteId, CheckedAt = r.CheckedAt, IsUp = r.IsUp, StatusCode = r.StatusCode,
                ResponseMs = r.ResponseMs, SslDaysLeft = r.SslDaysLeft,
                Error = r.Error is { Length: > 500 } e ? e[..500] : r.Error,
                Details = r.Details is { ValueKind: JsonValueKind.Object } d ? d.GetRawText() : null
            });
            site.IsUp = r.IsUp;
            site.LastCheckedAt = r.CheckedAt;
            site.LastStatusCode = r.StatusCode;
            site.LastResponseMs = r.ResponseMs;
            site.LastError = r.Error is { Length: > 500 } le ? le[..500] : r.Error;
            if (r.SslDaysLeft.HasValue) site.SslDaysLeft = r.SslDaysLeft;
            if (r.Details is { ValueKind: JsonValueKind.Object } details)
            {
                var merged = DetailsMerger.Merge(site.LatestDetails, details, r.CheckedAt);
                site.LatestDetails = merged.Json;
                if (merged.DnsChange is { } change)
                    outbox.Add(new SiteEvent(SiteEvent.DnsChanged, site.Id, site.Name, site.Url, r.CheckedAt, change));
            }

            if (!r.IsUp && !open.ContainsKey(site.Id))
            {
                var cause = r.Error ?? (r.StatusCode is { } code ? $"HTTP {code}" : "Unreachable");
                var incident = new Incident { SiteId = site.Id, StartedAt = r.CheckedAt, Cause = cause };
                db.Incidents.Add(incident);
                open[site.Id] = incident;
                opened++;
                outbox.Add(new SiteEvent(SiteEvent.Down, site.Id, site.Name, site.Url, r.CheckedAt, cause));
            }
            else if (r.IsUp && open.Remove(site.Id, out var openIncident))
            {
                openIncident.ResolvedAt = r.CheckedAt;
                resolved++;
                var mins = Math.Max(1, (int)Math.Round((r.CheckedAt - openIncident.StartedAt).TotalMinutes));
                outbox.Add(new SiteEvent(SiteEvent.Recovered, site.Id, site.Name, site.Url, r.CheckedAt, $"Back up after {mins} min"));
            }
        }

        await db.SaveChangesAsync(ct);
        // Publish only after the database has the change, so the notifier never reports something we didn't store.
        foreach (var e in outbox) await events.PublishAsync(e, ct);

        return new IngestSummary(accepted, unknown, opened, resolved);
    }
}
