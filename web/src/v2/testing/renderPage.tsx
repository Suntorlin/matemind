import type { ReactNode } from 'react'
import { afterEach, beforeAll } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter, type AnyRoute } from '@tanstack/react-router'
import { SourceContext } from '../api/hooks'
import { createMockSource } from '../api/mock'
import type { DataSource } from '../api/source'
import { clearToast, forgetKept } from '../kit'
import { PAGES } from '../pages'
import { v2Routes } from '../routes'

// The files of the pages are there, so a test does not wait for them.
beforeAll(async () => { await Promise.all(Object.values(PAGES).map((file) => file())) })
afterEach(() => { cleanup(); clearToast(); localStorage.clear(); sessionStorage.clear(); forgetKept() })

/** Reads every view of the page made last again, like a hint of the stream does. */
export const readAgain = () => { void last?.invalidateQueries({ queryKey: ['v2'] }) }
let last: QueryClient | undefined

function mount(routeTree: AnyRoute, path: string, source: DataSource) {
    const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: 0 } } })
    last = qc
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    render(<QueryClientProvider client={qc}><SourceContext.Provider value={source}><RouterProvider router={router as any} /></SourceContext.Provider></QueryClientProvider>)
    return router
}

/** For tests: one page on a data source, with a router that keeps the path. */
export function renderPage(page: ReactNode, source: DataSource = createMockSource({ latency: 0 })) {
    return mount(createRootRoute({ component: () => <>{page}</>, notFoundComponent: () => <>{page}</> }), '/', source)
}

/** For tests: the real v2 routes at one path, on demo data. `over` replaces methods of the source. */
export function renderAt(path: string, over: Partial<DataSource> = {}) {
    // The open ones are of the same list.
    const { items } = over, open = items && !over.openItems ? { openItems: async () => (await items()).items.filter((i) => i.side !== 'done') } : {}
    const source = Object.assign(createMockSource({ latency: 0 }), open, over), root = createRootRoute()
    return { source, router: mount(root.addChildren([...v2Routes(root)]), path, source) }
}
