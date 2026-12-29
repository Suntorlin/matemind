import { createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { PAGE_FILES } from './pageFiles'
import { PAGES } from './pages'
import { v2Routes } from './routes'

describe('the page file named in index.html', () => {
    it('every address of the routes has one, and it is the file that the route opens', async () => {
        const root = createRootRoute(), routes = v2Routes(root), router = createRouter({ routeTree: root.addChildren([...routes]), history: createMemoryHistory() })
        const files = import.meta.glob('./screens/*.tsx')
        for (const path of Object.keys(router.routesByPath)) {
            if (path === '/tools/$id') continue // rare, and it has a sign of its own while it loads
            const at = path.replace('$id', 'x1'), hits = PAGE_FILES.filter(([re]) => new RegExp(re).test(at))
            expect(hits, at).toHaveLength(1)
            expect(files[`./screens/${hits[0]![1]}.tsx`], at).toBeTruthy()
        }
        expect(new Set(PAGE_FILES.map(([, f]) => f)).size).toBe(Object.keys(PAGES).length)
        for (const [, file] of PAGE_FILES) expect(Object.values(PAGES).some((p) => String(p).includes(`/screens/${file}.tsx`) || String(p).includes(`./screens/${file}`)), file).toBe(true)
    })
})
