using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Microsoft.OpenApi.Models;
using SiteWatch.Api.Data;
using SiteWatch.Api.Endpoints;
using SiteWatch.Api.Events;
using SiteWatch.Api.Services;

var builder = WebApplication.CreateBuilder(args);
var config = builder.Configuration;

// Database: Postgres (Neon) in production, in-memory for local dev and tests.
// An empty ConnectionStrings:Default in appsettings must not hide DATABASE_URL (Render/Neon).
var connection = PostgresUrl.ToNpgsql(PostgresUrl.FirstSet(config.GetConnectionString("Default"), config["DATABASE_URL"]));
if (string.IsNullOrWhiteSpace(connection) && builder.Environment.IsProduction())
    throw new InvalidOperationException("No database configured. Set DATABASE_URL or ConnectionStrings__Default; the in-memory database loses every account on restart.");
builder.Services.AddDbContext<AppDbContext>(o =>
{
    if (string.IsNullOrWhiteSpace(connection)) o.UseInMemoryDatabase(config["Database:InMemoryName"] ?? "sitewatch");
    else o.UseNpgsql(connection);
});

// Auth: JWT bearer tokens for the dashboard.
var jwt = config.GetSection("Jwt").Get<JwtOptions>() ?? new JwtOptions();
if (jwt.Key.Length < 32)
{
    if (builder.Environment.IsProduction()) throw new InvalidOperationException("Set Jwt__Key to a secret of at least 32 characters.");
    jwt.Key = "dev-only-key-change-me-0123456789abcdef";
}
builder.Services.AddSingleton(jwt);
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<TokenService>();
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(o =>
{
    o.TokenValidationParameters = new TokenValidationParameters
    {
        ValidIssuer = jwt.Issuer,
        ValidAudience = jwt.Audience,
        IssuerSigningKey = jwt.SigningKey(),
        ValidateIssuerSigningKey = true,
        ClockSkew = TimeSpan.FromMinutes(1)
    };
});
builder.Services.AddAuthorization();

builder.Services.AddScoped<CheckIngestService>();
builder.Services.AddSingleton<ISiteProbe, SiteProbe>();
builder.Services.AddSiteEvents(config);
builder.Services.AddProblemDetails();

// CORS for the React dashboard (comma-separated origins).
var origins = (config["Cors:Origins"] ?? "http://localhost:5173").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.WithOrigins(origins).AllowAnyHeader().AllowAnyMethod()));

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(o =>
{
    o.SwaggerDoc("v1", new OpenApiInfo { Title = "SiteWatch Cloud API", Version = "v1" });
    o.AddSecurityDefinition("Bearer", new OpenApiSecurityScheme
    {
        Type = SecuritySchemeType.Http, Scheme = "bearer", BearerFormat = "JWT", In = ParameterLocation.Header
    });
    o.AddSecurityRequirement(new OpenApiSecurityRequirement
    {
        { new OpenApiSecurityScheme { Reference = new OpenApiReference { Type = ReferenceType.SecurityScheme, Id = "Bearer" } }, Array.Empty<string>() }
    });
});

var app = builder.Build();

// Create the schema on start-up. Fine for a portfolio project; a larger team would use EF migrations.
using (var scope = app.Services.CreateScope())
{
    await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.EnsureCreatedAsync();
}

app.UseExceptionHandler();
app.UseCors();
app.UseAuthentication();
app.UseAuthorization();
app.UseSwagger();
app.UseSwaggerUI(o => o.DocumentTitle = "SiteWatch Cloud API");

// Reports which store is in use, so a misconfigured deploy (in-memory instead of Postgres) is visible at a glance.
var databaseKind = string.IsNullOrWhiteSpace(connection) ? "in-memory" : "postgres";
app.MapGet("/health", () => Results.Ok(new { status = "ok", database = databaseKind })).WithTags("Health");
app.MapAuth();
app.MapSites();
app.MapChecker();

app.Run();

public partial class Program { }
