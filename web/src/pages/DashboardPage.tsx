import { useState } from 'react'
import { api, type SiteInput } from '../api'
import { Modal } from '../components/Modal'
import { SiteForm } from '../components/SiteForm'
import { SiteTable } from '../components/SiteTable'
import { SummaryTiles } from '../components/SummaryTiles'
import { useAsync } from '../lib/useAsync'
import { usePolling } from '../lib/usePolling'
import { useMeta } from '../lib/useMeta'

export function DashboardPage() {
  const sites = useAsync(() => api.sites())
  const summary = useAsync(() => api.summary())
  const [adding, setAdding] = useState(false)
  const meta = useMeta()
  const count = sites.data?.length ?? 0
  const atLimit = count >= meta.max_sites

  // A new site is checked right away by the API; refresh quickly until its first result arrives.
  const pending = (sites.data ?? []).some((s) => s.is_active && s.status === 'unknown')
  usePolling(() => {
    void sites.reload()
    void summary.reload()
  }, pending ? 5_000 : 60_000)

  async function addSite(input: SiteInput) {
    await api.createSite(input)
    setAdding(false)
    await Promise.all([sites.reload(), summary.reload()])
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">{count} of {meta.max_sites} sites · checks every {meta.intervals[0]} min or more · refreshes every minute.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setAdding(true)} disabled={atLimit} title={atLimit ? `You can monitor up to ${meta.max_sites} sites` : undefined}>Add site</button>
      </div>

      {summary.data && <SummaryTiles summary={summary.data} />}

      {sites.error && <p className="error">{sites.error}</p>}
      {sites.loading && !sites.data ? <div className="skeleton" /> : sites.data && <SiteTable sites={sites.data} />}

      {adding && (
        <Modal title="Add a site" onClose={() => setAdding(false)}>
          <SiteForm intervals={meta.intervals} defaultInterval={meta.default_interval} onSubmit={addSite} onCancel={() => setAdding(false)} />
        </Modal>
      )}
    </>
  )
}
