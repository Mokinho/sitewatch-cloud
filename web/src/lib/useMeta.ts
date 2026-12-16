import { useEffect, useState } from 'react'
import { api, type Meta } from '../api'

const FALLBACK: Meta = { intervals: [15, 30, 60], default_interval: 15, max_sites: 5 }

/** The server's limits (allowed intervals, max sites). */
export function useMeta(): Meta {
  const [meta, setMeta] = useState<Meta>(FALLBACK)
  useEffect(() => {
    api.meta().then(setMeta).catch(() => undefined)
  }, [])
  return meta
}
