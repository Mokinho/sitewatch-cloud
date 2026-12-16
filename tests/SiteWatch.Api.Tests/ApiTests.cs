using System.Net;
using System.Net.Http.Json;
using SiteWatch.Api.Endpoints;
using SiteWatch.Api.Events;
using SiteWatch.Api.Services;
using Xunit;

namespace SiteWatch.Api.Tests;

public class AuthTests : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _f;
    public AuthTests(ApiFactory f) => _f = f;

    [Fact]
    public async Task Health_is_ok()
    {
        var res = await _f.CreateClient().GetAsync("/health");
        Assert.Equal(HttpStatusCode.OK, res.StatusCode);
    }

    [Fact]
    public async Task Register_then_me_returns_the_user()
    {
        var client = await _f.SignedInClientAsync("me@example.com");
        var me = await client.GetFromJsonAsync<Dictionary<string, object>>("/api/me");
        Assert.Equal("me@example.com", me!["email"].ToString());
    }

    [Fact]
    public async Task Register_rejects_short_password_and_duplicate_email()
    {
        var client = _f.CreateClient();
        var weak = await client.PostAsJsonAsync("/api/auth/register", new CredentialsDto("weak@example.com", "short"));
        Assert.Equal(HttpStatusCode.BadRequest, weak.StatusCode);

        await _f.SignedInClientAsync("dupe@example.com");
        var again = await client.PostAsJsonAsync("/api/auth/register", new CredentialsDto("DUPE@example.com", "another-long-password"));
        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
    }

    [Fact]
    public async Task Login_rejects_wrong_password()
    {
        await _f.SignedInClientAsync("login@example.com", "the-right-password");
        var res = await _f.CreateClient().PostAsJsonAsync("/api/auth/login", new CredentialsDto("login@example.com", "the-wrong-password"));
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);

        var ok = await _f.CreateClient().PostAsJsonAsync("/api/auth/login", new CredentialsDto("login@example.com", "the-right-password"));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
    }
}

public class SiteTests : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _f;
    public SiteTests(ApiFactory f) => _f = f;

    [Fact]
    public async Task Sites_need_sign_in()
    {
        var res = await _f.CreateClient().GetAsync("/api/sites");
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
    }

    [Fact]
    public async Task Create_rejects_bad_url_and_lists_only_my_sites()
    {
        var mine = await _f.SignedInClientAsync("owner@example.com");
        var other = await _f.SignedInClientAsync("other@example.com");

        var bad = await mine.PostAsJsonAsync("/api/sites", new CreateSiteDto("Bad", "not-a-url"));
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);

        var created = await mine.PostAsJsonAsync("/api/sites", new CreateSiteDto("Portfolio", "https://mokinho.github.io"));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        await other.PostAsJsonAsync("/api/sites", new CreateSiteDto("Someone else", "https://example.org"));

        var list = await mine.GetFromJsonAsync<List<SiteSummaryDto>>("/api/sites");
        var site = Assert.Single(list!);
        Assert.Equal("Portfolio", site.Name);
        Assert.Null(site.IsUp);
    }

    [Fact]
    public async Task Cannot_delete_someone_elses_site()
    {
        var mine = await _f.SignedInClientAsync("a@example.com");
        var other = await _f.SignedInClientAsync("b@example.com");
        var created = await (await mine.PostAsJsonAsync("/api/sites", new CreateSiteDto("A", "https://a.example"))).Content.ReadFromJsonAsync<SiteSummaryDto>();

        var res = await other.DeleteAsync($"/api/sites/{created!.Id}");
        Assert.Equal(HttpStatusCode.NotFound, res.StatusCode);
    }
}

public class CheckerFlowTests : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _f;
    public CheckerFlowTests(ApiFactory f) => _f = f;

    [Fact]
    public async Task Checker_endpoints_need_the_key()
    {
        var res = await _f.CreateClient().GetAsync("/api/checker/targets");
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
    }

    [Fact]
    public async Task Down_then_up_opens_and_resolves_an_incident_and_publishes_events()
    {
        var user = await _f.SignedInClientAsync("flow@example.com");
        var site = await (await user.PostAsJsonAsync("/api/sites", new CreateSiteDto("Shop", "https://shop.example"))).Content.ReadFromJsonAsync<SiteSummaryDto>();
        var checker = _f.CheckerClient();

        var targets = await checker.GetFromJsonAsync<List<TargetDto>>("/api/checker/targets");
        Assert.Contains(targets!, t => t.SiteId == site!.Id);

        var t0 = DateTimeOffset.UtcNow.AddMinutes(-10);
        var down = await checker.PostAsJsonAsync("/api/checker/results", new[]
        {
            new CheckResultDto(site!.Id, t0, false, 503, 900, 40, null)
        });
        var downSummary = await down.Content.ReadFromJsonAsync<IngestSummary>();
        Assert.Equal(1, downSummary!.Opened);

        var up = await checker.PostAsJsonAsync("/api/checker/results", new[]
        {
            new CheckResultDto(site.Id, t0.AddMinutes(6), true, 200, 300, 40, null)
        });
        var upSummary = await up.Content.ReadFromJsonAsync<IngestSummary>();
        Assert.Equal(1, upSummary!.Resolved);

        var incidents = await user.GetFromJsonAsync<List<IncidentDto>>($"/api/sites/{site.Id}/incidents");
        var incident = Assert.Single(incidents!);
        Assert.Equal("HTTP 503", incident.Cause);
        Assert.Equal(6, incident.DurationMinutes);

        var summary = Assert.Single((await user.GetFromJsonAsync<List<SiteSummaryDto>>("/api/sites"))!);
        Assert.True(summary.IsUp);
        Assert.Equal(50, summary.Uptime24h);
        Assert.Equal(600, summary.AvgResponseMs24h);

        var mine = _f.Publisher.Events.Where(e => e.SiteId == site.Id).Select(e => e.Type).ToList();
        Assert.Equal(new[] { SiteEvent.Down, SiteEvent.Recovered }, mine);
    }

    [Fact]
    public async Task Repeated_down_results_keep_one_open_incident()
    {
        var user = await _f.SignedInClientAsync("repeat@example.com");
        var site = await (await user.PostAsJsonAsync("/api/sites", new CreateSiteDto("Blog", "https://blog.example"))).Content.ReadFromJsonAsync<SiteSummaryDto>();
        var t0 = DateTimeOffset.UtcNow.AddMinutes(-30);

        var res = await _f.CheckerClient().PostAsJsonAsync("/api/checker/results", new[]
        {
            new CheckResultDto(site!.Id, t0, false, null, null, null, "Timeout"),
            new CheckResultDto(site.Id, t0.AddMinutes(5), false, null, null, null, "Timeout"),
            new CheckResultDto(Guid.NewGuid(), t0, true, 200, 100, 90, null)
        });
        var summary = await res.Content.ReadFromJsonAsync<IngestSummary>();
        Assert.Equal(2, summary!.Accepted);
        Assert.Equal(1, summary.Unknown);
        Assert.Equal(1, summary.Opened);
    }
}

public class UnitTests
{
    [Fact]
    public void Password_hash_verifies_and_rejects()
    {
        var hash = PasswordHasher.Hash("s3cret-password");
        Assert.True(PasswordHasher.Verify("s3cret-password", hash));
        Assert.False(PasswordHasher.Verify("wrong-password", hash));
        Assert.NotEqual(hash, PasswordHasher.Hash("s3cret-password"));
    }

    [Fact]
    public void Webhook_signature_is_stable_hex()
    {
        var a = WebhookEventPublisher.Sign("{\"x\":1}", "secret");
        Assert.Equal(a, WebhookEventPublisher.Sign("{\"x\":1}", "secret"));
        Assert.Equal(64, a.Length);
        Assert.NotEqual(a, WebhookEventPublisher.Sign("{\"x\":2}", "secret"));
    }
}
