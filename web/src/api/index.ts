import { createDemoApi } from './demo'
import { createHttpApi } from './http'
import type { Api } from './types'

/**
 * Two backends behind one interface: the SiteWatch Cloud .NET 8 API and an in-browser demo.
 * Builds with VITE_DEMO=true are demo-only; otherwise people choose on the sign-in page.
 */
const MODE_KEY = 'sitewatch.mode'
const demoOnly = import.meta.env.VITE_DEMO === 'true'
const live = demoOnly ? null : createHttpApi(import.meta.env.VITE_API_URL ?? 'http://localhost:5080/api')
const demo = createDemoApi()

export type Mode = 'live' | 'demo'

function readMode(): Mode {
  if (demoOnly) return 'demo'
  try {
    return localStorage.getItem(MODE_KEY) === 'demo' ? 'demo' : 'live'
  } catch {
    return 'live'
  }
}

let mode: Mode = readMode()

export const apiMode = {
  get: (): Mode => mode,
  demoOnly,
  set(next: Mode) {
    if (demoOnly) return
    mode = next
    try {
      localStorage.setItem(MODE_KEY, next)
    } catch {
      /* storage unavailable */
    }
  },
}

const current = (): Api => (mode === 'demo' || !live ? demo : live)

// A proxy so every page can keep importing `api` and always reach the active backend.
export const api = new Proxy({} as Api, {
  get(_target, prop: keyof Api) {
    const target = current()
    const value = target[prop]
    return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
  },
})

export { tokenStore } from './http'
export * from './types'
