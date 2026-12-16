import { formatDuration, formatMs, formatUptime, hostOf, timeAgo } from './format'

describe('format helpers', () => {
  it('formats response times', () => {
    expect(formatMs(null)).toBe('—')
    expect(formatMs(240)).toBe('240 ms')
    expect(formatMs(1530)).toBe('1.53 s')
  })

  it('formats uptime', () => {
    expect(formatUptime(100)).toBe('100%')
    expect(formatUptime(99.5)).toBe('99.50%')
    expect(formatUptime(null)).toBe('—')
  })

  it('describes how long ago something happened', () => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    expect(timeAgo(null, now)).toBe('never')
    expect(timeAgo('2026-12-08T11:59:30Z', now)).toBe('just now')
    expect(timeAgo('2026-12-08T11:45:00Z', now)).toBe('15 min ago')
    expect(timeAgo('2026-12-08T09:00:00Z', now)).toBe('3 h ago')
  })

  it('formats durations and hosts', () => {
    expect(formatDuration(24)).toBe('24 min')
    expect(formatDuration(125)).toBe('2 h 5 min')
    expect(hostOf('https://shop.example.com/path')).toBe('shop.example.com')
  })
})
