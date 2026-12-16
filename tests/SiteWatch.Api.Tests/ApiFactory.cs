using System.Net.Http.Headers;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using SiteWatch.Api.Endpoints;
using SiteWatch.Api.Events;
using SiteWatch.Api.Services;

namespace SiteWatch.Api.Tests;

/// <summary>Records published events instead of sending them anywhere.</summary>
public class RecordingPublisher : IEventPublisher
{
    public List<SiteEvent> Events { get; } = new();
    public Task PublishAsync(SiteEvent e, CancellationToken ct = default) { lock (Events) Events.Add(e); return Task.CompletedTask; }
}

/// <summary>Stands in for real network checks so tests are fast and offline.</summary>
public class FakeProbe : ISiteProbe
{
    public CheckResultDto? Next { get; set; }
    public Task<CheckResultDto> ProbeAsync(Guid siteId, string url, CancellationToken ct = default) =>
        Task.FromResult((Next ?? new CheckResultDto(siteId, DateTimeOffset.UtcNow, true, 200, 123, 60, null)) with { SiteId = siteId });
}

/// <summary>Spins up the real API in memory with its own database for each test class.</summary>
public class ApiFactory : WebApplicationFactory<Program>
{
    public const string CheckerKey = "test-checker-key";
    public RecordingPublisher Publisher { get; } = new();
    public FakeProbe Probe { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("Database:InMemoryName", "tests-" + Guid.NewGuid());
        builder.UseSetting("Checker:Key", CheckerKey);
        builder.UseSetting("Checks:CheckOnAdd", "false");
        builder.UseSetting("Jwt:Key", "test-signing-key-that-is-long-enough-123456");
        builder.ConfigureTestServices(s =>
        {
            s.AddSingleton<IEventPublisher>(Publisher);
            s.AddSingleton<ISiteProbe>(Probe);
        });
    }

    public async Task<HttpClient> SignedInClientAsync(string email = "faiq@example.com", string password = "correct-horse-battery")
    {
        var client = CreateClient();
        var res = await client.PostAsJsonAsync("/api/auth/register", new CredentialsDto(email, password));
        res.EnsureSuccessStatusCode();
        var token = (await res.Content.ReadFromJsonAsync<TokenDto>())!.Token;
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    public HttpClient CheckerClient()
    {
        var client = CreateClient();
        client.DefaultRequestHeaders.Add(CheckerEndpoints.Header, CheckerKey);
        return client;
    }
}
