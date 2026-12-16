import type { Summary } from '../api'
import { formatMs, formatUptime } from '../lib/format'

export function SummaryTiles({ summary }: { summary: Summary }) {
  const tiles = [
    { label: 'Sites monitored', value: String(summary.sites), note: summary.paused ? `${summary.paused} paused` : 'All active' },
    { label: 'Down now', value: String(summary.down), note: summary.down ? 'Needs attention' : 'Everything is up', tone: summary.down ? 'bad' : 'good' },
    { label: 'Uptime, 24 h', value: formatUptime(summary.uptime_24h), note: 'Across all sites' },
    { label: 'Avg response, 24 h', value: formatMs(summary.avg_response_ms_24h), note: 'Successful checks' },
    { label: 'SSL expiring', value: String(summary.ssl_expiring_soon), note: 'Within 14 days', tone: summary.ssl_expiring_soon ? 'warn' : undefined },
  ]

  return (
    <section className="tiles" aria-label="Summary">
      {tiles.map((t) => (
        <div key={t.label} className={`tile ${t.tone ? `tile-${t.tone}` : ''}`}>
          <p className="tile-label">{t.label}</p>
          <p className="tile-value">{t.value}</p>
          <p className="tile-note">{t.note}</p>
        </div>
      ))}
    </section>
  )
}
