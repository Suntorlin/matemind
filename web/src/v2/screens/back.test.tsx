import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import type { GalleryItem } from '@/types/api'
import { PAGES } from '../pages'
import { renderAt } from '../testing/renderPage'

/** Every 返回 on the real routes: it leaves a page and never adds one, so two of them cannot send the user to and fro. */
const work = (n: number): GalleryItem => ({ reportId: `w${n}`, sharePath: `/share/r/w${n}`, addedAt: n, starredAt: null, expiresAt: null, title: `作品 ${n}`, lead: null, keyStat: null, stats: [], status: 'done', sessionId: null, createdAt: n, updatedAt: n, hasPage: false, coverPath: null, shareUrl: '', assetCount: 0 })
const works = [work(1), work(2), work(3)]
const shelf = vi.hoisted(() => ({ removed: new Set<string>() }))
vi.mock('@/hooks/queries/useGallery', () => ({
    useHandbook: () => null, useIsHandbook: () => false, useKeepHandbook: () => true,
    useGallery: () => ({ items: works.filter((w) => !shelf.removed.has(w.reportId)), isLoading: false, error: null }),
    useGalleryActions: () => ({ put: { mutate: () => {} }, remove: { mutateAsync: async (id: string) => { shelf.removed.add(id) }, isPending: false, isError: false } }),
}))
vi.mock('@/hooks/queries/useSessions', () => ({ useSessions: () => ({ sessions: [] }) }))
vi.mock('@/lib/use-translation', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'zh-CN' }) }))
vi.mock('../kit/optionalApi', () => ({ useOptionalApi: () => ({}), useWallLink: () => ({ hubUrl: (p: string) => p }) }))
vi.mock('@/components/AssistantChat/ReportFrame', () => ({ ReportFrame: () => null }))
beforeAll(() => { Element.prototype.scrollTo ??= () => {} })
afterEach(() => shelf.removed.clear())

type Router = ReturnType<typeof renderAt>['router']
const at = (router: Router, href: string) => waitFor(() => expect(router.state.location.href).toBe(href))
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
const openLink = async (href: string) => fireEvent.click(await waitFor(() => { const a = document.querySelector(`.m-main a[href="${href}"]`); expect(a).toBeTruthy(); return a! }))
const openWork = async () => fireEvent.click((await screen.findAllByText('作品 3'))[0])

describe('返回', () => {
    it('我 → 设置 → three groups → 返回 is 我 at once', async () => {
        const { router } = renderAt('/me')
        await openLink('/me/settings'); await at(router, '/me/settings')
        for (const g of ['machines', 'data', 'about']) { await openLink(`/me/settings?g=${g}`); await at(router, `/me/settings?g=${g}`) }
        await press('回到我'); await at(router, '/me')
    })

    it('我 → 展厅 → a work → the next one → 返回 → 返回 is 我 again', async () => {
        const { router } = renderAt('/me')
        await openLink('/me/gallery'); await at(router, '/me/gallery')
        await openWork(); await waitFor(() => expect(router.state.location.href).toMatch(/\?r=w\d$/))
        const first = router.state.location.href
        await press('下一件'); await waitFor(() => expect(router.state.location.href).not.toBe(first))
        await press('展厅'); await at(router, '/me/gallery')
        await press('回到我'); await at(router, '/me')
    })

    it('a work opened by its link: 返回 is 收件箱 and is called so, and the work does not come back', async () => {
        const { router } = renderAt('/me/gallery?r=w2')
        await press('收件箱'); await at(router, '/')
        expect(router.history.length).toBe(1)
    })

    it('a work opened by its link and taken down: 展厅, where the others are', async () => {
        const { router } = renderAt('/me/gallery?r=w2')
        await press('移出展厅'); await press('移出'); await at(router, '/me/gallery')
    })

    it('a work taken down leaves one 展厅 behind it, not two', async () => {
        const { router } = renderAt('/me')
        await openLink('/me/gallery'); await at(router, '/me/gallery')
        await openWork(); await waitFor(() => expect(router.state.location.href).toMatch(/\?r=/))
        await press('移出展厅'); await press('移出'); await at(router, '/me/gallery')
        await press('回到我'); await at(router, '/me')
    })

    it('from 收件箱 into an item: 返回 is 收件箱, not the list of 事项', async () => {
        const { router } = renderAt('/')
        const row = await waitFor(() => { const a = document.querySelector<HTMLAnchorElement>('.m-main a[href^="/items/"]'); expect(a).toBeTruthy(); return a! })
        fireEvent.click(row); await at(router, row.getAttribute('href')!)
        await press('返回'); await at(router, '/')
    })

    it('the browser brought the tab back without the pages before it: 返回 is 收件箱, and not nothing', async () => {
        const { router } = renderAt('/items/i-x')
        await screen.findByLabelText('接着说')
        // The page still has its number, and going back does nothing.
        Object.assign(router.history.location.state, { __TSR_index: 4 })
        vi.spyOn(router.history, 'back').mockImplementation(() => {})
        await press('返回'); await at(router, '/')
    })

    it('the page it goes to is not loaded yet: it says that it opens, and the old page does not stand there as if nothing was pressed', async () => {
        const file = PAGES.home
        let come = () => {}
        PAGES.home = () => new Promise<void>((r) => { come = r }).then(file)
        try {
            renderAt('/items/i-x')
            await press('返回')
            expect(await screen.findByLabelText('正在打开')).toBeInTheDocument()
            come()
            await waitFor(() => expect(screen.queryByLabelText('正在打开')).toBeNull())
        } finally { PAGES.home = file }
    })

    it('from 任务总览 into an employee: 返回 is 任务总览', async () => {
        const { router } = renderAt('/me/overview')
        const row = await waitFor(() => { const a = document.querySelector<HTMLAnchorElement>('.m-main a[href^="/staff/"]'); expect(a).toBeTruthy(); return a! })
        fireEvent.click(row); await at(router, row.getAttribute('href')!)
        await press('回到员工'); await at(router, '/me/overview')
        await press('回到收件箱'); await at(router, '/')
    })

    it('a group of 设置 opened from its list on a phone: 返回 is the list', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('760px'), addEventListener() {}, removeEventListener() {} }))
        try {
            const { router } = renderAt('/me/settings')
            await openLink('/me/settings?g=about'); await at(router, '/me/settings?g=about')
            await press('回到设置'); await at(router, '/me/settings')
        } finally { vi.unstubAllGlobals() }
    })

    for (const [path, name] of [['/staff/ds', '回到收件箱'], ['/me/memory', '回到收件箱'], ['/me/schedules', '回到收件箱'], ['/me/runtime', '回到收件箱'], ['/me/settings', '回到收件箱'], ['/me/overview', '回到收件箱'], ['/me/gallery', '回到收件箱'], ['/handover', '回到收件箱'], ['/items/i-x', '返回'], ['/r/r-brief', '返回']] as const) {
        it(`${path} opened by its link: 返回 puts 收件箱 in its place, and says so`, async () => {
            const { router } = renderAt(path)
            await press(name); await at(router, '/')
            expect(router.history.length).toBe(1)
        })
    }

    it('过一遍 opened by its link: Esc puts 收件箱 in its place', async () => {
        const review = renderAt('/review').router
        await screen.findAllByRole('button'); fireEvent.keyDown(document.body, { key: 'Escape' })
        await at(review, '/'); expect(review.history.length).toBe(1)
    })
})

describe('员工 › 看他的设置', () => {
    it('the address opens the settings of the employee', async () => {
        renderAt('/staff/ds?t=set')
        expect(await screen.findByRole('list', { name: '设置' })).toBeTruthy()
    })
})
