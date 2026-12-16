import type { Status } from '../api'

const LABEL: Record<Status | 'paused', string> = { up: 'Up', down: 'Down', unknown: 'Checking…', paused: 'Paused' }

export function StatusBadge({ status, active = true }: { status: Status; active?: boolean }) {
  const key = active ? status : 'paused'
  return (
    <span className={`badge badge-${key}`}>
      <span className="dot" aria-hidden="true" />
      {LABEL[key]}
    </span>
  )
}
