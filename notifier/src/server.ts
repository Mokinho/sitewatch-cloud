import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Dispatcher } from './dispatcher.js'
import { parseEvent, verifySignature } from './events.js'

export interface ServerOptions {
  secret: string
  /** Origins allowed to open the live event stream (the dashboard). */
  origins: string[]
  maxBody?: number
}

/**
 * POST /webhook  — signed events from the API (X-SiteWatch-Signature)
 * GET  /events   — Server-Sent Events stream of alerts for live dashboards
 * GET  /health   — status, enabled channels, connected listeners
 */
export function createNotifierServer(dispatcher: Dispatcher, opts: ServerOptions): Server {
  const maxBody = opts.maxBody ?? 64 * 1024

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local')
    cors(req, res, opts.origins)
    if (req.method === 'OPTIONS') return end(res, 204)

    if (req.method === 'GET' && url.pathname === '/health') {
      return json(res, 200, { status: 'ok', channels: dispatcher.channelNames, listeners: dispatcher.subscribers })
    }

    if (req.method === 'POST' && url.pathname === '/webhook') {
      let body: string
      try {
        body = await readBody(req, maxBody)
      } catch {
        return json(res, 413, { error: 'Body too large' })
      }
      if (!verifySignature(body, header(req, 'x-sitewatch-signature'), opts.secret)) {
        return json(res, 401, { error: 'Bad signature' })
      }
      let event
      try {
        event = parseEvent(body)
      } catch (err) {
        return json(res, 400, { error: (err as Error).message })
      }
      // Answer straight away; alerts are sent in the background so the API never waits on Telegram or email.
      json(res, 202, { accepted: true })
      void dispatcher.dispatch(event)
      return
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
      res.write(`retry: 5000\n\n`)
      for (const e of [...dispatcher.recent].reverse().slice(-10)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      const unsubscribe = dispatcher.subscribe((e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`))
      const ping = setInterval(() => res.write(`: ping\n\n`), 25_000)
      req.on('close', () => {
        clearInterval(ping)
        unsubscribe()
      })
      return
    }

    json(res, 404, { error: 'Not found' })
  })
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name]
  return Array.isArray(v) ? v[0] : v
}

function cors(req: IncomingMessage, res: ServerResponse, origins: string[]) {
  const origin = header(req, 'origin')
  if (origin && origins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  }
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > max) {
        reject(new Error('too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(data))
}

function end(res: ServerResponse, status: number) {
  res.writeHead(status)
  res.end()
}
