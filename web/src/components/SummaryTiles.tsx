import type { Summary } from '../api'
import { formatMs, formatUptime } from '../lib/format'

interface Tile {
  label: string
  value: string
  note: string
  tone?: 'good' | 'bad' | 'warn'
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function SummaryTiles({ summary }: { summary: Summary }) {
  const issues = summary.issues ?? {}
  const n = (...keys: string[]) => keys.reduce((a, k) => a + (issues[k] ?? 0), 0)
  const issueTile = (label: string, value: number, bad: string, good: string, tone: 'bad' | 'warn' = 'warn'): Tile => ({
    label, value: String(value), note: value ? bad : good, tone: value ? tone : undefined,
  })

  const health: Tile[] = [
    { label: 'Sites monitored', value: String(summary.sites), note: summary.paused ? `${summary.paused} paused` : 'All active' },
    { label: 'Down now', value: String(summary.down), note: summary.down ? 'Needs attention' : 'Everything is up', tone: summary.down ? 'bad' : 'good' },
    { label: 'Uptime, 24 h', value: formatUptime(summary.uptime_24h), note: 'Across all sites' },
    { label: 'Avg response, 24 h', value: formatMs(summary.avg_response_ms_24h), note: 'Successful checks' },
    { label: 'SSL expiring', value: String(summary.ssl_expiring_soon), note: 'Within 14 days', tone: summary.ssl_expiring_soon ? 'warn' : undefined },
  ]
  const risks: Tile[] = [
    issueTile('Domain expiring', n('domain'), 'Within 30 days', 'None within 30 days'),
    issueTile('DNS changed', n('dns'), 'IP or nameservers, 24 h', 'No changes in 24 h'),
    issueTile('Security findings', n('headers', 'exposure'), count(n('headers'), 'header issue') + ` · ${count(n('exposure'), 'exposed file')}`, 'Headers and files OK', n('exposure') ? 'bad' : 'warn'),
    issueTile('Hidden from Google', n('seo'), 'noindex or robots.txt', 'All indexable', 'bad'),
    issueTile('Content alerts', n('content', 'email'), count(n('content'), 'page') + ` · ${count(n('email'), 'email setup', 'email setups')}`, 'No spam or errors'),
  ]

  return (
    <>
      <TileRow label="Availability" tiles={health} />
      <TileRow label="Risks" tiles={risks} />
    </>
  )
}

function TileRow({ label, tiles }: { label: string; tiles: Tile[] }) {
  return (
    <section className="tiles" aria-label={label}>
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
