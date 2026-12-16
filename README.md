<img src="docs/logo.svg" width="72" alt="SiteWatch logo" />

# SiteWatch Cloud

**Live dashboard:** https://mokinho.github.io/sitewatch-cloud/ (runs as an in-browser demo until the API is deployed)

Event-driven website monitoring, built as a set of small services in different languages:

| Service | Stack | Job |
|---|---|---|
| **Dashboard** (`web/`) | React 19, TypeScript, Vite, Recharts | Sign-up, sites, uptime and response charts, incidents, DNS; GitHub Pages |
| **API** (`src/SiteWatch.Api`) | C#, .NET 8, ASP.NET Core minimal APIs, EF Core, PostgreSQL | Accounts (JWT), sites, check history, incidents; publishes `site.down` / `site.recovered` events |
| **Checker** (`checker/`) *(next)* | Python | Runs the checks on a schedule (GitHub Actions) and posts results to the API |
| **Notifier** (`notifier/`) *(next)* | Node.js | Receives events and sends alerts (email, Telegram), plus live updates for the dashboard |
| **Infrastructure** (`infra/`) *(next)* | AWS CDK, Azure Bicep, Docker Compose | Cloud-ready templates; LocalStack (AWS SQS) and Azurite (Azure Queues) for free local runs |

It grows out of [SiteWatch](https://github.com/Mokinho/sitewatch), my Laravel + React monitoring app.

## How it fits together

```
 React dashboard ──(JWT)──────────────────────┐
                                             ▼
 Python checker ──(results, X-Checker-Key)──▶ .NET 8 API ──▶ PostgreSQL
                                                  │
                                    events: webhook │ AWS SQS │ Azure Queue
                                                  ▼
                                           Node notifier ──▶ email / Telegram / dashboard
```

The API opens an incident when a site goes down, resolves it when the site comes back, and only publishes the event after the database has the change. The event transport is chosen in configuration (`Events__Provider` = `log`, `webhook`, `sqs` or `azurequeue`), so the same code runs on a free host or on AWS or Azure.

## API

| Method | Path | Auth |
|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login` | — |
| GET | `/api/meta` | — |
| GET | `/api/me`, `/api/summary` | JWT |
| GET, POST | `/api/sites` | JWT |
| GET, PATCH, DELETE | `/api/sites/{id}` | JWT |
| POST | `/api/sites/{id}/check` (check now) | JWT |
| GET | `/api/sites/{id}/checks?hours=24`, `/api/sites/{id}/incidents`, `/api/sites/{id}/dns` | JWT |
| GET | `/api/checker/targets` | `X-Checker-Key` |
| POST | `/api/checker/results` | `X-Checker-Key` |
| GET | `/health` | — |

Interactive docs: `/swagger`.

## Security notes

- Passwords hashed with PBKDF2-SHA256 (210,000 iterations), compared in fixed time.
- Every site query is scoped to the signed-in user; other users' sites return 404.
- "Check now" refuses private, loopback, link-local and cloud-metadata addresses, checked at connect time so a hostname can't be re-pointed at an internal IP (SSRF protection).
- Webhooks to the notifier are HMAC-SHA256 signed.

## Run locally

```bash
dotnet run --project src/SiteWatch.Api --urls http://localhost:5080   # in-memory database, no setup needed
dotnet test                                                           # integration + unit tests

cd web && npm ci && npm run dev                                       # dashboard on http://localhost:5173
```

With PostgreSQL, set `ConnectionStrings__Default`. In production also set `Jwt__Key` (32+ characters) and `Checker__Key`.

## Configuration

| Setting | Purpose |
|---|---|
| `ConnectionStrings__Default` | PostgreSQL connection string (empty = in-memory) |
| `Jwt__Key` | Token signing secret, 32+ characters |
| `Checker__Key` | Shared secret the checker sends in `X-Checker-Key` |
| `Events__Provider` | `log`, `webhook`, `sqs` or `azurequeue` |
| `Events__WebhookUrl`, `Events__WebhookSecret` | Notifier endpoint; requests are HMAC-SHA256 signed (`X-SiteWatch-Signature`) |
| `Events__QueueUrl`, `Events__ServiceUrl` | Amazon SQS queue (ServiceUrl for LocalStack) |
| `Events__AzureConnectionString`, `Events__QueueName` | Azure Queue Storage (Azurite: `UseDevelopmentStorage=true`) |
| `Cors__Origins` | Comma-separated dashboard origins (e.g. `https://mokinho.github.io`) |
| `Limits__MaxSites` | Sites per account (default 10) |

## Roadmap

- [x] .NET 8 API with JWT auth, incidents and pluggable event publishing
- [x] React dashboard connected to the .NET API, with an in-browser demo mode
- [ ] Python checker with plug-in checks: HTTP, SSL, domain expiry, DNS/IP changes, keyword and spam detection, robots/noindex guard, security headers, exposed files, timing breakdown, confirm-before-alert
- [ ] Node notifier (signed webhooks, email, Telegram, live dashboard updates)
- [ ] Docker Compose with PostgreSQL, LocalStack and Azurite
- [ ] AWS CDK and Azure Bicep templates
