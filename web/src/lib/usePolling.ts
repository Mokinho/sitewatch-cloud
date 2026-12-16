import { useEffect, useRef } from 'react'

/** Calls fn every `ms` while the tab is visible. */
export function usePolling(fn: () => void, ms: number) {
  const saved = useRef(fn)
  saved.current = fn

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') saved.current()
    }, ms)
    return () => window.clearInterval(id)
  }, [ms])
}
