import type { CheckStatus, HealthCheck, Site } from '../api'

/** Display order and short labels for the checker's checks. */
export const CHECKS: { key: string; label: string }[] = [
  { key: 'http', label: 'Uptime' },
  { key: 'content', label: 'Page content' },
  { key: 'performance', label: 'Speed' },
  { key: 'ssl', label: 'SSL certificate' },
  { key: 'domain', label: 'Domain expiry' },
  { key: 'dns', label: 'DNS & IP' },
  { key: 'seo', label: 'Search visibility' },
  { key: 'headers', label: 'Security headers' },
  { key: 'exposure', label: 'Exposed files' },
  { key: 'email', label: 'Email security' },
]

export function orderedChecks(site: Site): { key: string; label: string; check: HealthCheck | null }[] {
  const checks = site.details?.checks ?? {}
  return CHECKS.map((c) => ({ ...c, check: checks[c.key] ?? null }))
}

/** Warnings and failures for a site, worst first. */
export function issuesOf(site: Site): HealthCheck[] {
  const rank: Record<CheckStatus, number> = { fail: 0, warn: 1, error: 2, pass: 3 }
  return Object.values(site.details?.checks ?? {})
    .filter((c) => c.status === 'fail' || c.status === 'warn')
    .sort((a, b) => rank[a.status] - rank[b.status])
}

export const STATUS_ICON: Record<CheckStatus, string> = { pass: '✓', warn: '!', fail: '✕', error: '?' }
export const STATUS_LABEL: Record<CheckStatus, string> = { pass: 'Pass', warn: 'Warning', fail: 'Problem', error: 'Not checked' }
