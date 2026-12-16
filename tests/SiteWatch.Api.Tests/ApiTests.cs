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
        Assert.Contains("\"database\":\"in-memory\"", await res.Content.ReadAsStringAsync());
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
        // Same vector as the Node notifier's test, so both sides provably agree.
        Assert.Equal("83830743d86527ff1b7e251328e56b070f2c790ca81199bdf5c31ff65fc919eb", a);
        Assert.NotEqual(a, WebhookEventPublisher.Sign("{\"x\":2}", "secret"));
    }
}

public class DashboardTests : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _f;
    public DashboardTests(ApiFactory f) => _f = f;

    private static async Task<SiteSummaryDto> AddAsync(HttpClient c, string name, string url, int? interval = null)
    {
        var res = await c.PostAsJsonAsync("/api/sites", new CreateSiteDto(name, url, interval));
        res.EnsureSuccessStatusCode();
        return (await res.Content.ReadFromJsonAsync<SiteSummaryDto>())!;
    }

    [Fact]
    public async Task Register_with_name_returns_the_user()
    {
        var res = await _f.CreateClient().PostAsJsonAsync("/api/auth/register", new RegisterDto("named@example.com", "long-enough-password", "Faiq"));
        var token = await res.Content.ReadFromJsonAsync<TokenDto>();
        Assert.Equal("Faiq", token!.User.Name);
    }

    [Fact]
    public async Task Meta_lists_intervals()
    {
        var meta = await _f.CreateClient().GetFromJsonAsync<MetaDto>("/api/meta");
        Assert.Contains(20, meta!.Intervals);
        Assert.Equal(20, meta.DefaultInterval);
    }

    [Fact]
    public async Task Rejects_private_addresses_and_bad_intervals()
    {
        var c = await _f.SignedInClientAsync("guard@example.com");
        foreach (var url in new[] { "http://127.0.0.1", "http://localhost:8080", "http://169.254.169.254/latest", "http://10.0.0.5", "http://[::1]/" })
        {
            var res = await c.PostAsJsonAsync("/api/sites", new CreateSiteDto("Internal", url));
            Assert.Equal(HttpStatusCode.BadRequest, res.StatusCode);
        }
        var odd = await c.PostAsJsonAsync("/api/sites", new CreateSiteDto("Odd", "https://odd.example", 7));
        Assert.Equal(HttpStatusCode.BadRequest, odd.StatusCode);
    }

    [Fact]
    public async Task Edit_pause_and_summary()
    {
        var c = await _f.SignedInClientAsync("edit@example.com");
        var a = await AddAsync(c, "Alpha", "https://alpha.example", 20);
        var b = await AddAsync(c, "Beta", "https://beta.example");

        var patched = await (await c.PatchAsJsonAsync($"/api/sites/{a.Id}", new UpdateSiteDto("Alpha Shop", null, 30, null))).Content.ReadFromJsonAsync<SiteSummaryDto>();
        Assert.Equal("Alpha Shop", patched!.Name);
        Assert.Equal(30, patched.CheckIntervalMinutes);

        await c.PatchAsJsonAsync($"/api/sites/{b.Id}", new UpdateSiteDto(null, null, null, false));
        var targets = await _f.CheckerClient().GetFromJsonAsync<List<TargetDto>>("/api/checker/targets");
        Assert.Contains(targets!, t => t.SiteId == a.Id);
        Assert.DoesNotContain(targets!, t => t.SiteId == b.Id);

        var paused = await c.PostAsync($"/api/sites/{b.Id}/check", null);
        Assert.Equal(HttpStatusCode.Conflict, paused.StatusCode);

        var summary = await c.GetFromJsonAsync<SummaryDto>("/api/summary");
        Assert.Equal(2, summary!.Sites);
        Assert.Equal(1, summary.Paused);
    }

    [Fact]
    public async Task Check_now_stores_the_result_and_takes_site_out_of_the_due_list()
    {
        var c = await _f.SignedInClientAsync("now@example.com");
        var site = await AddAsync(c, "Now", "https://now.example");
        _f.Probe.Next = new CheckResultDto(site.Id, DateTimeOffset.UtcNow, true, 200, 240, 9, null);

        var after = await (await c.PostAsync($"/api/sites/{site.Id}/check", null)).Content.ReadFromJsonAsync<SiteSummaryDto>();
        Assert.True(after!.IsUp);
        Assert.Equal(200, after.LastStatusCode);
        Assert.Equal(9, after.SslDaysLeft);

        var targets = await _f.CheckerClient().GetFromJsonAsync<List<TargetDto>>("/api/checker/targets");
        Assert.DoesNotContain(targets!, t => t.SiteId == site.Id);

        var history = await c.GetFromJsonAsync<List<CheckDto>>($"/api/sites/{site.Id}/checks?hours=24");
        Assert.Single(history!);
        var summary = await c.GetFromJsonAsync<SummaryDto>("/api/summary");
        Assert.Equal(1, summary!.SslExpiringSoon);
        _f.Probe.Next = null;
    }

    [Theory]
    [InlineData("8.8.8.8", true)]
    [InlineData("10.1.2.3", false)]
    [InlineData("172.20.0.1", false)]
    [InlineData("192.168.1.1", false)]
    [InlineData("169.254.169.254", false)]
    [InlineData("100.64.0.1", false)]
    [InlineData("::1", false)]
    [InlineData("fd00::1", false)]
    [InlineData("2606:4700:4700::1111", true)]
    public void Public_address_check(string ip, bool expected) =>
        Assert.Equal(expected, SiteProbe.IsPublic(System.Net.IPAddress.Parse(ip)));
}

public class DetailsTests : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _f;
    public DetailsTests(ApiFactory f) => _f = f;

    private static System.Text.Json.JsonElement Details(string ip, bool deep) => System.Text.Json.JsonDocument.Parse($$"""
    {
      "tier": "{{(deep ? "deep" : "fast")}}",
      "timing": { "dns": 5, "connect": 20, "tls": 30, "ttfb": 120, "total": 175 },
      "checks": {
        "http": { "status": "pass", "summary": "HTTP 200" },
        "dns":  { "status": "pass", "summary": "1 address", "data": { "records": { "A": ["{{ip}}"], "NS": ["ns1.host.net"] } } }
        {{(deep ? ",\"headers\": { \"status\": \"fail\", \"summary\": \"Grade F\" }, \"domain\": { \"status\": \"warn\", \"summary\": \"expires in 20 days\" }" : "")}}
      }
    }
    """).RootElement.Clone();

    [Fact]
    public async Task Keeps_deep_results_flags_dns_changes_and_counts_issues()
    {
        var user = await _f.SignedInClientAsync("details@example.com");
        var site = await (await user.PostAsJsonAsync("/api/sites", new CreateSiteDto("Corp", "https://corp.example"))).Content.ReadFromJsonAsync<SiteSummaryDto>();
        var checker = _f.CheckerClient();
        var t0 = DateTimeOffset.UtcNow.AddMinutes(-20);

        await checker.PostAsJsonAsync("/api/checker/results", new[] { new CheckResultDto(site!.Id, t0, true, 200, 175, 80, null, Details("203.0.113.10", deep: true)) });
        await checker.PostAsJsonAsync("/api/checker/results", new[] { new CheckResultDto(site.Id, t0.AddMinutes(10), true, 200, 160, 80, null, Details("198.51.100.7", deep: false)) });

        var after = (await user.GetFromJsonAsync<SiteSummaryDto>($"/api/sites/{site.Id}"))!;
        var checks = after.Details!.Value.GetProperty("checks");
        Assert.Equal("fail", checks.GetProperty("headers").GetProperty("status").GetString());   // kept from the deep run
        Assert.Equal("warn", checks.GetProperty("dns").GetProperty("status").GetString());
        Assert.Contains("203.0.113.10", checks.GetProperty("dns").GetProperty("summary").GetString());

        Assert.Contains(_f.Publisher.Events, e => e.SiteId == site.Id && e.Type == SiteEvent.DnsChanged);

        var summary = (await user.GetFromJsonAsync<SummaryDto>("/api/summary"))!;
        Assert.Equal(1, summary.Issues!["headers"]);
        Assert.Equal(1, summary.Issues["domain"]);
        Assert.Equal(1, summary.Issues["dns"]);
        Assert.False(summary.Issues.ContainsKey("http"));
    }

    [Fact]
    public void Same_dns_is_not_a_change()
    {
        var first = DetailsMerger.Merge(null, Details("203.0.113.10", true), DateTimeOffset.UtcNow);
        var second = DetailsMerger.Merge(first.Json, Details("203.0.113.10", false), DateTimeOffset.UtcNow);
        Assert.Null(second.DnsChange);
        Assert.Equal("pass", DetailsMerger.Statuses(second.Json)["dns"]);
    }
}

public class PostgresUrlTests
{
    [Fact]
    public void Converts_neon_urls()
    {
        var cs = SiteWatch.Api.Data.PostgresUrl.ToNpgsql("postgresql://faiq:p%40ss@ep-cool-1.ap-southeast-1.aws.neon.tech/sitewatch?sslmode=require&channel_binding=require");
        Assert.Contains("Host=ep-cool-1.ap-southeast-1.aws.neon.tech", cs);
        Assert.Contains("Database=sitewatch", cs);
        Assert.Contains("Username=faiq", cs);
        Assert.Contains("Password=p@ss", cs);
        Assert.Contains("SSL Mode=Require", cs);
        Assert.Equal("Host=x;Database=y", SiteWatch.Api.Data.PostgresUrl.ToNpgsql("Host=x;Database=y"));
        Assert.Null(SiteWatch.Api.Data.PostgresUrl.ToNpgsql(" "));
        // Regression: the empty value from appsettings.json must not win over DATABASE_URL.
        Assert.Equal("postgresql://x", SiteWatch.Api.Data.PostgresUrl.FirstSet("", "postgresql://x"));
        Assert.Equal("Host=a", SiteWatch.Api.Data.PostgresUrl.FirstSet("Host=a", "postgresql://x"));
    }
}

public class CheckOnAddFactory : ApiFactory
{
    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Checks:CheckOnAdd", "true");
    }
}

public class CheckOnAddTests : IClassFixture<CheckOnAddFactory>
{
    private readonly CheckOnAddFactory _f;
    public CheckOnAddTests(CheckOnAddFactory f) => _f = f;

    [Fact]
    public async Task New_site_is_checked_straight_away()
    {
        var c = await _f.SignedInClientAsync("instant@example.com");
        var site = await (await c.PostAsJsonAsync("/api/sites", new CreateSiteDto("Instant", "https://instant.example"))).Content.ReadFromJsonAsync<SiteSummaryDto>();

        SiteSummaryDto? now = null;
        for (var i = 0; i < 50 && now?.IsUp is null; i++)
        {
            await Task.Delay(100);
            now = await c.GetFromJsonAsync<SiteSummaryDto>($"/api/sites/{site!.Id}");
        }
        Assert.True(now!.IsUp);
        Assert.Equal(200, now.LastStatusCode);
    }
}

public class BotProtectionTests
{
    private static (HttpResponseMessage, string) Response(int code, string? server = null, string? mitigated = null)
    {
        var res = new HttpResponseMessage((System.Net.HttpStatusCode)code) { Content = new StringContent("") };
        if (server is not null) res.Headers.TryAddWithoutValidation("Server", server);
        if (mitigated is not null) res.Headers.TryAddWithoutValidation("cf-mitigated", mitigated);
        return (res, "");
    }

    [Fact]
    public void Recognises_firewall_challenges_but_not_real_errors()
    {
        var (cf, _) = Response(403, "cloudflare", "challenge");
        Assert.Equal("Cloudflare", BotProtection.Detect(403, cf.Headers, cf.Content.Headers, ""));

        var (cfPage, _) = Response(403, "cloudflare");
        Assert.Equal("Cloudflare", BotProtection.Detect(403, cfPage.Headers, cfPage.Content.Headers, "<title>Just a moment...</title>"));

        // A real Cloudflare 403 without a challenge page, a 500, and a plain 403 are genuine failures.
        Assert.Null(BotProtection.Detect(403, cfPage.Headers, cfPage.Content.Headers, "<h1>Forbidden</h1>"));
        var (plain, _) = Response(500);
        Assert.Null(BotProtection.Detect(500, plain.Headers, plain.Content.Headers, "Just a moment..."));
        var (nginx, _) = Response(403, "nginx");
        Assert.Null(BotProtection.Detect(403, nginx.Headers, nginx.Content.Headers, "Forbidden"));
    }
}
