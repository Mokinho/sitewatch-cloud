import { ApiError, type Api, type Check, type DnsRecord, type Incident, type Site, type SiteInput, type Status, type Id, type HealthCheck, type SiteDetails } from './types'

/**
 * A complete in-browser stand-in for the SiteWatch API, used by the public demo.
 * Data is generated from a fixed seed so the demo looks the same every visit.
 */

const DEMO_USER = { id: 1, name: 'Demo User', email: 'demo@sitewatch.test' }
const DEMO_PASSWORD = 'password'
const MINUTE = 60_000

function seededRandom(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

interface DemoSite {
  site: Site
  checks: Check[]
  incidents: Incident[]
  dns: DnsRecord[]
  baseMs: number
}

interface Blueprint {
  name: string
  url: string
  baseMs: number
  sslDays: number | null
  interval: number
  active?: boolean
  /** Minutes-ago windows when the site was down: [start, end]; end 0 = still down. */
  outages?: Array<[number, number, string]>
  ip: string
}

const BLUEPRINTS: Blueprint[] = [
  { name: 'Portfolio', url: 'https://mokinho.github.io', baseMs: 92, sslDays: 71, interval: 5, ip: '185.199.108.153' },
  { name: 'Company website', url: 'https://www.northwind-demo.com', baseMs: 310, sslDays: 44, interval: 5, outages: [[620, 596, 'HTTP 502']], ip: '203.0.113.21' },
  { name: 'Online store', url: 'https://shop.northwind-demo.com', baseMs: 420, sslDays: 9, interval: 1, ip: '203.0.113.22' },
  { name: 'Booking API', url: 'https://api.northwind-demo.com/health', baseMs: 140, sslDays: 120, interval: 1, ip: '203.0.113.40' },
  { name: 'Staging site', url: 'https://staging.northwind-demo.com', baseMs: 520, sslDays: 33, interval: 15, outages: [[38, 0, 'Connection failed: Connection timed out after 10001 milliseconds']], ip: '198.51.100.7' },
  { name: 'Campaign microsite', url: 'http://launch.northwind-demo.com', baseMs: 260, sslDays: null, interval: 60, active: false, ip: '198.51.100.12' },
]

type Partial10 = Partial<Record<string, [HealthCheck['status'], string]>>

/** Sample findings per demo site, modelled on real problems the checker catches. */
const HEALTH: Record<string, Partial10> = {
  Portfolio: {
    headers: ['fail', 'Grade E: missing Content-Security-Policy, X-Content-Type-Options, X-Frame-Options…'],
    email: ['pass', 'No email on this domain, and SPF says so'],
  },
  'Company website': {
    content: ['fail', 'Possible spam injection: slot gacor, togel'],
    exposure: ['warn', 'Public info leak: /wp-json/wp/v2/users, /xmlrpc.php'],
    domain: ['warn', 'northwind-demo.com expires in 23 days'],
    headers: ['warn', 'Grade C: missing Content-Security-Policy, Permissions-Policy; shows server versions'],
  },
  'Online store': {
    ssl: ['warn', 'Expires in 9 days'],
    email: ['warn', 'SPF and DMARC set, but DMARC policy is \'none\''],
    domain: ['warn', 'northwind-demo.com expires in 23 days'],
    performance: ['warn', 'Slow: 4210 ms, mostly server (3650 ms)'],
  },
  'Booking API': {
    seo: ['pass', 'Indexable, but no sitemap in robots.txt'],
    domain: ['warn', 'northwind-demo.com expires in 23 days'],
  },
  'Staging site': {
    http: ['fail', 'Timed out'],
    content: ['error', 'No page to inspect'],
    performance: ['error', 'No timing available'],
    seo: ['fail', 'Hidden from Google: page has meta noindex'],
    dns: ['warn', 'Changed: IP 198.51.100.4 → 198.51.100.7'],
    exposure: ['fail', 'Sensitive file exposed: /.env'],
    domain: ['warn', 'northwind-demo.com expires in 23 days'],
  },
}

function demoDetails(b: Blueprint, now: number): SiteDetails | null {
  if (b.active === false) return null
  const host = new URL(b.url).hostname
  const pass: Record<string, [HealthCheck['status'], string]> = {
    http: ['pass', 'HTTP 200'],
    content: ['pass', 'No errors, spam or challenge pages found'],
    performance: ['pass', `${b.baseMs} ms; server responds in ${Math.round(b.baseMs * 0.55)} ms`],
    ssl: ['pass', `Valid for ${b.sslDays} days, Let's Encrypt`],
    domain: ['pass', `${host.split('.').slice(-2).join('.')} renews in 211 days`],
    dns: ['pass', `1 address, 2 nameservers`],
    seo: ['pass', 'Indexable'],
    headers: ['pass', 'Grade A'],
    exposure: ['pass', 'None of 8 risky paths are open'],
    email: ['pass', 'SPF and DMARC (reject), DKIM (google)'],
  }
  const titles: Record<string, string> = {
    http: 'Uptime', content: 'Page content', performance: 'Speed', ssl: 'SSL certificate', domain: 'Domain expiry',
    dns: 'DNS & IP', seo: 'Search visibility', headers: 'Security headers', exposure: 'Exposed files', email: 'Email security',
  }
  const merged = { ...pass, ...HEALTH[b.name] }
  const checks: Record<string, HealthCheck> = {}
  for (const [key, entry] of Object.entries(merged)) {
    if (!entry) continue
    const [status, summary] = entry
    const deep = ['headers', 'exposure', 'email', 'domain'].includes(key)
    checks[key] = { title: titles[key], status, summary, checkedAt: new Date(now - (deep ? 140 : 3) * MINUTE).toISOString() }
  }
  const down = checks.http?.status === 'fail'
  const ms = (f: number) => Math.round(b.baseMs * f)
  return {
    timing: down ? { dns: 12, connect: null, tls: null, ttfb: null, total: null } : { dns: ms(0.06), connect: ms(0.12), tls: ms(0.18), ttfb: ms(0.55), total: ms(1) },
    checks,
  }
}

function build(now: number): DemoSite[] {
  const rand = seededRandom(42)

  return BLUEPRINTS.map((b, index) => {
    const id = index + 1
    const checks: Check[] = []
    const step = Math.max(b.interval, 5) // keep the demo to at most 288 points per day
    // Stagger the most recent check so sites don't all read "just now".
    const offset = Math.min(b.interval - 1, (index * 3) % 7)

    for (let ago = 24 * 60 + offset; b.active !== false && ago >= offset; ago -= step) {
      const outage = b.outages?.find(([start, end]) => ago <= start && ago >= end)
      const spike = rand() > 0.985 ? 1.8 : 1
      const ms = Math.round((b.baseMs + (rand() - 0.5) * b.baseMs * 0.3) * spike)
      checks.push(
        outage
          ? { status: 'down', http_status: outage[2].startsWith('HTTP') ? Number(outage[2].slice(5)) : null, response_ms: null, error: outage[2].startsWith('HTTP') ? null : outage[2], checked_at: new Date(now - ago * MINUTE).toISOString() }
          : { status: 'up', http_status: 200, response_ms: ms, error: null, checked_at: new Date(now - ago * MINUTE).toISOString() },
      )
    }

    const incidents: Incident[] = (b.outages ?? []).map(([start, end, reason], i) => ({
      id: id * 10 + i,
      reason,
      started_at: new Date(now - start * MINUTE).toISOString(),
      resolved_at: end === 0 ? null : new Date(now - end * MINUTE).toISOString(),
      duration_minutes: start - end,
      ongoing: end === 0,
    }))
    // An older, resolved incident gives the history list some depth.
    if (id === 3) {
      incidents.push({ id: 99, reason: 'HTTP 503', started_at: new Date(now - 3 * 24 * 60 * MINUTE).toISOString(), resolved_at: new Date(now - (3 * 24 * 60 - 7) * MINUTE).toISOString(), duration_minutes: 7, ongoing: false })
    }

    const last = checks[checks.length - 1]
    const status: Status = b.active === false ? 'unknown' : (last?.status ?? 'unknown')
    const host = new URL(b.url).hostname

    const site: Site = {
      id,
      name: b.name,
      url: b.url,
      check_interval_minutes: b.interval,
      is_active: b.active !== false,
      status,
      last_http_status: last?.http_status ?? null,
      last_response_ms: last?.response_ms ?? null,
      last_checked_at: last?.checked_at ?? null,
      uptime_24h: null,
      avg_response_ms_24h: null,
      ssl: sslInfo(b.sslDays === null ? null : new Date(now + b.sslDays * 24 * 60 * MINUTE).toISOString()),
      created_at: new Date(now - 30 * 24 * 60 * MINUTE).toISOString(),
      details: demoDetails(b, now),
    }

    return {
      site,
      checks,
      incidents,
      baseMs: b.baseMs,
      dns: [
        { type: 'A', value: b.ip, ttl: 300 },
        { type: 'NS', value: 'ns1.cloudflare-demo.net', ttl: 86400 },
        { type: 'NS', value: 'ns2.cloudflare-demo.net', ttl: 86400 },
        ...(host.startsWith('www.') ? [{ type: 'MX', value: '10 mail.northwind-demo.com', ttl: 3600 }] : []),
      ],
    }
  })
}

function sslInfo(expiresAt: string | null): Site['ssl'] {
  if (!expiresAt) return { expires_at: null, days_left: null, expiring_soon: false }
  const days = Math.floor((new Date(expiresAt).getTime() - Date.now()) / (24 * 60 * MINUTE))
  return { expires_at: expiresAt, days_left: days, expiring_soon: days <= 14 }
}

function withStats(d: DemoSite): Site {
  const since = Date.now() - 24 * 60 * MINUTE
  const recent = d.checks.filter((c) => new Date(c.checked_at).getTime() >= since)
  const up = recent.filter((c) => c.status === 'up')
  const times = up.map((c) => c.response_ms ?? 0)
  return {
    ...d.site,
    uptime_24h: recent.length ? Math.round((up.length / recent.length) * 10000) / 100 : null,
    avg_response_ms_24h: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
  }
}

const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms))

export function createDemoApi(): Api {
  let store = build(Date.now())
  let nextId = 100
  let signedIn = false

  const find = (id: Id) => {
    const d = store.find((s) => String(s.site.id) === String(id))
    if (!d) throw new ApiError('Site not found.', 404)
    return d
  }
  const guard = () => {
    if (!signedIn) throw new ApiError('Unauthenticated.', 401)
  }

  return {
    isDemo: true,

    async meta() {
      return { intervals: [5, 10, 15, 30, 60], default_interval: 15, max_sites: 10 }
    },

    async register() {
      throw new ApiError('Sign-up isn’t available in the demo.', 422, { email: ['Create a real account from the sign-in page.'] })
    },

    async resendVerification() {
      return { message: 'Not needed in the demo.' }
    },

    async login(email, password) {
      await wait()
      if (email.trim().toLowerCase() !== DEMO_USER.email || password !== DEMO_PASSWORD) {
        throw new ApiError('Invalid credentials', 422, { email: ['Use the demo account shown below the form.'] })
      }
      signedIn = true
      return { token: 'demo-token', user: DEMO_USER }
    },

    async logout() {
      signedIn = false
      store = build(Date.now())
    },

    async me() {
      // The demo has no server session, so a stored token always means "signed in".
      signedIn = true
      return DEMO_USER
    },

    async summary() {
      guard()
      await wait(150)
      const sites = store.map(withStats)
      const active = sites.filter((s) => s.uptime_24h !== null)
      const all = store.flatMap((d) => d.checks)
      const up = all.filter((c) => c.status === 'up')
      return {
        sites: sites.length,
        up: sites.filter((s) => s.status === 'up').length,
        down: sites.filter((s) => s.status === 'down').length,
        paused: sites.filter((s) => !s.is_active).length,
        uptime_24h: active.length ? Math.round((up.length / all.length) * 10000) / 100 : null,
        avg_response_ms_24h: up.length ? Math.round(up.reduce((a, c) => a + (c.response_ms ?? 0), 0) / up.length) : null,
        ssl_expiring_soon: sites.filter((s) => s.ssl.expiring_soon).length,
        issues: sites.filter((s) => s.is_active).reduce<Record<string, number>>((acc, s) => {
          for (const [key, c] of Object.entries(s.details?.checks ?? {})) if (c.status === 'warn' || c.status === 'fail') acc[key] = (acc[key] ?? 0) + 1
          return acc
        }, {}),
      }
    },

    async sites() {
      guard()
      await wait()
      return store.map(withStats).sort((a, b) => a.name.localeCompare(b.name))
    },

    async site(id) {
      guard()
      await wait(150)
      return withStats(find(id))
    },

    async createSite(input: SiteInput) {
      guard()
      await wait()
      const url = input.url.trim().replace(/\/+$/, '')
      const errors: Record<string, string[]> = {}
      if (!input.name.trim()) errors.name = ['The name field is required.']
      if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(url)) errors.url = ['The url field must be a valid URL.']
      else if (store.some((d) => d.site.url === url)) errors.url = ['You are already monitoring this URL.']
      if (Object.keys(errors).length) throw new ApiError('The given data was invalid.', 422, errors)

      const id = nextId++
      const now = new Date().toISOString()
      const ms = 150 + Math.round(Math.random() * 300)
      const d: DemoSite = {
        baseMs: ms,
        checks: [{ status: 'up', http_status: 200, response_ms: ms, error: null, checked_at: now }],
        incidents: [],
        dns: [{ type: 'A', value: '203.0.113.' + (id % 250), ttl: 300 }],
        site: {
          id,
          name: input.name.trim(),
          url,
          check_interval_minutes: input.check_interval_minutes,
          is_active: input.is_active ?? true,
          status: 'up',
          last_http_status: 200,
          last_response_ms: ms,
          last_checked_at: now,
          uptime_24h: null,
          ssl: sslInfo(url.startsWith('https') ? new Date(Date.now() + 80 * 24 * 60 * MINUTE).toISOString() : null),
          created_at: now,
        },
      }
      store.push(d)
      return withStats(d)
    },

    async updateSite(id, input) {
      guard()
      await wait()
      const d = find(id)
      d.site = { ...d.site, ...input, status: input.is_active === false ? 'unknown' : d.site.status }
      return withStats(d)
    },

    async deleteSite(id) {
      guard()
      await wait()
      store = store.filter((d) => String(d.site.id) !== String(id))
    },

    async checkNow(id) {
      guard()
      await wait(600)
      const d = find(id)
      const down = d.incidents.some((i) => i.ongoing)
      const now = new Date().toISOString()
      const ms = Math.round(d.baseMs * (0.8 + Math.random() * 0.4))
      d.checks.push(
        down
          ? { status: 'down', http_status: null, response_ms: null, error: d.incidents.find((i) => i.ongoing)!.reason, checked_at: now }
          : { status: 'up', http_status: 200, response_ms: ms, error: null, checked_at: now },
      )
      d.site = { ...d.site, last_checked_at: now, last_response_ms: down ? null : ms, last_http_status: down ? null : 200 }
      return withStats(d)
    },

    async checks(id, hours = 24) {
      guard()
      await wait(150)
      const since = Date.now() - hours * 60 * MINUTE
      return find(id).checks.filter((c) => new Date(c.checked_at).getTime() >= since)
    },

    async incidents(id) {
      guard()
      await wait(150)
      return [...find(id).incidents].sort((a, b) => b.started_at.localeCompare(a.started_at))
    },

    async dns(id) {
      guard()
      await wait(150)
      const d = find(id)
      return { host: new URL(d.site.url).hostname, records: d.dns }
    },
  }
}
