/** Tracks requests that take long enough to mean the free server is waking up. */
type Listener = (slow: boolean) => void

let active = 0
const listeners = new Set<Listener>()

export const slowRequest = {
  start() {
    active++
    if (active === 1) listeners.forEach((l) => l(true))
  },
  stop() {
    if (active === 0) return
    active--
    if (active === 0) listeners.forEach((l) => l(false))
  },
  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
