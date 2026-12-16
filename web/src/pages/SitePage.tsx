import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, type SiteInput } from '../api'
import { Modal } from '../components/Modal'
import { ResponseChart } from '../components/ResponseChart'
import { HealthPanel } from '../components/HealthPanel'
import { SiteForm } from '../components/SiteForm'
import { SslCell } from '../components/SiteTable'
import { StatusBadge } from '../components/StatusBadge'
import { formatDuration, formatMs, formatUptime, intervalLabel, timeAgo } from '../lib/format'
import { useAsync } from '../lib/useAsync'
import { usePolling } from '../lib/usePolling'
import { useMeta } from '../lib/useMeta'

export function SitePage() {
  const id = useParams().id ?? ''
  const navigate = useNavigate()
  const site = useAsync(() => api.site(id), [id])
  const checks = useAsync(() => api.checks(id, 24), [id])
  const incidents = useAsync(() => api.incidents(id), [id])
  const dns = useAsync(() => api.dns(id), [id])

  // Waiting for the first check: refresh every few seconds, then every minute.
  const pending = site.data?.is_active && site.data.status === 'unknown'
  usePolling(() => {
    void site.reload()
    void checks.reload()
    void incidents.reload()
  }, pending ? 5_000 : 60_000)
  const meta = useMeta()
  const [editing, setEditing] = useState(false)
  const [checking, setChecking] = useState(false)

  if (site.error) {
    return (
      <div className="empty">
        <p className="empty-title">{site.error}</p>
        <Link to="/">Back to dashboard</Link>
      </div>
    )
  }
  if (!site.data) return <div className="skeleton" />

  const s = site.data

  async function checkNow() {
    setChecking(true)
    try {
      site.setData(await api.checkNow(id))
      await checks.reload()
    } finally {
      setChecking(false)
    }
  }

  async function save(input: SiteInput) {
    site.setData(await api.updateSite(id, input))
    setEditing(false)
  }

  async function remove() {
    if (!window.confirm(`Stop monitoring ${s.name}? Its history will be deleted.`)) return
    await api.deleteSite(id)
    navigate('/')
  }

  return (
    <>
      <Link to="/" className="back">← All sites</Link>
      <div className="page-head">
        <div>
          <h1>{s.name} <StatusBadge status={s.status} active={s.is_active} /></h1>
          <a href={s.url} target="_blank" rel="noreferrer" className="muted">{s.url}</a>
        </div>
        <div className="actions">
          <button className="btn btn-ghost" onClick={() => setEditing(true)}>Edit</button>
          <button className="btn btn-primary" onClick={() => void checkNow()} disabled={checking || !s.is_active}>{checking ? 'Checking…' : 'Check now'}</button>
        </div>
      </div>

      <section className="tiles tiles-4">
        <div className="tile"><p className="tile-label">Uptime, 24 h</p><p className="tile-value">{formatUptime(s.uptime_24h)}</p></div>
        <div className="tile"><p className="tile-label">Avg response</p><p className="tile-value">{formatMs(s.avg_response_ms_24h)}</p></div>
        <div className="tile"><p className="tile-label">SSL certificate</p><p className="tile-value"><SslCell ssl={s.ssl} /></p></div>
        <div className="tile"><p className="tile-label">Last check</p><p className="tile-value small">{timeAgo(s.last_checked_at)}</p><p className="tile-note">{intervalLabel(s.check_interval_minutes)}{s.last_http_status ? ` · HTTP ${s.last_http_status}` : ''}</p></div>
      </section>

      <HealthPanel site={s} />

      <section className="panel">
        <h2>Response time, last 24 hours</h2>
        {checks.data ? <ResponseChart checks={checks.data} /> : <div className="skeleton" />}
      </section>

      <div className="grid-2">
        <section className="panel">
          <h2>Incidents</h2>
          {incidents.data?.length ? (
            <ul className="list">
              {incidents.data.map((i) => (
                <li key={i.id}>
                  <div>
                    <strong className={i.ongoing ? 'text-bad' : undefined}>{i.ongoing ? 'Ongoing' : 'Resolved'}</strong>
                    <span className="muted"> · {i.reason}</span>
                  </div>
                  <span className="muted">{new Date(i.started_at).toLocaleString()} · {formatDuration(i.duration_minutes)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No incidents recorded.</p>
          )}
        </section>

        <section className="panel">
          <h2>DNS records {dns.data && <span className="muted small">· {dns.data.host}</span>}</h2>
          {dns.data?.records.length ? (
            <table className="table table-compact">
              <thead><tr><th>Type</th><th>Value</th><th className="num">TTL</th></tr></thead>
              <tbody>
                {dns.data.records.map((r, idx) => (
                  <tr key={idx}><td><code>{r.type}</code></td><td className="mono">{r.value}</td><td className="num muted">{r.ttl ?? '—'}</td></tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">{dns.loading ? 'Looking up…' : 'No records found.'}</p>
          )}
        </section>
      </div>

      {editing && (
        <Modal title="Edit site" onClose={() => setEditing(false)}>
          <SiteForm intervals={meta.intervals} defaultInterval={meta.default_interval} site={s} onSubmit={save} onCancel={() => setEditing(false)} />
          <button className="btn btn-danger-link" onClick={() => void remove()}>Stop monitoring this site</button>
        </Modal>
      )}
    </>
  )
}
