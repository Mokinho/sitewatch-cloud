using Microsoft.EntityFrameworkCore;
using SiteWatch.Api.Domain;

namespace SiteWatch.Api.Data;

public class AppDbContext(DbContextOptions<AppDbContext> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<Site> Sites => Set<Site>();
    public DbSet<Check> Checks => Set<Check>();
    public DbSet<Incident> Incidents => Set<Incident>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        // Own schema, so SiteWatch can share a database with other apps without clashing.
        b.HasDefaultSchema(DatabaseSetup.Schema);
        b.Entity<User>(e =>
        {
            e.HasIndex(u => u.Email).IsUnique();
            e.Property(u => u.Email).HasMaxLength(254).IsRequired();
            e.Property(u => u.Name).HasMaxLength(120);
        });

        b.Entity<Site>(e =>
        {
            e.Property(s => s.Name).HasMaxLength(120).IsRequired();
            e.Property(s => s.Url).HasMaxLength(2048).IsRequired();
            e.Property(s => s.LastError).HasMaxLength(500);
            e.Property(s => s.LatestDetails).HasColumnType("jsonb");
            e.HasOne(s => s.User).WithMany(u => u.Sites).HasForeignKey(s => s.UserId).OnDelete(DeleteBehavior.Cascade);
            e.HasIndex(s => new { s.UserId, s.Url }).IsUnique();
        });

        b.Entity<Check>(e =>
        {
            e.HasIndex(c => new { c.SiteId, c.CheckedAt });
            e.Property(c => c.Error).HasMaxLength(500);
            e.Property(c => c.Details).HasColumnType("jsonb");
            e.HasOne<Site>().WithMany(s => s.Checks).HasForeignKey(c => c.SiteId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<Incident>(e =>
        {
            e.HasIndex(i => new { i.SiteId, i.StartedAt });
            e.Property(i => i.Cause).HasMaxLength(500);
            e.Ignore(i => i.Duration);
            e.HasOne<Site>().WithMany(s => s.Incidents).HasForeignKey(i => i.SiteId).OnDelete(DeleteBehavior.Cascade);
        });
    }
}
