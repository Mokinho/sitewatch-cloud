import type { Site, Timing } from '../api'
import { orderedChecks, STATUS_ICON, STATUS_LABEL } from '../lib/health'
import { timeAgo } from '../lib/format'

/** All ten health checks for one site, plus where the response time goes. */
export function HealthPanel({ site }: { site: Site }) {
  if (!site.details) {
    return (
      <section className="panel">
        <h2>Health checks</h2>
        <p className="muted">{site.is_active ? 'Waiting for the first full check. The checker runs every 10 minutes.' : 'This site is paused.'}</p>
      </section>
    )
  }
  const rows = orderedChecks(site)
  const counts = rows.reduce<Record<string, number>>((a, r) => {
    const k = r.check?.status ?? 'error'
    a[k] = (a[k] ?? 0) + 1
    return a
  }, {})

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Health checks</h2>
        <span className="muted small">
          {counts.pass ?? 0} pass{counts.warn ? ` · ${counts.warn} warning${counts.warn > 1 ? 's' : ''}` : ''}{counts.fail ? ` · ${counts.fail} problem${counts.fail > 1 ? 's' : ''}` : ''}
        </span>
      </div>
      {site.details.timing && <TimingBar timing={site.details.timing} />}
      <ul className="checks">
        {rows.map(({ key, label, check }) => {
          const status = check?.status ?? 'error'
          return (
            <li key={key} className={`check check-${status}`}>
              <span className="check-icon" aria-label={STATUS_LABEL[status]}>{STATUS_ICON[status]}</span>
              <span className="check-title">{label}</span>
              <span className="check-summary">{check?.summary ?? 'Not checked yet'}</span>
              <span className="check-when muted">{check?.checkedAt ? timeAgo(check.checkedAt) : ''}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

const PHASES: { key: keyof Timing; label: string }[] = [
  { key: 'dns', label: 'DNS' },
  { key: 'connect', label: 'Connect' },
  { key: 'tls', label: 'TLS' },
  { key: 'ttfb', label: 'Server' },
]

export function TimingBar({ timing }: { timing: Timing }) {
  if (!timing.total) return null
  const parts = PHASES.map((p) => ({ ...p, ms: timing[p.key] ?? 0 })).filter((p) => p.ms > 0)
  const sum = parts.reduce((a, p) => a + p.ms, 0)
  const total = Math.max(timing.total ?? 0, sum)
  if (!total) return null
  const download = Math.max(0, total - sum)
  const all = download > 0 ? [...parts, { key: 'download' as const, label: 'Download', ms: download }] : parts
  return (
    <div className="timing" aria-label={`Response time ${total} ms`}>
      <div className="timing-bar">
        {all.map((p) => <span key={p.key} className={`timing-seg seg-${p.key}`} style={{ flexGrow: p.ms }} title={`${p.label}: ${p.ms} ms`} />)}
      </div>
      <div className="timing-legend">
        {all.map((p) => <span key={p.key}><i className={`dot seg-${p.key}`} />{p.label} <b>{p.ms} ms</b></span>)}
        <span className="muted">Total {total} ms</span>
      </div>
    </div>
  )
}
