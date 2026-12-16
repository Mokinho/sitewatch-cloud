import { useEffect, useState } from 'react'
import { slowRequest } from '../lib/slow'

/** Shown while a request is slow — usually the free server waking from sleep. */
export function WakeNotice() {
  const [slow, setSlow] = useState(false)
  useEffect(() => slowRequest.subscribe(setSlow) as () => void, [])
  if (!slow) return null
  return (
    <div className="wake" role="status">
      <span className="spinner" aria-hidden="true" />
      Waking up the server… free hosting sleeps when idle, so the first request can take up to a minute.
    </div>
  )
}
