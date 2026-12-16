using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Amazon.SQS;
using Amazon.SQS.Model;
using Azure.Storage.Queues;

namespace SiteWatch.Api.Events;

/// <summary>Something the notifier should hear about: a site went down or came back.</summary>
public record SiteEvent(string Type, Guid SiteId, string SiteName, string Url, DateTimeOffset At, string Detail)
{
    public const string Down = "site.down";
    public const string Recovered = "site.recovered";
    public const string DnsChanged = "site.dns_changed";
}

public interface IEventPublisher
{
    Task PublishAsync(SiteEvent e, CancellationToken ct = default);
}

public class EventOptions
{
    /// <summary>log | webhook | sqs | azurequeue</summary>
    public string Provider { get; set; } = "log";
    public string? WebhookUrl { get; set; }
    public string? WebhookSecret { get; set; }
    /// <summary>For SQS: the queue URL. LocalStack: http://localstack:4566/000000000000/sitewatch-events</summary>
    public string? QueueUrl { get; set; }
    /// <summary>For SQS on LocalStack: http://localstack:4566. Leave empty for real AWS.</summary>
    public string? ServiceUrl { get; set; }
    /// <summary>For Azure Queue Storage. Azurite: UseDevelopmentStorage=true</summary>
    public string? AzureConnectionString { get; set; }
    public string QueueName { get; set; } = "sitewatch-events";
    /// <summary>AWS region used to sign SQS requests (needed when ServiceUrl points at LocalStack).</summary>
    public string? Region { get; set; }
}

internal static class EventJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web);
    public static string Serialize(SiteEvent e) => JsonSerializer.Serialize(e, Options);
}

/// <summary>Default: just log. Useful locally and in tests.</summary>
public class LogEventPublisher(ILogger<LogEventPublisher> log) : IEventPublisher
{
    public Task PublishAsync(SiteEvent e, CancellationToken ct = default)
    {
        log.LogInformation("Event {Type} for {Site} ({Url}): {Detail}", e.Type, e.SiteName, e.Url, e.Detail);
        return Task.CompletedTask;
    }
}

/// <summary>POSTs the event to the Node notifier, signed with HMAC-SHA256 so the notifier can trust it.</summary>
public class WebhookEventPublisher(HttpClient http, EventOptions options, ILogger<WebhookEventPublisher> log) : IEventPublisher
{
    public async Task PublishAsync(SiteEvent e, CancellationToken ct = default)
    {
        var body = EventJson.Serialize(e);
        using var req = new HttpRequestMessage(HttpMethod.Post, options.WebhookUrl)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json")
        };
        req.Headers.Add("X-SiteWatch-Signature", "sha256=" + Sign(body, options.WebhookSecret ?? ""));
        try
        {
            var res = await http.SendAsync(req, ct);
            if (!res.IsSuccessStatusCode) log.LogWarning("Notifier answered {Status} for {Type}", (int)res.StatusCode, e.Type);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            // A notifier outage must never fail check ingestion.
            log.LogWarning(ex, "Could not reach notifier for {Type}", e.Type);
        }
    }

    public static string Sign(string body, string secret)
    {
        var mac = HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(body));
        return Convert.ToHexString(mac).ToLowerInvariant();
    }
}

/// <summary>Sends events to Amazon SQS (or LocalStack for free local development).</summary>
public class SqsEventPublisher(IAmazonSQS sqs, EventOptions options, ILogger<SqsEventPublisher> log) : IEventPublisher
{
    public async Task PublishAsync(SiteEvent e, CancellationToken ct = default)
    {
        try
        {
            await sqs.SendMessageAsync(new SendMessageRequest(options.QueueUrl, EventJson.Serialize(e)), ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Like the webhook: a queue outage is logged, never turned into a failed check.
            log.LogError(ex, "Could not send {Type} to SQS", e.Type);
        }
    }
}

/// <summary>Sends events to Azure Queue Storage (or Azurite for free local development).</summary>
public class AzureQueueEventPublisher(QueueClient queue, ILogger<AzureQueueEventPublisher> log) : IEventPublisher
{
    public async Task PublishAsync(SiteEvent e, CancellationToken ct = default)
    {
        try
        {
            await queue.CreateIfNotExistsAsync(cancellationToken: ct);
            await queue.SendMessageAsync(Convert.ToBase64String(Encoding.UTF8.GetBytes(EventJson.Serialize(e))), ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log.LogError(ex, "Could not send {Type} to Azure Queue Storage", e.Type);
        }
    }
}

public static class EventServiceCollectionExtensions
{
    public static IServiceCollection AddSiteEvents(this IServiceCollection services, IConfiguration config)
    {
        var options = config.GetSection("Events").Get<EventOptions>() ?? new EventOptions();
        services.AddSingleton(options);

        switch (options.Provider.ToLowerInvariant())
        {
            case "webhook":
                services.AddHttpClient<IEventPublisher, WebhookEventPublisher>(c => c.Timeout = TimeSpan.FromSeconds(10));
                break;
            case "sqs":
                services.AddSingleton<IAmazonSQS>(_ =>
                {
                    var cfg = new AmazonSQSConfig();
                    var region = options.Region ?? Environment.GetEnvironmentVariable("AWS_REGION") ?? "ap-southeast-1";
                    if (!string.IsNullOrEmpty(options.ServiceUrl))
                    {
                        cfg.ServiceURL = options.ServiceUrl;
                        cfg.AuthenticationRegion = region;
                    }
                    else cfg.RegionEndpoint = Amazon.RegionEndpoint.GetBySystemName(region);
                    return new AmazonSQSClient(cfg);
                });
                services.AddSingleton<IEventPublisher, SqsEventPublisher>();
                break;
            case "azurequeue":
                services.AddSingleton(_ => new QueueClient(options.AzureConnectionString, options.QueueName));
                services.AddSingleton<IEventPublisher, AzureQueueEventPublisher>();
                break;
            default:
                services.AddSingleton<IEventPublisher, LogEventPublisher>();
                break;
        }
        return services;
    }
}
