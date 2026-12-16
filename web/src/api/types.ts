export type Status = 'up' | 'down' | 'unknown'

/** Numbers in the in-browser demo, GUIDs from the .NET API. */
export type Id = number | string

export interface User {
  id: Id
  name: string
  email: string
}

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'error'

/** One health check result from the Python checker (uptime, SSL, DNS, headers, domain expiry, ...). */
export interface HealthCheck {
  title: string
  status: CheckStatus
  summary: string
  data?: Record<string, unknown>
  checkedAt?: string
}

export interface Timing {
  dns: number | null
  connect: number | null
  tls: number | null
  ttfb: number | null
  total: number | null
}

export interface SiteDetails {
  timing?: Timing
  checks: Record<string, HealthCheck>
}

export interface Site {
  id: Id
  name: string
  url: string
  check_interval_minutes: number
  is_active: boolean
  status: Status
  last_http_status: number | null
  last_response_ms: number | null
  last_checked_at: string | null
  uptime_24h: number | null
  avg_response_ms_24h?: number | null
  ssl: { expires_at: string | null; days_left: number | null; expiring_soon: boolean }
  created_at: string | null
  /** Latest result of every health check; null until the checker has run. */
  details?: SiteDetails | null
}

export interface Check {
  status: 'up' | 'down'
  http_status: number | null
  response_ms: number | null
  error: string | null
  checked_at: string
}

export interface Incident {
  id: number
  reason: string
  started_at: string
  resolved_at: string | null
  duration_minutes: number
  ongoing: boolean
}

export interface DnsRecord {
  type: string
  value: string
  ttl: number | null
}

export interface Summary {
  sites: number
  up: number
  down: number
  paused: number
  uptime_24h: number | null
  avg_response_ms_24h: number | null
  ssl_expiring_soon: number
  /** How many active sites warn or fail each check, keyed by check (domain, dns, headers, ...). */
  issues?: Record<string, number>
}

export interface SiteInput {
  name: string
  url: string
  check_interval_minutes: number
  is_active?: boolean
}

export interface Meta {
  intervals: number[]
  default_interval: number
  max_sites: number
}

export interface RegisterInput {
  name: string
  email: string
  password: string
  password_confirmation: string
}

export interface AuthResult {
  token: string
  user: User
}

/** Everything the dashboard needs from a backend — real API or in-browser demo. */
export interface Api {
  readonly isDemo: boolean
  meta(): Promise<Meta>
  /** Returns a token when the backend signs the new account in straight away (.NET API); otherwise asks for email confirmation. */
  register(input: RegisterInput): Promise<{ message: string; email: string } | AuthResult>
  resendVerification(email: string): Promise<{ message: string }>
  login(email: string, password: string): Promise<AuthResult>
  logout(): Promise<void>
  me(): Promise<User>
  summary(): Promise<Summary>
  sites(): Promise<Site[]>
  site(id: Id): Promise<Site>
  createSite(input: SiteInput): Promise<Site>
  updateSite(id: Id, input: Partial<SiteInput>): Promise<Site>
  deleteSite(id: Id): Promise<void>
  checkNow(id: Id): Promise<Site>
  checks(id: Id, hours?: number): Promise<Check[]>
  incidents(id: Id): Promise<Incident[]>
  dns(id: Id): Promise<{ host: string; records: DnsRecord[] }>
}

/** Field errors returned by the API's validation (HTTP 400). */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public errors: Record<string, string[]> = {},
    public data: Record<string, unknown> = {},
  ) {
    super(message)
  }
}
