import type { Channel } from './channels.js'
import { Deduper, type SiteEvent } from './events.js'

export type Listener = (e: SiteEvent) => void

/** Fans one event out to every channel and live listener. A failing channel never blocks the others. */
export class Dispatcher {
  private listeners = new Set<Listener>()
  private dedupe = new Deduper()
  readonly recent: SiteEvent[] = []

  constructor(private channels: Channel[], private log: (msg: string) => void = console.error) {}

  get channelNames(): string[] {
    return this.channels.map((c) => c.name)
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  get subscribers(): number {
    return this.listeners.size
  }

  /** Returns false when the event was a duplicate and nothing was sent. */
  async dispatch(e: SiteEvent): Promise<{ sent: string[]; failed: string[]; duplicate: boolean }> {
    if (!this.dedupe.firstTime(e)) return { sent: [], failed: [], duplicate: true }
    this.recent.unshift(e)
    this.recent.length = Math.min(this.recent.length, 50)
    for (const fn of this.listeners) {
      try { fn(e) } catch { /* a broken live listener must not stop alerts */ }
    }
    const results = await Promise.allSettled(this.channels.map((c) => withRetry(() => c.send(e))))
    const sent: string[] = []
    const failed: string[] = []
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') sent.push(this.channels[i].name)
      else {
        failed.push(this.channels[i].name)
        this.log(`[notifier] ${this.channels[i].name} failed for ${e.type} ${e.siteId}: ${(r.reason as Error).message}`)
      }
    })
    return { sent, failed, duplicate: false }
  }
}

export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseMs = 500): Promise<T> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (err) {
      last = err
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, baseMs * 2 ** i))
    }
  }
  throw last
}
