import type { ReactNode } from 'react'
import { afterEach } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter, type AnyRoute } from '@tanstack/react-router'
import { SourceContext } from '../api/hooks'
import { createMockSource } from '../api/mock'
import type { DataSource } from '../api/source'
import { clearToast, forgetKept } from '../kit'
import { v2Routes } from '../routes'

afterEach(() => { cleanup(); clearToast(); localStorage.clear(); sessionStorage.clear(); forgetKept() })

function mount(routeTree: AnyRoute, path: string, source: DataSource) {
    const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: 0 } } })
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
    const source = Object.assign(createMockSource({ latency: 0 }), over), root = createRootRoute()
    return { source, router: mount(root.addChildren([...v2Routes(root)]), path, source) }
}
