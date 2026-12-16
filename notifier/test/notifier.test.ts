import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { brevoEmail, telegram, type Channel } from '../src/channels.js'
import { Dispatcher, withRetry } from '../src/dispatcher.js'
import { Deduper, describe, parseEvent, sign, verifySignature, type SiteEvent } from '../src/events.js'
import { decodeAzure } from '../src/queues.js'
import { createNotifierServer } from '../src/server.js'

const event: SiteEvent = {
  type: 'site.down', siteId: '6fc30e10-bffe-4f0b-bc3a-7a59c25f37f5', siteName: 'Shop',
  url: 'https://shop.example', at: '2026-12-16T03:40:00+00:00', detail: 'HTTP 503',
}

test('signature matches the .NET API (HMAC-SHA256, lowercase hex)', () => {
  // Same body and secret as WebhookEventPublisher.Sign("{\"x\":1}", "secret") in the API tests.
  assert.equal(sign('{"x":1}', 'secret'), 'sha256=83830743d86527ff1b7e251328e56b070f2c790ca81199bdf5c31ff65fc919eb')
  assert.match(sign('{"x":1}', 'secret'), /^sha256=[0-9a-f]{64}$/)
  assert.ok(verifySignature('{"x":1}', sign('{"x":1}', 'secret'), 'secret'))
  assert.ok(!verifySignature('{"x":2}', sign('{"x":1}', 'secret'), 'secret'))
  assert.ok(!verifySignature('{"x":1}', sign('{"x":1}', 'other'), 'secret'))
  assert.ok(!verifySignature('{"x":1}', undefined, 'secret'))
  assert.ok(!verifySignature('{"x":1}', sign('{"x":1}', ''), ''))
})

test('parses and validates events', () => {
  assert.deepEqual(parseEvent(JSON.stringify(event)), event)
  assert.throws(() => parseEvent('{"type":"site.down"}'), /missing siteId/)
  assert.throws(() => parseEvent({ ...event, type: 'site.exploded' }), /Unknown event type/)
})

test('messages read well', () => {
  const d = describe({ ...event, type: 'site.dns_changed', detail: 'IP 203.0.113.10 → 198.51.100.7' })
  assert.match(d.title, /Shop: DNS changed/)
  assert.match(d.text, /198\.51\.100\.7/)
  assert.match(describe(event).text, /HTTP 503/)
})

test('deduper drops repeats within the window', () => {
  const d = new Deduper(1000)
  assert.ok(d.firstTime(event, 0))
  assert.ok(!d.firstTime(event, 500))
  assert.ok(d.firstTime({ ...event, type: 'site.recovered' }, 600))
  assert.ok(d.firstTime(event, 2000))
})

test('azure messages are base64, but plain JSON also works', () => {
  const json = JSON.stringify(event)
  assert.equal(decodeAzure(Buffer.from(json).toString('base64')), json)
  assert.equal(decodeAzure(json), json)
})

test('one failing channel does not stop the others', async () => {
  const got: string[] = []
  const ok: Channel = { name: 'ok', send: async (e) => { got.push(e.type) } }
  const broken: Channel = { name: 'broken', send: async () => { throw new Error('nope') } }
  const logs: string[] = []
  const d = new Dispatcher([broken, ok], (m) => logs.push(m))
  const r = await d.dispatch(event)
  assert.deepEqual(r.sent, ['ok'])
  assert.deepEqual(r.failed, ['broken'])
  assert.deepEqual(got, ['site.down'])
  assert.match(logs[0], /broken failed/)
  assert.ok((await d.dispatch(event)).duplicate)
})

test('retry backs off and eventually succeeds', async () => {
  let n = 0
  const v = await withRetry(async () => { if (++n < 3) throw new Error('flaky'); return 'done' }, 3, 1)
  assert.equal(v, 'done')
  assert.equal(n, 3)
})

test('telegram and brevo send the right requests', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const fake = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{}', { status: 200 }) }) as typeof fetch
  await telegram('TOKEN', '123', fake).send(event)
  await brevoEmail('KEY', 'a@x.com, b@x.com', 'alerts@x.com', fake).send(event)
  assert.equal(calls[0].url, 'https://api.telegram.org/botTOKEN/sendMessage')
  assert.match(JSON.parse(String(calls[0].init.body)).text, /Shop is down/)
  const email = JSON.parse(String(calls[1].init.body))
  assert.equal((calls[1].init.headers as Record<string, string>)['api-key'], 'KEY')
  assert.deepEqual(email.to, [{ email: 'a@x.com' }, { email: 'b@x.com' }])
  assert.match(email.subject, /Shop is down/)
})

test('webhook: accepts signed events, rejects tampered ones, streams to live listeners', async () => {
  const got: SiteEvent[] = []
  const d = new Dispatcher([{ name: 'memory', send: async (e) => { got.push(e) } }], () => {})
  const server = createNotifierServer(d, { secret: 's3cret', origins: ['https://mokinho.github.io'] })
  await new Promise<void>((r) => server.listen(0, r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const live: SiteEvent[] = []
    const unsubscribe = d.subscribe((e) => live.push(e))
    const body = JSON.stringify(event)

    const bad = await fetch(`${base}/webhook`, { method: 'POST', body, headers: { 'X-SiteWatch-Signature': sign(body, 'wrong') } })
    assert.equal(bad.status, 401)

    const ok = await fetch(`${base}/webhook`, { method: 'POST', body, headers: { 'X-SiteWatch-Signature': sign(body, 's3cret') } })
    assert.equal(ok.status, 202)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(got.length, 1)
    assert.equal(live[0].siteName, 'Shop')
    unsubscribe()

    const junk = '{"hello":1}'
    const invalid = await fetch(`${base}/webhook`, { method: 'POST', body: junk, headers: { 'X-SiteWatch-Signature': sign(junk, 's3cret') } })
    assert.equal(invalid.status, 400)

    const health = await (await fetch(`${base}/health`, { headers: { Origin: 'https://mokinho.github.io' } })).json()
    assert.deepEqual(health.channels, ['memory'])

    const cors = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.example' } })
    assert.equal(cors.headers.get('access-control-allow-origin'), null)
  } finally {
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
  }
})
