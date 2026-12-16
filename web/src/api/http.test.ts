import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHttpApi, tokenStore } from './http'
import { ApiError } from './types'

function reply(status: number, body: unknown) {
  return Promise.resolve(new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
}

afterEach(() => {
  vi.restoreAllMocks()
  tokenStore.set(null)
})

describe('.NET API adapter', () => {
  it('maps a site from the API into the dashboard shape', async () => {
    tokenStore.set('jwt')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      reply(200, [{
        id: 'a1', name: 'Shop', url: 'https://shop.example', isUp: false, lastCheckedAt: '2026-12-16T02:00:00Z',
        uptime24h: 98.5, avgResponseMs24h: 320, openIncidents: 1, checkIntervalMinutes: 15, isActive: true,
        lastStatusCode: 503, lastResponseMs: 900, sslDaysLeft: 5, lastError: 'HTTP 503', createdAt: null,
      }]),
    )
    const [site] = await createHttpApi('https://api.test/api').sites()

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/sites')
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer jwt')
    expect(site).toMatchObject({ id: 'a1', status: 'down', last_http_status: 503, check_interval_minutes: 15, uptime_24h: 98.5 })
    expect(site.ssl).toMatchObject({ days_left: 5, expiring_soon: true })
  })

  it('sends snake_case form fields as camelCase', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      reply(201, { id: 'b2', name: 'Blog', url: 'https://blog.example', isUp: null, checkIntervalMinutes: 30, isActive: true }),
    )
    await createHttpApi('/api').createSite({ name: 'Blog', url: 'https://blog.example', check_interval_minutes: 30 })
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ name: 'Blog', url: 'https://blog.example', checkIntervalMinutes: 30 })
  })

  it('turns ASP.NET validation problems into field errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      reply(400, { title: 'One or more validation errors occurred.', errors: { checkIntervalMinutes: ['Choose one of: 5, 10, 15, 30, 60 minutes.'] } }),
    )
    const err = await createHttpApi('/api').createSite({ name: 'x', url: 'https://x.example', check_interval_minutes: 7 }).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.errors.check_interval_minutes[0]).toMatch(/Choose one/)
  })

  it('signs in straight after registering', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      reply(201, { token: 't', expiresAt: '2026-12-17T00:00:00Z', user: { id: 'u1', name: 'Faiq', email: 'f@example.com' } }),
    )
    const res = await createHttpApi('/api').register({ name: 'Faiq', email: 'f@example.com', password: 'long-password', password_confirmation: 'long-password' })
    expect(res).toEqual({ token: 't', user: { id: 'u1', name: 'Faiq', email: 'f@example.com' } })
  })
})
