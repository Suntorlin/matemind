import { API_V2_BASE } from '@matemind/protocol/v2'
import { createMockSource } from './mock'
import { createHubSource, type HubLink } from './hub'
import type { DataSource } from './source'

export type SourceKind = 'mock' | 'hub'
export type SwitchingSource = DataSource & { ready: Promise<SourceKind> }

/**
 * The app's data source.
 * Production build: always the hub. If the hub fails, each page shows its error and 重试; demo data never
 * stands in for real data (a failing hub showed a fake inbox).
 * Demo build (VITE_DEMO=1): always the made-up data.
 * Dev server only: it asks the hub once (GET /api/v2/me); 404 or no answer → demo data, and the pages say so.
 * There `?source=mock|hub|auto` in the URL forces a choice and is remembered.
 */
export function createSource(link: HubLink, opts: { allowDemo?: boolean } = {}): SwitchingSource {
    // The public demo (web/src/demo): made-up data, no hub at all.
    if (import.meta.env.VITE_DEMO === '1') return Object.assign(createMockSource(), { ready: Promise.resolve('mock' as const) })
    const allowDemo = opts.allowDemo ?? import.meta.env.DEV
    if (!allowDemo) return hubOnly(link)
    const fromUrl = new URLSearchParams(window.location.search).get('source')
    if (fromUrl === 'mock' || fromUrl === 'hub') localStorage.setItem('v2.source', fromUrl)
    if (fromUrl === 'auto') localStorage.removeItem('v2.source')
    const forced = localStorage.getItem('v2.source') as SourceKind | null

    const probe = async (): Promise<SourceKind> => {
        if (forced) return forced
        // Wait one tick so the caller can hand over the token before the first request.
        await Promise.resolve()
        try {
            const token = link.token()
            const res = await fetch(link.url(`${API_V2_BASE}/me`), { headers: token ? { authorization: `Bearer ${token}` } : {} })
            // Only "no v2 here" means demo data. 401/403 is a login problem on a real v2 hub: stay on the hub
            // so the pages show the real error instead of pretending with demo data.
            // Any answer but 404 means a v2 router is there (200, 401, 501 not built yet, 500 a hub fault): stay on
            // the hub so each page block shows the real state. Only 404 or no answer means no v2 here at all.
            return res.status === 404 ? 'mock' : 'hub'
        } catch {
            return 'mock'
        }
    }
    const ready = probe()
    let impl: DataSource | null = null
    const get = async () => (impl ??= (await ready) === 'hub' ? createHubSource(link) : createMockSource())

    return new Proxy({} as SwitchingSource, {
        get(_t, prop: string) {
            if (prop === 'ready') return ready
            if (prop === 'kind') return impl?.kind ?? 'mock'
            if (prop === 'then') return undefined
            return async (...args: unknown[]) => {
                const s = await get()
                return (s as unknown as Record<string, (...a: unknown[]) => unknown>)[prop](...args)
            }
        },
    })
}

/** The production source: the hub, with no probe and no demo fallback. */
function hubOnly(link: HubLink): SwitchingSource {
    return Object.assign(createHubSource(link), { ready: Promise.resolve('hub' as const) })
}

export { SourceContext } from './hooks'
