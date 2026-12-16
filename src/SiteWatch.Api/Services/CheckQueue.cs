using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Data;

namespace SiteWatch.Api.Services;

/// <summary>
/// Sites waiting for an immediate check (just added, address changed, or resumed), so they
/// don't sit on "Pending" until the scheduled checker's next run.
/// </summary>
public interface ICheckQueue
{
    void Enqueue(Guid siteId);
    ChannelReader<Guid> Reader { get; }
}

public class CheckQueue : ICheckQueue
{
    // Bounded so a burst of requests can't grow memory without limit; extra requests are simply dropped
    // (the scheduled checker still covers those sites).
    private readonly Channel<Guid> _channel = Channel.CreateBounded<Guid>(new BoundedChannelOptions(500)
    {
        FullMode = BoundedChannelFullMode.DropWrite,
        SingleReader = false,
    });

    public void Enqueue(Guid siteId) => _channel.Writer.TryWrite(siteId);
    public ChannelReader<Guid> Reader => _channel.Reader;
}

/// <summary>Runs queued checks in the background, a few at a time.</summary>
public class CheckQueueWorker(ICheckQueue queue, IServiceScopeFactory scopes, ILogger<CheckQueueWorker> log) : BackgroundService
{
    private const int Parallel = 4;

    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        Task.WhenAll(Enumerable.Range(0, Parallel).Select(_ => WorkAsync(stoppingToken)));

    private async Task WorkAsync(CancellationToken ct)
    {
        await foreach (var siteId in queue.Reader.ReadAllAsync(ct))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                var site = await db.Sites.AsNoTracking().SingleOrDefaultAsync(s => s.Id == siteId, ct);
                if (site is null || !site.IsActive) continue;

                var result = await scope.ServiceProvider.GetRequiredService<ISiteProbe>().ProbeAsync(site.Id, site.Url, ct);
                await scope.ServiceProvider.GetRequiredService<CheckIngestService>().IngestAsync(new[] { result }, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                log.LogWarning(ex, "Immediate check of site {SiteId} failed", siteId);
            }
        }
    }
}
