import { ApiError, type Api, type AuthResult, type Check, type DnsRecord, type Id, type Incident, type Meta, type RegisterInput, type Site, type SiteDetails, type SiteInput, type Summary, type User } from './types'
import { slowRequest } from '../lib/slow'

const TOKEN_KEY = 'sitewatch.token'
const SSL_WARNING_DAYS = 14

export const tokenStore = {
  get: (): string | null => {
    try {
      return localStorage.getItem(TOKEN_KEY)
    } catch {
      return null
    }
  },
  set: (token: string | null) => {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token)
      else localStorage.removeItem(TOKEN_KEY)
    } catch {
      /* storage unavailable: token lives for this page only */
    }
  },
}

/* Shapes returned by the .NET 8 API (System.Text.Json, camelCase). */
interface ApiUser { id: string; name: string; email: string }
interface ApiToken { token: string; expiresAt: string; user: ApiUser }
interface ApiSite {
  id: string; name: string; url: string; isUp: boolean | null; lastCheckedAt: string | null
  uptime24h: number | null; avgResponseMs24h: number | null; openIncidents: number
  checkIntervalMinutes: number; isActive: boolean; lastStatusCode: number | null; lastResponseMs: number | null
  sslDaysLeft: number | null; lastError: string | null; createdAt: string | null; details?: SiteDetails | null
}
interface ApiCheck { checkedAt: string; isUp: boolean; statusCode: number | null; responseMs: number | null; error: string | null }
interface ApiIncident { id: number; startedAt: string; resolvedAt: string | null; durationMinutes: number | null; cause: string }
interface ApiSummary { sites: number; up: number; down: number; paused: number; uptime24h: number | null; avgResponseMs24h: number | null; sslExpiringSoon: number; issues?: Record<string, number> | null }
interface ApiMeta { intervals: number[]; defaultInterval: number; maxSites: number }

const user = (u: ApiUser): User => ({ id: u.id, name: u.name, email: u.email })

function site(s: ApiSite): Site {
  const expires = s.sslDaysLeft == null ? null : new Date(Date.now() + s.sslDaysLeft * 86_400_000).toISOString()
  return {
    id: s.id,
    name: s.name,
    url: s.url,
    check_interval_minutes: s.checkIntervalMinutes,
    is_active: s.isActive,
    status: s.isUp == null ? 'unknown' : s.isUp ? 'up' : 'down',
    last_http_status: s.lastStatusCode,
    last_response_ms: s.lastResponseMs,
    last_checked_at: s.lastCheckedAt,
    uptime_24h: s.uptime24h,
    avg_response_ms_24h: s.avgResponseMs24h,
    ssl: { expires_at: expires, days_left: s.sslDaysLeft, expiring_soon: s.sslDaysLeft != null && s.sslDaysLeft <= SSL_WARNING_DAYS },
    created_at: s.createdAt,
    details: s.details ?? null,
  }
}

const check = (c: ApiCheck): Check => ({
  status: c.isUp ? 'up' : 'down',
  http_status: c.statusCode,
  response_ms: c.responseMs,
  error: c.error,
  checked_at: c.checkedAt,
})

function incident(i: ApiIncident): Incident {
  const ongoing = i.resolvedAt == null
  const minutes = i.durationMinutes ?? Math.max(1, Math.round((Date.now() - new Date(i.startedAt).getTime()) / 60_000))
  return { id: i.id, reason: i.cause, started_at: i.startedAt, resolved_at: i.resolvedAt, duration_minutes: minutes, ongoing }
}

/** The dashboard sends snake_case fields; the .NET API reads camelCase. */
function siteBody(input: Partial<SiteInput>) {
  return {
    name: input.name,
    url: input.url,
    checkIntervalMinutes: input.check_interval_minutes,
    isActive: input.is_active,
  }
}

/** ASP.NET validation problems use camelCase keys; the forms expect the snake_case field names. */
function fieldErrors(errors: Record<string, string[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [k, v] of Object.entries(errors ?? {})) {
    const key = k.replace(/^\$\./, '').replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)
    out[key] = v
  }
  return out
}

/** Talks to the SiteWatch Cloud .NET 8 API with a JWT bearer token. */
export function createHttpApi(baseUrl: string): Api {
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = tokenStore.get()
    // Free hosting sleeps when idle; if a request is slow, tell the UI it's waking up.
    const slowTimer = window.setTimeout(() => slowRequest.start(), 3500)
    let res: Response
    try {
      res = await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...init.headers,
        },
      })
    } catch {
      throw new ApiError('Could not reach the SiteWatch server. Please try again in a moment.', 0)
    } finally {
      window.clearTimeout(slowTimer)
      slowRequest.stop()
    }

    if (res.status === 204) return undefined as T

    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      if (res.status === 401 && token) tokenStore.set(null)
      const errors = fieldErrors(body.errors)
      const message = body.detail ?? Object.values(errors)[0]?.[0] ?? body.title ?? `Request failed (${res.status})`
      throw new ApiError(message, res.status, errors, body)
    }
    return body as T
  }

  const send = (method: string, data?: unknown): RequestInit => ({
    method,
    body: data === undefined ? undefined : JSON.stringify(data),
  })

  const auth = (t: ApiToken): AuthResult => ({ token: t.token, user: user(t.user) })

  return {
    isDemo: false,
    meta: async () => {
      const m = await request<ApiMeta>('/meta')
      return { intervals: m.intervals, default_interval: m.defaultInterval, max_sites: m.maxSites } satisfies Meta
    },
    register: async (input: RegisterInput) => {
      if (input.password !== input.password_confirmation) {
        throw new ApiError('The passwords do not match.', 400, { password_confirmation: ['The passwords do not match.'] })
      }
      return auth(await request<ApiToken>('/auth/register', send('POST', { name: input.name, email: input.email, password: input.password })))
    },
    resendVerification: async () => ({ message: 'Accounts are ready straight away, no email needed.' }),
    login: async (email, password) => auth(await request<ApiToken>('/auth/login', send('POST', { email, password }))),
    // JWTs are stateless: signing out just forgets the token in the browser.
    logout: async () => {},
    me: async () => user(await request<ApiUser>('/me')),
    summary: async () => {
      const s = await request<ApiSummary>('/summary')
      return {
        sites: s.sites, up: s.up, down: s.down, paused: s.paused,
        uptime_24h: s.uptime24h, avg_response_ms_24h: s.avgResponseMs24h, ssl_expiring_soon: s.sslExpiringSoon,
        issues: s.issues ?? {},
      } satisfies Summary
    },
    sites: async () => (await request<ApiSite[]>('/sites')).map(site),
    site: async (id: Id) => site(await request<ApiSite>(`/sites/${id}`)),
    createSite: async (input: SiteInput) => site(await request<ApiSite>('/sites', send('POST', siteBody(input)))),
    updateSite: async (id: Id, input) => site(await request<ApiSite>(`/sites/${id}`, send('PATCH', siteBody(input)))),
    deleteSite: (id: Id) => request<void>(`/sites/${id}`, send('DELETE')),
    checkNow: async (id: Id) => site(await request<ApiSite>(`/sites/${id}/check`, send('POST'))),
    checks: async (id: Id, hours = 24) => (await request<ApiCheck[]>(`/sites/${id}/checks?hours=${hours}`)).map(check).reverse(),
    incidents: async (id: Id) => (await request<ApiIncident[]>(`/sites/${id}/incidents`)).map(incident),
    dns: async (id: Id) => {
      const d = await request<{ host: string; records: { type: string; value: string }[] }>(`/sites/${id}/dns`)
      return { host: d.host, records: d.records.map((r): DnsRecord => ({ type: r.type, value: r.value, ttl: null })) }
    },
  }
}
