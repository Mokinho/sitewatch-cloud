import { Link } from 'react-router-dom'
import type { Site } from '../api'
import { formatMs, formatUptime, hostOf, timeAgo } from '../lib/format'
import { StatusBadge } from './StatusBadge'
import { issuesOf } from '../lib/health'

export function SslCell({ ssl }: { ssl: Site['ssl'] }) {
  if (ssl.days_left === null) return <span className="muted">—</span>
  if (ssl.days_left < 0) return <span className="text-bad">Expired</span>
  return <span className={ssl.expiring_soon ? 'text-warn' : undefined}>{ssl.days_left} days</span>
}

export function SiteTable({ sites }: { sites: Site[] }) {
  if (!sites.length) {
    return (
      <div className="empty">
        <p className="empty-title">No sites yet</p>
        <p className="muted">Add your first website to start monitoring it.</p>
      </div>
    )
  }

  // Down sites first, then by name.
  const sorted = [...sites].sort((a, b) => Number(b.status === 'down') - Number(a.status === 'down') || a.name.localeCompare(b.name))

  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Site</th>
            <th>Status</th>
            <th className="num">Uptime 24 h</th>
            <th className="num">Avg response</th>
            <th className="num">SSL</th>
            <th>Health</th>
            <th className="num">Last check</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((s) => (
            <tr key={s.id} className={s.status === 'down' && s.is_active ? 'row-down' : undefined}>
              <td>
                <Link to={`/sites/${s.id}`} className="site-link">
                  <span className="site-name">{s.name}</span>
                  <span className="site-host">{hostOf(s.url)}</span>
                </Link>
              </td>
              <td><StatusBadge status={s.status} active={s.is_active} /></td>
              <td className="num">{formatUptime(s.uptime_24h)}</td>
              <td className="num">{formatMs(s.avg_response_ms_24h)}</td>
              <td className="num"><SslCell ssl={s.ssl} /></td>
              <td><HealthCell site={s} /></td>
              <td className="num muted">{timeAgo(s.last_checked_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function HealthCell({ site }: { site: Site }) {
  if (!site.details) return <span className="muted">—</span>
  const issues = issuesOf(site)
  if (!issues.length) return <span className="health-ok">All checks pass</span>
  const worst = issues[0]
  return (
    <span className={`health-issue health-${worst.status}`} title={issues.map((i) => `${i.title}: ${i.summary}`).join('\n')}>
      <span className="health-count">{issues.length}</span>
      <span className="health-text">{worst.title}{issues.length > 1 ? ` +${issues.length - 1}` : ''}</span>
    </span>
  )
}
