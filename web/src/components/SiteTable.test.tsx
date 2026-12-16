import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Site } from '../api'
import { SiteTable } from './SiteTable'

const site = (over: Partial<Site>): Site => ({
  id: 1,
  name: 'Site',
  url: 'https://site.example.com',
  check_interval_minutes: 5,
  is_active: true,
  status: 'up',
  last_http_status: 200,
  last_response_ms: 120,
  last_checked_at: new Date().toISOString(),
  uptime_24h: 100,
  avg_response_ms_24h: 120,
  ssl: { expires_at: null, days_left: 60, expiring_soon: false },
  created_at: null,
  ...over,
})

describe('SiteTable', () => {
  it('shows an empty state', () => {
    render(<SiteTable sites={[]} />, { wrapper: MemoryRouter })
    expect(screen.getByText('No sites yet')).toBeInTheDocument()
  })

  it('lists down sites first and flags expiring certificates', () => {
    render(
      <SiteTable
        sites={[
          site({ id: 1, name: 'Alpha' }),
          site({ id: 2, name: 'Zulu', status: 'down', uptime_24h: 90 }),
          site({ id: 3, name: 'Bravo', ssl: { expires_at: null, days_left: 5, expiring_soon: true } }),
        ]}
      />,
      { wrapper: MemoryRouter },
    )

    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[0]).getByText('Zulu')).toBeInTheDocument()
    expect(within(rows[0]).getByText('Down')).toBeInTheDocument()
    expect(screen.getByText('5 days')).toHaveClass('text-warn')
    expect(screen.getByRole('link', { name: /Alpha/ })).toHaveAttribute('href', '/sites/1')
  })
})
