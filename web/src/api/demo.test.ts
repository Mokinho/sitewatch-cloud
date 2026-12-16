import { createDemoApi } from './demo'
import { ApiError } from './types'

describe('demo API', () => {
  it('rejects the wrong password and accepts the demo account', async () => {
    const api = createDemoApi()
    await expect(api.login('demo@sitewatch.test', 'nope')).rejects.toBeInstanceOf(ApiError)
    await expect(api.login('demo@sitewatch.test', 'password')).resolves.toMatchObject({ user: { email: 'demo@sitewatch.test' } })
  })

  it('needs a sign-in before returning data', async () => {
    const api = createDemoApi()
    await expect(api.sites()).rejects.toMatchObject({ status: 401 })
  })

  it('returns sites with 24-hour stats and a summary that adds up', async () => {
    const api = createDemoApi()
    await api.login('demo@sitewatch.test', 'password')
    const sites = await api.sites()
    const summary = await api.summary()

    expect(sites.length).toBe(summary.sites)
    expect(summary.down).toBe(sites.filter((s) => s.status === 'down').length)
    expect(sites.find((s) => s.name === 'Portfolio')?.uptime_24h).toBe(100)
    expect(sites.find((s) => s.name === 'Staging site')?.status).toBe('down')
  })

  it('validates new sites like the Laravel API does', async () => {
    const api = createDemoApi()
    await api.login('demo@sitewatch.test', 'password')

    await expect(api.createSite({ name: '', url: 'not a url', check_interval_minutes: 5 })).rejects.toMatchObject({
      errors: { name: expect.any(Array), url: expect.any(Array) },
    })
    await expect(api.createSite({ name: 'Dup', url: 'https://mokinho.github.io/', check_interval_minutes: 5 })).rejects.toMatchObject({
      errors: { url: ['You are already monitoring this URL.'] },
    })

    const created = await api.createSite({ name: 'New', url: 'https://new.example.com', check_interval_minutes: 5 })
    expect((await api.sites()).some((s) => s.id === created.id)).toBe(true)
  })
})
