import { QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/query-client'
import { createHubSource } from './hub'
import { v2Keys } from './hooks'
import { MOST_SIZE, Reads, weigh } from './reads'

/** What was looked at once must not stay for the whole day. */

type Rep = { title: string; updatedAt: number; html: string; token?: string }
function hub() {
    const reports: Record<string, Rep> = { R1: { title: '一', updatedAt: 1, html: '<p>一</p>', token: 'tok1' }, R2: { title: '二', updatedAt: 1, html: '<p>二</p>' } }
    const summary = (id: string) => ({ id, title: reports[id]!.title, kind: 'delivery', lineId: null, employeeId: 'e1', shareToken: reports[id]!.token ?? null, status: null, updatedAt: reports[id]!.updatedAt })
    const idOf = (ref: string) => (reports[ref] ? ref : Object.keys(reports).find((k) => reports[k]!.token === ref))
    let asked: string[] = [], listDown = false
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = new URL(url, 'http://hub'), path = u.pathname.replace('/api/v2', '')
        asked.push(`${init.method === 'POST' ? 'POST ' : ''}${path}${u.searchParams.get('refs') ? ` ${u.searchParams.get('refs')}` : ''}${u.searchParams.get('before') ? ' before' : ''}`)
        if (init.method === 'POST') return new Response('{"ok":true}')
        if (path === '/reports') { if (listDown) return new Response('{}', { status: 502 }); const id = idOf(u.searchParams.get('refs') ?? ''); return new Response(JSON.stringify({ items: id ? [{ ...summary(id), refs: [u.searchParams.get('refs')] }] : [], nextCursor: null })) }
        const ref = /^\/reports\/(\w+)$/.exec(path)?.[1], id = ref && idOf(ref)
        if (ref) return id ? new Response(JSON.stringify({ summary: summary(id), markdown: '# 一\n\n字', html: reports[id]!.html })) : new Response('{"code":"not_found"}', { status: 404 })
        const said = /^\/lines\/(\w+)\/messages$/.exec(path)?.[1], part = u.searchParams.get('before') ? 'old' : 'new'
        if (said) return new Response(JSON.stringify({ items: [{ id: `${said}-${part}`, role: 'agent', text: part, createdAt: part === 'old' ? 1 : 2, attachments: [] }], hasMore: part === 'new', before: part === 'new' ? 'cur' : null, busy: false, work: [{ roundId: `r-${part}`, since: 0, until: 5, steps: 1 }] }))
        if (/^\/items\/\w+$/.test(path)) return new Response('{"code":"not_found"}', { status: 404 })
        return new Response(JSON.stringify({ items: [], domains: [] }))
    }))
    const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
    s.follow.up(true)
    return { s, reports, listDown: (on: boolean) => { listDown = on }, asked: () => { const l = asked.filter((x) => x.includes('/reports') || x.includes('/messages')); asked = []; return l } }
}
beforeEach(() => { vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('a report on screen is read whole only when it changed itself', () => {
    it('another report changed: nothing is asked', async () => {
        const h = hub(); await h.s.report('R1'); h.asked()
        h.s.follow.hint({ type: 'report', reportId: 'R2' })
        await h.s.report('R1')
        expect(h.asked()).toEqual([])
    })
    it('a delivery elsewhere, a write of the user, a break of the stream, ten minutes: only its summary is asked', async () => {
        const h = hub(), first = await h.s.report('R1'); h.asked()
        const doubts = [() => h.s.follow.hint({ type: 'delivery', lineId: 'x', deliveryId: 'd' }), () => h.s.follow.hint({ type: 'report', reportId: '' }), () => h.s.follow.all(), () => h.s.markItems(['x'], { pinned: true }), () => { vi.setSystemTime(Date.now() + 11 * 60_000) }]
        for (const doubt of doubts) { await doubt(); expect(await h.s.report('R1')).toEqual({ ...first, date: expect.any(String) }); expect(h.asked().filter((x) => !x.startsWith('POST'))).toEqual(['/reports R1']) }
    })
    it('it changed: at its hint at once, and without one when its summary is another', async () => {
        const h = hub(); await h.s.report('R1'); h.asked()
        Object.assign(h.reports.R1!, { html: '<p>新</p>', updatedAt: 2 }); h.s.follow.hint({ type: 'report', reportId: 'R1' })
        expect((await h.s.report('R1')).html).toBe('<p>新</p>')
        expect(h.asked()).toEqual(['/reports/R1'])
        Object.assign(h.reports.R1!, { html: '<p>更新</p>', updatedAt: 3 }); h.s.follow.hint({ type: 'delivery', lineId: 'x', deliveryId: 'd' })
        expect((await h.s.report('R1')).html).toBe('<p>更新</p>')
        expect(h.asked()).toEqual(['/reports R1', '/reports/R1'])
    })
    it('opened by its share token: the hint names its id', async () => {
        const h = hub(); await h.s.report('tok1'); h.asked()
        h.s.follow.hint({ type: 'delivery', lineId: 'x', deliveryId: 'd' }); await h.s.report('tok1')
        expect(h.asked()).toEqual(['/reports tok1'])
        Object.assign(h.reports.R1!, { html: '<p>新</p>', updatedAt: 2 }); h.s.follow.hint({ type: 'report', reportId: 'R1' })
        expect((await h.s.report('tok1')).html).toBe('<p>新</p>')
    })
    it('a change while the summary is on its way is not lost', async () => {
        const h = hub(); await h.s.report('R1')
        h.s.follow.hint({ type: 'delivery', lineId: 'x', deliveryId: 'd' })
        const going = h.s.report('R1')
        Object.assign(h.reports.R1!, { html: '<p>新</p>', updatedAt: 2 }); h.s.follow.hint({ type: 'report', reportId: 'R1' })
        await going
        expect((await h.s.report('R1')).html).toBe('<p>新</p>')
    })
    it('the summary cannot be had, the report is gone, or a picture in it was missing: it is read whole', async () => {
        const h = hub(); await h.s.report('R1'); h.asked()
        h.listDown(true); h.s.follow.all(); await h.s.report('R1')
        expect(h.asked()).toEqual(['/reports R1', '/reports/R1'])
        h.listDown(false); h.reports.R1!.html = '<img src="data:image/png;matemind-blob,sha256:ab">'; h.s.follow.hint({ type: 'report', reportId: 'R1' }); await h.s.report('R1'); h.asked()
        h.s.follow.all(); await h.s.report('R1')
        expect(h.asked()).toEqual(['/reports/R1'])
        delete h.reports.R1; h.s.follow.hint({ type: 'delivery', lineId: 'x', deliveryId: 'd' })
        await expect(h.s.report('R1')).rejects.toMatchObject({ code: 'not_found' })
    })
})

describe('what nobody looks at goes', () => {
    it('a report that was left is held by nothing here', async () => {
        const h = hub(); await h.s.report('R1'); h.asked()
        h.s.follow.left('R1'); await h.s.report('R1')
        expect(h.asked()).toEqual(['/reports/R1'])
    })
    it('the page keeps a report for a minute, also one that a list put there; other views stay longer', () => {
        queryClient.setQueryData(v2Keys.report('R9'), { id: 'R9' }); queryClient.setQueryData(v2Keys.conversation('L9'), {})
        const gc = (key: readonly unknown[]) => (queryClient.getQueryCache().find({ queryKey: key, exact: true }) as unknown as { gcTime: number }).gcTime
        const o = new QueryObserver(queryClient, { queryKey: v2Keys.report('R9') }); o.subscribe(() => undefined)()
        expect(gc(v2Keys.report('R9'))).toBe(60_000); expect(gc(v2Keys.conversation('L9'))).toBe(30 * 60_000)
        queryClient.clear()
    })
    it('large answers: the one used least goes first, and the newest stays however large', async () => {
        const r = new Reads(), big = Math.floor(MOST_SIZE / 3), get = (id: string, n = big) => { let read = false; return r.get('reportGet', { id }, {}, async () => { read = true; return { html: 'x'.repeat(n) } }).then(() => read) }
        r.live = true
        await get('a'); await get('b'); expect(await get('a')).toBe(false); await get('c')
        expect([...r.entries()].map((e) => e.params.id)).toEqual(['a', 'c'])
        await get('d', MOST_SIZE + 1)
        expect([...r.entries()].map((e) => e.params.id)).toEqual(['d'])
        await get('e', 10)
        expect([...r.entries()].map((e) => e.params.id)).toEqual(['e'])
        expect(weigh({ a: ['xy', 1, null] })).toBeGreaterThan(2)
    })
    it('of dialogues the older parts of the last twenty', async () => {
        const h = hub(), words = async (id: string) => (await h.s.conversation(id)).turns.map((t) => t.text)
        await h.s.conversation('L0'); await h.s.earlier('L0')
        expect(await words('L0')).toEqual(['old', 'new'])
        for (let i = 1; i < 20; i++) await h.s.conversation(`L${i}`)
        h.s.follow.all(); expect(await words('L0')).toEqual(['old', 'new'])
        for (let i = 20; i < 40; i++) await h.s.conversation(`L${i}`)
        h.s.follow.all()
        const again = await h.s.conversation('L0')
        expect(again.turns.map((t) => t.text)).toEqual(['new']); expect(again.earlier).toBe(true)
        await h.s.earlier('L0'); expect(await words('L0')).toEqual(['old', 'new'])
    })
})
