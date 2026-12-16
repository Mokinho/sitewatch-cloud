using Microsoft.EntityFrameworkCore;

namespace SiteWatch.Api.Data;

/// <summary>
/// Creates SiteWatch's tables in their own Postgres schema ("sitewatch") if they are missing.
/// EnsureCreated() skips creation whenever the database already has *any* tables, which silently
/// broke the app when it shared a database with another project. Checking for our own table avoids that.
/// </summary>
public static class DatabaseSetup
{
    public const string Schema = "sitewatch";

    public static async Task InitialiseAsync(AppDbContext db, ILogger log, CancellationToken ct = default)
    {
        if (!db.Database.IsRelational())
        {
            await db.Database.EnsureCreatedAsync(ct);
            return;
        }

        await db.Database.OpenConnectionAsync(ct);
        try
        {
            var conn = db.Database.GetDbConnection();
            await using (var check = conn.CreateCommand())
            {
                check.CommandText = $"select to_regclass('{Schema}.\"Users\"') is not null";
                if (await check.ExecuteScalarAsync(ct) is true)
                {
                    log.LogInformation("SiteWatch tables found in schema {Schema}", Schema);
                    return;
                }
            }

            log.LogInformation("Creating SiteWatch tables in schema {Schema}", Schema);
            await using var create = conn.CreateCommand();
            // Run the script directly: ExecuteSqlRaw would treat any braces in it as format placeholders.
            create.CommandText = $"CREATE SCHEMA IF NOT EXISTS {Schema};\n" + db.Database.GenerateCreateScript();
            await create.ExecuteNonQueryAsync(ct);
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }
}
