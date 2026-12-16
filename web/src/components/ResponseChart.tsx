import { Area, AreaChart, CartesianGrid, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Check } from '../api'

interface Point {
  t: number
  ms: number | null
}

/** Response time over time; failed checks show as red bands. */
export function ResponseChart({ checks }: { checks: Check[] }) {
  const data: Point[] = checks.map((c) => ({ t: new Date(c.checked_at).getTime(), ms: c.response_ms }))

  // Merge neighbouring failed checks into bands.
  const bands: Array<[number, number]> = []
  checks.forEach((c, i) => {
    if (c.status !== 'down') return
    const t = new Date(c.checked_at).getTime()
    const prev = bands[bands.length - 1]
    if (prev && i > 0 && checks[i - 1].status === 'down') prev[1] = t
    else bands.push([t, t])
  })

  if (!data.length) return <p className="muted">No checks in this period yet.</p>

  const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  return (
    <div className="chart" role="img" aria-label="Response time over the last 24 hours">
      <ResponsiveContainer width="100%" height={260}>
        <AreaChart data={data} margin={{ top: 10, right: 8, bottom: 0, left: -8 }}>
          <defs>
            <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0071e3" stopOpacity={0.22} />
              <stop offset="100%" stopColor="#0071e3" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#e8e8ed" vertical={false} />
          <XAxis dataKey="t" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={time} tick={{ fill: '#86868b', fontSize: 12 }} tickLine={false} axisLine={false} minTickGap={40} />
          <YAxis tickFormatter={(v: number) => `${v} ms`} tick={{ fill: '#86868b', fontSize: 12 }} tickLine={false} axisLine={false} width={64} />
          {bands.map(([a, b]) => (
            <ReferenceArea key={a} x1={a} x2={b === a ? a + 60_000 : b} fill="#ff3b30" fillOpacity={0.15} stroke="none" />
          ))}
          <Tooltip
            labelFormatter={(t) => new Date(Number(t)).toLocaleString()}
            formatter={(v) => (v === null || v === undefined ? ['Down', 'Response'] : [`${v} ms`, 'Response'])}
            contentStyle={{ borderRadius: 12, border: '1px solid #e8e8ed', boxShadow: '0 4px 16px rgba(0,0,0,.06)' }}
          />
          <Area type="monotone" dataKey="ms" stroke="#0071e3" strokeWidth={2} fill="url(#fill)" connectNulls={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
