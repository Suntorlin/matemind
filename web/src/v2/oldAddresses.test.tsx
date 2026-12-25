import { describe, expect, it } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { SourceContext } from './api/hooks'
import { createMockSource } from './api/mock'
import { newAddress, oldAddresses } from './oldAddresses'
import { v2Routes } from './routes'
import './testing/renderPage'

function go(path: string, itemOfSession = async (id: string): Promise<string | null> => (id === 's1' ? 'item1' : null)) {
    const source = Object.assign(createMockSource({ latency: 0 }), { itemOfSession }), root = createRootRoute()
    const router = createRouter({ routeTree: root.addChildren([...v2Routes(root), ...oldAddresses(root)]), history: createMemoryHistory({ initialEntries: [path] }) })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: 0 } } })}><SourceContext.Provider value={source}><RouterProvider router={router as any} /></SourceContext.Provider></QueryClientProvider>)
    return router
}

describe('an old address opens the page that has the thing now', () => {
    it.each([
        ['/settings', '/me/settings'], ['/settings/claudeAccounts', '/me/settings?g=accounts'], ['/settings/machines', '/me/settings?g=machines'], ['/settings/dataDiagnostics', '/me/settings?g=data'], ['/settings/nothing', '/me/settings'],
        ['/sessions', '/'], ['/sessions/new', '/'], ['/groups', '/'], ['/groups/g1', '/'], ['/debug/diff', '/'],
        ['/sessions/s1', '/items/item1'], ['/sessions/s1/terminal', '/tools/s1?t=terminal'], ['/sessions/s1/preview', '/tools/s1?t=preview'], ['/sessions/s1/files', '/tools/s1?t=files'], ['/sessions/s1/files?tab=changes', '/tools/s1?t=changes'],
        ['/sessions/s1/file?path=c3JjL2EudHM%3D&staged=true', '/tools/s1?t=changes&f=src%2Fa.ts&s=staged'], ['/sessions/s1/file?path=MjAyNg%3D%3D&tab=directories', '/tools/s1?t=files&f=2026']
    ])('%s → %s', async (from, to) => {
        const router = go(from)
        await waitFor(() => expect(decodeURIComponent(router.state.location.href).replace(/"/g, '')).toBe(decodeURIComponent(to)))
    })
    it('an address with no item says so and opens nothing else; one tap goes to 事项', async () => {
        const router = go('/sessions/gone')
        expect(await screen.findByText('这个旧地址没有对应的事')).toBeTruthy()
        expect(router.state.location.href).toBe('/sessions/gone')
        fireEvent.click(screen.getByRole('button', { name: '去事项' }))
        await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/items/))
    })
    it('a lookup that fails is not 「没有」: it says why and can be tried again', async () => {
        let up = false
        const router = go('/sessions/s1', async () => { if (!up) throw new Error('服务器没响应'); return 'item1' })
        expect(await screen.findByText(/这件事没取到/)).toBeTruthy()
        up = true
        fireEvent.click(screen.getByRole('button', { name: '重试' }))
        await waitFor(() => expect(router.state.location.href).toBe('/items/item1'))
    })
    it('any other address stays what it is', () => {
        for (const p of ['/', '/me/settings', '/items/a', '/settingsx', 'https://a.b/sessions/1']) expect(newAddress(p)).toBeNull()
    })
})

describe('no link leads to an old address', () => {
    it('in the whole app', () => {
        const files = Object.entries(import.meta.glob(['/src/**/*.{ts,tsx}', '!/src/**/*.test.*', '!/src/v2/oldAddresses.tsx', '!/src/api/client.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>)
        expect(files.length).toBeGreaterThan(50) // the files were really read
        const bad = files.flatMap(([f, raw]) => [...raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').matchAll(/['"`}](\/(?:sessions|groups|settings|debug)(?![\w-])[^'"`]*)/g)].map((m) => `${f}: ${m[1]}`))
        // The one place that is not a link: the hub finds the old session of a moved item by its old address in the brief.
            .filter((x) => x !== '/src/v2/api/hub.ts: /sessions/${sessionId}')
        expect(bad).toEqual([])
    })
})
