/**
 * v2 preview: every v2 page on demo data, no login. For design review and screenshots.
 * Open /preview.html#/ (hash routes). Not part of the shipped app.
 */
import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Outlet, RouterProvider, createHashHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import '../index.css'
import './styles/index.css'
import { SourceContext } from './api/hooks'
import { createCardSource } from './api/cardMock'
import { createMockSource } from './api/mock'
import { SourceError, type DataSource } from './api/source'
import { v2Routes } from './routes'

/**
 * ?state=loading|error|empty shows that state on every page (for review and screenshots).
 * ?demo=card: one item with several questions out of several reports; card5 has two more.
 * Offline: the browser's own offline switch (DevTools or Playwright setOffline).
 */
const q = new URLSearchParams(location.search)
// The hash router reads the search of the page as part of its own: 「#/review?a=x」 would open question 「x?demo=card」.
if (location.search && location.hash.includes('?')) history.replaceState(null, '', location.pathname + location.hash)

function stateSource(): DataSource {
    const latency = Number(q.get('latency') ?? 80), base = /^card/.test(q.get('demo') ?? '') ? createCardSource({ latency, more: q.get('demo') === 'card5' }) : createMockSource({ latency })
    const state = q.get('state')
    if (!state) return base
    return new Proxy(base, {
        get(target, prop: string) {
            const v = (target as unknown as Record<string, unknown>)[prop]
            if (typeof v !== 'function') return v
            if (state === 'loading') return () => new Promise(() => {})
            if (state === 'error' && !['employees'].includes(prop)) return () => Promise.reject(new SourceError('服务器没响应。', 'unavailable'))
            if (state === 'empty') {
                const empty: Record<string, unknown> = {
                    home: { decided: [], now: null, inbox: [], items: [], notes: [], recent: [], itemCount: 0 },
                    items: { summary: '你还没有在跟的事。', items: [], doneCount: 0 },
                    gallery: [],
                }
                if (prop in empty) return async () => empty[prop]
                if (prop === 'employees') return async () => (await base.employees()).map((e) => ({ ...e, state: 'done', now: '空着', lastDelivery: null }))
            }
            return (v as (...a: unknown[]) => unknown).bind(target)
        },
    })
}

function Root() {
    const [source] = useState(stateSource)
    return (
        <SourceContext.Provider value={source}>
            <Outlet />
        </SourceContext.Provider>
    )
}

const root = createRootRoute({ component: Root })
const router = createRouter({ routeTree: root.addChildren([...v2Routes(root)]), history: createHashHistory() })
const qc = new QueryClient({ defaultOptions: { queries: { retry: 0 } } })

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <QueryClientProvider client={qc}>
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            <RouterProvider router={router as any} />
        </QueryClientProvider>
    </React.StrictMode>,
)
