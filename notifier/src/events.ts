import { createHmac, timingSafeEqual } from 'node:crypto'

/** Event published by the .NET API (System.Text.Json web defaults: camelCase). */
export interface SiteEvent {
  type: 'site.down' | 'site.recovered' | 'site.dns_changed'
  siteId: string
  siteName: string
  url: string
  at: string
  detail: string
}

const TYPES = new Set(['site.down', 'site.recovered', 'site.dns_changed'])

export function parseEvent(raw: unknown): SiteEvent {
  const e = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<SiteEvent>
  if (!e || typeof e !== 'object') throw new Error('Event must be a JSON object')
  for (const k of ['type', 'siteId', 'siteName', 'url', 'at'] as const) {
    if (typeof e[k] !== 'string' || !e[k]) throw new Error(`Event is missing ${k}`)
  }
  if (!TYPES.has(e.type!)) throw new Error(`Unknown event type ${e.type}`)
  return { ...(e as SiteEvent), detail: typeof e.detail === 'string' ? e.detail : '' }
}

/** Same scheme as the API: X-SiteWatch-Signature: sha256=<hex HMAC of the raw body>. */
export function sign(body: string, secret: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body, 'utf8').digest('hex')
}

export function verifySignature(body: string, header: string | undefined, secret: string): boolean {
  if (!secret || !header) return false
  const expected = Buffer.from(sign(body, secret))
  const given = Buffer.from(header.trim())
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/** Drops repeats (a queue can deliver the same message twice; the API may retry). */
export class Deduper {
  private seen = new Map<string, number>()
  constructor(private ttlMs = 60 * 60_000, private max = 5_000) {}

  firstTime(e: SiteEvent, now = Date.now()): boolean {
    const key = `${e.type}|${e.siteId}|${e.at}`
    for (const [k, t] of this.seen) {
      if (now - t < this.ttlMs && this.seen.size <= this.max) break
      this.seen.delete(k)
    }
    if (this.seen.has(key)) return false
    this.seen.set(key, now)
    return true
  }
}

export function describe(e: SiteEvent): { title: string; text: string; emoji: string } {
  const when = new Date(e.at).toLocaleString('en-MY', { timeZone: process.env.ALERT_TIMEZONE || 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })
  switch (e.type) {
    case 'site.down':
      return { emoji: '🔴', title: `${e.siteName} is down`, text: `${e.url} stopped responding at ${when}.\nReason: ${e.detail || 'unknown'}` }
    case 'site.recovered':
      return { emoji: '🟢', title: `${e.siteName} is back up`, text: `${e.url} recovered at ${when}. ${e.detail}`.trim() }
    case 'site.dns_changed':
      return { emoji: '🟠', title: `${e.siteName}: DNS changed`, text: `${e.url} DNS changed at ${when}.\n${e.detail}\nIf you didn't make this change, check the domain's registrar and DNS host now.` }
  }
}
