using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Data;
using SiteWatch.Api.Domain;
using SiteWatch.Api.Services;

namespace SiteWatch.Api.Endpoints;

public record CredentialsDto(string Email, string Password);
public record RegisterDto(string Email, string Password, string? Name = null);
public record UserDto(Guid Id, string Name, string Email, DateTimeOffset CreatedAt)
{
    public static UserDto From(User u) => new(u.Id, string.IsNullOrWhiteSpace(u.Name) ? u.Email.Split('@')[0] : u.Name, u.Email, u.CreatedAt);
}
public record TokenDto(string Token, DateTimeOffset ExpiresAt, UserDto User);

public static class AuthEndpoints
{
    public static RouteGroupBuilder MapAuth(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/auth").WithTags("Auth");

        g.MapPost("/register", async (RegisterDto dto, AppDbContext db, TokenService tokens, CancellationToken ct) =>
        {
            var email = (dto.Email ?? "").Trim().ToLowerInvariant();
            var errors = new Dictionary<string, string[]>();
            var name = (dto.Name ?? "").Trim();
            if (name.Length > 120) errors["name"] = new[] { "Keep your name under 120 characters." };
            if (email.Length is < 3 or > 254 || !email.Contains('@')) errors["email"] = new[] { "Enter a valid email address." };
            if ((dto.Password ?? "").Length < 8) errors["password"] = new[] { "Use at least 8 characters." };
            if (errors.Count > 0) return Results.ValidationProblem(errors);

            if (await db.Users.AnyAsync(u => u.Email == email, ct))
                return Results.Problem("An account with this email already exists. Sign in instead.", statusCode: StatusCodes.Status409Conflict);

            var user = new User { Name = name, Email = email, PasswordHash = PasswordHasher.Hash(dto.Password!) };
            db.Users.Add(user);
            await db.SaveChangesAsync(ct);

            var (token, expires) = tokens.Issue(user);
            return Results.Created("/api/me", new TokenDto(token, expires, UserDto.From(user)));
        });

        g.MapPost("/login", async (CredentialsDto dto, AppDbContext db, TokenService tokens, CancellationToken ct) =>
        {
            var email = (dto.Email ?? "").Trim().ToLowerInvariant();
            var user = await db.Users.SingleOrDefaultAsync(u => u.Email == email, ct);
            if (user is null || !PasswordHasher.Verify(dto.Password ?? "", user.PasswordHash))
                return Results.Problem("Wrong email or password.", statusCode: StatusCodes.Status401Unauthorized);

            var (token, expires) = tokens.Issue(user);
            return Results.Ok(new TokenDto(token, expires, UserDto.From(user)));
        });

        app.MapGet("/api/me", async (System.Security.Claims.ClaimsPrincipal principal, AppDbContext db, CancellationToken ct) =>
        {
            var id = principal.UserId();
            var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == id, ct);
            return user is null ? Results.NotFound() : Results.Ok(UserDto.From(user));
        }).RequireAuthorization().WithTags("Auth");

        return g;
    }
}
