<img src="docs/logo.svg" width="72" alt="SiteWatch logo" />

# SiteWatch Cloud

**Live dashboard:** https://mokinho.github.io/sitewatch-cloud/ (runs as an in-browser demo until the API is deployed)

Event-driven website monitoring, built as a set of small services in different languages:

| Service | Stack | Job |
|---|---|---|
| **Dashboard** (`web/`) | React 19, TypeScript, Vite, Recharts | Sign-up, sites, uptime and response charts, incidents, DNS; GitHub Pages |
| **API** (`src/SiteWatch.Api`) | C#, .NET 8, ASP.NET Core minimal APIs, EF Core, PostgreSQL | Accounts (JWT), sites, check history, incidents; publishes `site.down` / `site.recovered` events |
| **Checker** (`checker/`) | Python, httpx, dnspython | Runs 10 health checks on a schedule (GitHub Actions) and posts results to the API |
| **Notifier** (`notifier/`) | Node.js 22, TypeScript | Receives events (signed webhook, Amazon SQS or Azure Queue) and sends Telegram/email alerts, plus a live event stream (SSE) |
| **Infrastructure** (`infra/`, `docker-compose.yml`) | Docker Compose, AWS CDK, Azure Bicep | Whole stack locally with LocalStack (SQS) and Azurite (Queue Storage); ECS Fargate and Container Apps templates checked in CI |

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

## The 10 checks

| Check | Runs | Catches |
|---|---|---|
| Uptime | every 20 min | Down, HTTP errors, timeouts, too many redirects, no HTTPS; re-checks after 30 s before alerting |
| Page content | every 20 min | Database/PHP/WordPress error pages, suspended hosting, bot-challenge pages, spam injection, a required keyword missing |
| Speed | every 20 min | Response time split into DNS, connect, TLS, server and download |
| SSL certificate | every 20 min | Invalid or expiring certificates, old TLS versions |
| DNS & IP | every 20 min | Missing records; the API flags any IP or nameserver change |
| Search visibility | every 20 min | `noindex` meta tag or header, robots.txt blocking all crawlers, missing sitemap |
| Security headers | every 6 h | HSTS, CSP, X-Frame-Options and others, graded A–F; server version leaks |
| Exposed files | every 6 h | `/.env`, `/.git/config`, backups, `phpinfo`, WordPress user list, `xmlrpc.php` (checked by content, not just status) |
| Email security | every 6 h | SPF, DMARC policy, common DKIM selectors |
| Domain expiry | every 6 h | Days until the domain expires (RDAP, WHOIS fallback) |

Each check is one decorated function in `checker/sitewatch_checker/checks/`, so adding another is one small file. Try it on any site:

```bash
cd checker && pip install -e . && python -m sitewatch_checker --url https://example.com --deep
```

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

## Deploy (free)

1. **Database:** create a Neon project and copy its connection string.
2. **API:** in Render choose *New → Blueprint*, pick this repo (it reads `render.yaml`), and paste the Neon string into `DATABASE_URL`. Render generates `Jwt__Key` and `Checker__Key`.
3. **GitHub repo settings:** variable `SITEWATCH_API_URL` = `https://<your-service>.onrender.com/api`, secret `SITEWATCH_CHECKER_KEY` = the `Checker__Key` from Render. The dashboard rebuilds against the API and the scheduled checker starts.

The checker runs every 20 minutes so the free Render instance sleeps between runs and stays within its monthly hours.

## Security notes

- Passwords hashed with PBKDF2-SHA256 (210,000 iterations), compared in fixed time.
- Every site query is scoped to the signed-in user; other users' sites return 404.
- "Check now" refuses private, loopback, link-local and cloud-metadata addresses, checked at connect time so a hostname can't be re-pointed at an internal IP (SSRF protection).
- Webhooks to the notifier are HMAC-SHA256 signed.

## Run everything locally (free)

```bash
docker compose up --build                              # API → signed webhook → notifier
EVENTS_PROVIDER=sqs docker compose up --build          # API → Amazon SQS (LocalStack) → notifier
EVENTS_PROVIDER=azurequeue docker compose up --build   # API → Azure Queue Storage (Azurite) → notifier
docker compose --profile checker up --build            # also run the Python checker every 5 minutes
```

Dashboard on http://localhost:5173, API docs on http://localhost:5080/swagger. CI runs `scripts/e2e-compose.sh`, which signs up, adds a broken site, triggers a check and confirms the notifier received the alert through **each** of the three transports.

## Cloud templates (not deployed)

- `infra/aws` — AWS CDK (TypeScript): SQS queue with dead-letter queue and alarm, API on ECS Fargate behind a load balancer, notifier as a queue-processing Fargate service that scales with queue depth, secrets in Secrets Manager, least-privilege IAM. Tested with CDK assertions and synthesised in CI.
- `infra/azure/main.bicep` — Azure Container Apps for the API and notifier (KEDA scaling on queue length, scale to zero), Storage Queue, Log Analytics. Compiled in CI.

## Run the pieces on their own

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
- [x] Python checker with 10 plug-in checks, timing breakdown and confirm-before-alert
- [x] Dashboard risk tiles and per-site health panel
- [x] Node notifier (signed webhooks, SQS and Azure Queue consumers, Telegram and email, live event stream)
- [x] Docker Compose with PostgreSQL, LocalStack and Azurite, tested end to end in CI
- [x] AWS CDK and Azure Bicep templates
