import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'

import { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'
import { createGalleryRoutes, keyStatOf, leadOf } from './gallery'
import { createPublicReportsRoutes } from './publicReports'

const MARKDOWN = [
    '# 周报',
    '',
    '净扣 **$22,082**，比上周多 10.6%；订阅现金涨了 48%。',
    '',
    '```stats',
    '433 | 本周报告',
    '*48% | 订阅现金 | 比上周',
    '```'
].join('\n')

function setup(namespace = 'default') {
    const store = new Store(':memory:')
    const report = store.reports.createReport({ namespace: 'default', title: '周报', markdown: MARKDOWN })
    const app = new Hono<WebAppEnv>()
    app.use('/api/*', async (c, next) => {
        c.set('namespace', namespace)
        c.set('userId', 1)
        await next()
    })
    app.route('/api', createGalleryRoutes({
        store,
        getReportPublicBaseUrl: () => ({ value: 'https://reports.example.com', source: 'default', envOverride: false } as never)
    }))
    app.route('/', createPublicReportsRoutes({ store, reportsStorageDir: '/tmp/none' }))
    const put = (body: unknown) => app.request(`http://localhost/api/gallery/${report.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    })
    return { store, app, report, put }
}

describe('gallery', () => {
    it('adds a report for 30 days and lists it with its lead and key number', async () => {
        const { app, put } = setup()
        const before = Date.now()
        const added = await put({})
        expect(added.status).toBe(201)

        const { items } = await (await app.request('http://localhost/api/gallery')).json() as { items: Array<Record<string, unknown>> }
        expect(items).toHaveLength(1)
        const item = items[0]!
        expect(item.lead).toBe('净扣 $22,082，比上周多 10.6%；订阅现金涨了 48%。')
        expect(item.keyStat).toEqual({ value: '48%', label: '订阅现金' })
        expect(item.expiresAt as number).toBeGreaterThanOrEqual(before + 30 * 86_400_000)
        expect(String(item.shareUrl)).toStartWith('https://reports.example.com/share/r/')
    })

    it('a starred report stays on show after its period ends', async () => {
        const { store, report, put } = setup()
        await put({ expiresInDays: 7, starred: true })
        store.reports.putGalleryEntry({ reportId: report.id, namespace: 'default', expiresAt: Date.now() - 1000 })
        expect(store.reports.isOnShow(report.id)).toBe(true)
        await put({ starred: false })
        expect(store.reports.isOnShow(report.id)).toBe(false)
    })

    it('keeps an expired share link open while the report is on show, and only then', async () => {
        const { store, app, report, put } = setup()
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default', expiresAt: Date.now() - 1000 })
        const open = () => app.request(`http://localhost/share/r/${share.token}`)
        expect((await open()).status).toBe(404)

        await put({ expiresInDays: null })
        expect((await open()).status).toBe(200)

        await app.request(`http://localhost/api/gallery/${report.id}`, { method: 'DELETE' })
        expect((await open()).status).toBe(404)
    })

    it('candidates leave out reports already on show and find a report by its share link', async () => {
        const { store, app, report, put } = setup()
        const other = store.reports.createReport({ namespace: 'default', title: '月报', markdown: '' })
        await put({})
        const list = async (q = '') => (await (await app.request(`http://localhost/api/gallery/candidates?q=${encodeURIComponent(q)}`)).json() as { candidates: Array<{ reportId: string; inGallery: boolean }> }).candidates
        expect((await list()).map((c) => c.reportId)).toEqual([other.id])

        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        expect(await list(`https://reports.example.com/share/r/${share.token}`)).toEqual([expect.objectContaining({ reportId: report.id, inGallery: true })])
        // The address of its page in the app does it too, however it was opened.
        for (const at of [`https://m.example.com/r/${other.id}`, `/items/line-1?r=${other.id}`, `https://m.example.com/me/gallery?r=${other.id}`]) expect((await list(at)).map((c) => c.reportId)).toEqual([other.id])
        expect(await list('https://m.example.com/r/no-such-report')).toEqual([])
    })

    it('tells by share link whether a report is on the wall', async () => {
        const { store, app, report, put } = setup()
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const look = async () => await (await app.request(`http://localhost/api/gallery/by-token/${share.token}`)).json()
        expect(await look()).toEqual({ reportId: report.id, inGallery: false, starred: false })
        await put({ starred: true })
        expect(await look()).toEqual({ reportId: report.id, inGallery: true, starred: true })
    })

    it('pages candidates without losing reports written in the same millisecond, and counts them in quarter hours', async () => {
        const { store, app } = setup()
        const at = Date.UTC(2026, 11, 7, 2)
        const db = (store as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => void } } }).db
        const ids = [0, 0, 0, 1].map((daysBack, i) => {
            const report = store.reports.createReport({ namespace: 'default', title: `r${i}`, markdown: '' })
            db.prepare('UPDATE reports SET created_at = ? WHERE id = ?').run(at - daysBack * 86_400_000, report.id)
            return report.id
        })
        const range = `since=${at - 2 * 86_400_000}&until=${at + 1}`
        const get = async (path: string) => await (await app.request(`http://localhost/api/gallery/${path}`)).json() as Record<string, Array<Record<string, unknown>>>
        const seen: string[] = []
        let cursor = ''
        for (let page = 0; page < 4; page += 1) {
            const list = (await get(`candidates?${range}&limit=2${cursor}`)).candidates!
            seen.push(...list.map((c) => String(c.reportId)))
            const last = list[list.length - 1]
            if (!last || list.length < 2) break
            cursor = `&beforeAt=${last.createdAt}&beforeId=${last.reportId}`
        }
        expect(seen.sort()).toEqual([...ids].sort())
        const { buckets } = await get(`candidates/buckets?${range}`)
        expect(buckets).toEqual([{ at, count: 3 }, { at: at - 86_400_000, count: 1 }])
    })

    it('a handbook hangs itself once, says whose it is, and stays on the employee page when it leaves the wall', async () => {
        const { store, app, report } = setup()
        const get = async (path: string) => await (await app.request(`http://localhost/api/gallery${path}`)).json() as { items: Array<Record<string, unknown>>; handbooks: Array<Record<string, unknown>> }
        const made = store.reports.createReport({ namespace: 'default', title: '《搜索手册》', markdown: '先看收录，再看排名和点击。', metadata: { handbook: 'e1' } })
        expect((await get('')).items).toEqual([expect.objectContaining({ reportId: made.id, handbook: 'e1', expiresAt: expect.any(Number) })])

        await app.request(`http://localhost/api/gallery/${made.id}`, { method: 'DELETE' })
        store.reports.updateReport({ id: made.id, namespace: 'default', markdown: '先看收录，再看排名。' })
        expect((await get('')).items).toEqual([])
        expect((await get('/handbooks')).handbooks).toEqual([expect.objectContaining({ employeeId: 'e1', reportId: made.id, lead: '先看收录，再看排名。' })])

        // An existing report becomes one with its mark, also when the mark comes as JSON text.
        store.reports.updateReport({ id: report.id, namespace: 'default', metadata: '{"handbook":"e2"}' })
        expect((await get('')).items.map((x) => [x.reportId, x.handbook])).toEqual([[report.id, 'e2']])
    })

    it('the links of a handbook close after three days, a star does not hold them, and opening it starts the time again', async () => {
        const { store, app, report } = setup()
        const made = store.reports.createReport({ namespace: 'default', title: '《搜索手册》', markdown: 'x', metadata: { handbook: 'e1' } }), id = made.id
        const share = store.reports.createShare({ reportId: id, namespace: 'default', expiresAt: Date.now() - 1000 })
        const link = async () => (await app.request(`http://localhost/share/r/${share.token}`)).status
        const open = async (x: string) => await (await app.request(`http://localhost/api/gallery/handbooks/${x}/open`, { method: 'POST' })).json() as { item: { expiresAt: number } | null }
        expect(await link()).toBe(200)
        store.reports.putGalleryEntry({ reportId: id, namespace: 'default', expiresAt: Date.now() - 1, starred: true })
        expect(await link()).toBe(404)
        const left = (await open(id)).item!.expiresAt - Date.now()
        expect(Math.round(left / 3_600_000)).toBe(72)
        expect(await link()).toBe(200)

        // Not a handbook, or taken off the wall: nothing is hung again.
        expect((await open(report.id)).item).toBeNull()
        await app.request(`http://localhost/api/gallery/${id}`, { method: 'DELETE' })
        expect((await open(id)).item).toBeNull()
        expect(store.reports.getGalleryEntry(id)).toBeNull()
    })

    it('gives an expired work a link that opens', async () => {
        const { store, app, report, put } = setup()
        const old = store.reports.createShare({ reportId: report.id, namespace: 'default', expiresAt: Date.now() - 1000 })
        await put({})
        store.reports.putGalleryEntry({ reportId: report.id, namespace: 'default', expiresAt: Date.now() - 1000 })
        const { items } = await (await app.request('http://localhost/api/gallery')).json() as { items: Array<{ sharePath: string }> }
        expect(items[0]!.sharePath).not.toContain(old.token)
        expect((await app.request(`http://localhost${items[0]!.sharePath}`)).status).toBe(200)
    })

    it('does not reach a report in another namespace', async () => {
        const { put } = setup('other')
        expect((await put({})).status).toBe(404)
    })
})

describe('gallery card text', () => {
    it('skips headings, callouts and code for the lead', () => {
        expect(leadOf('# T\n\n> [!NOTE]\n> x\n\n```\ncode\n```\n\n结论：上线完成，耗时 3 天。')).toBe('结论：上线完成，耗时 3 天。')
    })

    it('takes the first line when no stats line is marked', () => {
        expect(keyStatOf('~~~stats\n265 | 整页报告 | 37%\n~~~')).toEqual({ value: '265', label: '整页报告' })
        expect(keyStatOf('no stats')).toBeNull()
    })
})
