import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EVENT_TYPES } from '@matemind/protocol/v2'
import { eventToHints } from '../../../../hub/src/v2/events/stream'
import { createHubSource } from './hub'
import { hintsOf } from './reads'
import { setHeard } from './pushed'

const now = Date.now()
const line = (id: string, status: string, n: number, parentId: string | null = null) => ({ id, namespace: 'default', kind: 'task', parentId, rootId: id, upstream: 'user', status, statusVersion: 1, expectedDelivery: 'report', currentSessionId: `s-${id}`, createdAt: now - n, updatedAt: now, closedAt: null })
const row = (id: string, status: string, n: number, title = id) => ({ line: line(id, status, n), standing: status === 'closed' ? { place: 'none', out: 'over' } : { place: 'doing' }, title, employeeId: 'e1', employeeName: 'E', paused: false, childCount: 0, activeChildCount: 0, lastDelivery: null, lastActivityAt: now })

/** A hub with a few items. asked: every request since it was last looked at. */
function hub() {
    const items = new Map([row('a', 'running', 1), row('b', 'running', 2), row('c', 'closed', 3)].map((r) => [r.line.id, r]))
    const words: Record<string, string[]> = { a: ['一'], b: ['二'] }
    let asked: string[] = [], asks: object[] = [], cards: object[] = [], marks: object[] = [], put: object[] = [], busy = false, slow: Promise<void> | null = null
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = new URL(url, 'http://hub'), path = u.pathname.replace('/api/v2', '')
        asked.push(`${init.method === 'POST' ? 'POST ' : ''}${path}${u.searchParams.get('status') ? ` ${u.searchParams.get('status')}` : ''}`)
        const answer = (() => {
            if (init.method === 'POST') return { ok: true }
            if (path === '/items') return { items: [...items.values()].filter((i) => u.searchParams.get('status') === 'all' || i.line.status !== 'closed').sort((x, y) => y.line.createdAt - x.line.createdAt), nextCursor: null }
            const one = /^\/items\/(\w+)$/.exec(path)?.[1]
            if (one) return items.has(one) ? { item: items.get(one), runs: {}, tree: { line: items.get(one)!.line, spec: {}, paused: false, children: [] }, deliveries: [], injectedMemories: [] } : null
            const said = /^\/lines\/(\w+)\/messages$/.exec(path)?.[1]
            if (said) return { items: words[said]!.map((text, i) => ({ id: `${said}${i}`, role: 'agent', text, createdAt: i + 1, attachments: [] })), hasMore: false, busy }
            if (path === '/asks') return { items: asks, later: put }
            if (path === '/item-marks' && init.method !== 'POST') return { items: marks }
            if (path === '/inbox') return { items: u.searchParams.get('status') === 'open' ? cards : [], nextCursor: null }
            return { items: [], domains: [] }
        })()
        // The answer is made when the request arrives, as in the hub, and can be long on its way.
        const body = JSON.stringify(answer ?? { ok: false, code: 'not_found', message: 'no' })
        if (slow) await slow
        return new Response(body, { status: answer ? 200 : 404 })
    }))
    const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
    return { s, items, words, ask: (list: object[]) => { asks = list }, inbox: (list: object[]) => { cards = list }, marks: (list: object[]) => { marks = list }, later: (list: object[]) => { put = list }, busy: (b: boolean) => { busy = b }, hold: () => { let go = () => {}; slow = new Promise((r) => { go = () => { slow = null; r() } }); return go }, asked: () => { const was = asked.sort(); asked = []; return was } }
}

beforeEach(() => { vi.useFakeTimers({ now, toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setHeard(null) })
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

describe('what was read stands until the hub says that it changed', () => {
    it('without the stream every read goes to the hub, but views that open together ask once', async () => {
        const h = hub()
        await Promise.all([h.s.home(), h.s.openItems(), h.s.items()])
        expect(h.asked().filter((x) => x === '/items active')).toHaveLength(1)
        later(5_000)
        await h.s.home()
        expect(h.asked()).toEqual(['/inbox all', '/inbox open', '/items active'])
    })
    it('with the stream a view is made again without a request, and the times on it move on', async () => {
        const h = hub()
        h.s.follow.up(true)
        h.ask([])
        await Promise.all([h.s.home(), h.s.items(), h.s.asks(), h.s.conversation('a')])
        h.asked(); later(59_000)
        await Promise.all([h.s.home(), h.s.items(), h.s.asks(), h.s.conversation('a')])
        expect(h.asked()).toEqual([])
    })
    it('a round that ends: the open items and that dialogue, nothing else', async () => {
        const h = hub()
        h.s.follow.up(true)
        const page = () => Promise.all([h.s.home(), h.s.items(), h.s.asks(), h.s.conversation('a'), h.s.employees()])
        await page(); h.asked()
        h.words.a!.push('做完了')
        h.s.follow.hint({ type: 'message', lineId: 'a', messageId: 'r1' })
        expect((await page())[3].turns.map((t) => t.text)).toEqual(['一', '做完了'])
        expect(h.asked()).toEqual(['/employees', '/items active', '/items/a', '/lines/a/messages'])
        h.s.follow.hint({ type: 'message', lineId: 'b', messageId: 'r2' })
        await Promise.all([h.s.home(), h.s.items(), h.s.asks(), h.s.conversation('a')])
        expect(h.asked()).toEqual(['/items active'])
        // The use of a tool changes none of them.
        h.s.follow.hint({ type: 'ops', eventId: 9 })
        await page()
        expect(h.asked()).toEqual(['/employees'])
    })
    it('a question of that thing is read again when the user speaks there', async () => {
        const h = hub()
        h.s.follow.up(true)
        h.ask([{ id: 'inbox:1', lineId: 'b', question: '?', options: [] }])
        await Promise.all([h.s.items(), h.s.asks()]); h.asked()
        h.s.follow.hint({ type: 'message', lineId: 'a', messageId: 'm' })
        await h.s.asks()
        expect(h.asked()).toEqual([])
        h.s.follow.hint({ type: 'message', lineId: 'b', messageId: 'm' })
        await h.s.asks()
        expect(h.asked()).toEqual(['/asks'])
    })
    it('the alert that something hangs is read again after a minute, and when that thing goes on; another card is not', async () => {
        const h = hub(), card = (id: string, lineId: string, ruleKey: string) => ({ id, kind: 'fault', status: 'open', lineId, title: id, employeeId: 'e1', count: 1, createdAt: now, updatedAt: now, payload: { ruleKey, target: `line:${lineId}`, detail: '' } })
        h.s.follow.up(true)
        h.inbox([card('1', 'a', 'account.quota')])
        await h.s.home(); h.asked(); later(61_000)
        h.s.follow.hint({ type: 'message', lineId: 'a', messageId: 'm' })
        await h.s.home()
        expect(h.asked()).toEqual(['/items active'])
        h.s.follow.hint({ type: 'line', lineId: 'a' })
        h.inbox([card('1', 'a', 'account.quota'), card('2', 'b', 'patrol.stuck')])
        await h.s.home()
        expect(h.asked()).toEqual(['/inbox open', '/items active'])
        h.s.follow.hint({ type: 'message', lineId: 'b', messageId: 'm' })
        await h.s.home()
        expect(h.asked()).toEqual(['/inbox open', '/items active'])
        // Time alone moves the open items too (挂起 is over).
        later(61_000)
        await h.s.home()
        expect(h.asked()).toEqual(['/inbox open', '/items active'])
    })
    it('what the user did on another device: pins, groups and questions put off', async () => {
        const h = hub()
        h.s.follow.up(true)
        const page = () => Promise.all([h.s.home(), h.s.items(), h.s.asks()])
        await page(); h.asked()
        h.s.follow.hint({ type: 'marks', lineIds: ['a'] }); await page()
        expect(h.asked()).toEqual(['/item-marks', '/items active'])
        h.s.follow.hint({ type: 'group', groupId: 'g' }); await page()
        expect(h.asked()).toEqual(['/item-groups'])
        // Put off, it leaves the open cards too, and the page of its item reads those.
        h.s.follow.hint({ type: 'ask', askId: 'inbox:1' }); await page()
        expect(h.asked()).toEqual(['/asks', '/inbox open', '/items active'])
        // A card that closed by itself.
        h.s.follow.hint({ type: 'inbox', itemId: 'i', change: 'updated' }); await page()
        expect(h.asked()).toEqual(['/asks', '/inbox all', '/inbox open', '/items active'])
    })
    it('an answer that left before the change was told is not taken for the newest', async () => {
        const h = hub()
        h.s.follow.up(true)
        await h.s.conversation('a'); h.asked()
        h.s.follow.hint({ type: 'message', lineId: 'a', messageId: '1' })
        const go = h.hold(), old = h.s.conversation('a')
        await vi.waitFor(() => expect(h.asked()).toContain('/lines/a/messages'))
        h.words.a!.push('新的')
        h.s.follow.hint({ type: 'message', lineId: 'a', messageId: '2' })
        const fresh = h.s.conversation('a')
        go()
        await old
        expect((await fresh).turns.map((t) => t.text)).toEqual(['一', '新的'])
        expect((await h.s.conversation('a')).turns.map((t) => t.text)).toEqual(['一', '新的'])
    })
    it('a write makes everything old, also one that failed', async () => {
        const h = hub()
        h.s.follow.up(true)
        await h.s.asks(); h.asked()
        await h.s.markItems(['a'], { pinned: true })
        await h.s.asks()
        expect(h.asked()).toEqual(['/asks', 'POST /item-marks'])
    })
    it('while an employee writes: at most 30 s old when the hub sends its messages, else read each time', async () => {
        const h = hub()
        h.s.follow.up(true); h.busy(true)
        await h.s.conversation('a'); h.asked(); later(2_000)
        await h.s.conversation('a')
        expect(h.asked()).toEqual(['/lines/a/messages'])
        setHeard('s-a'); later(2_000)
        await h.s.conversation('a')
        expect(h.asked()).toEqual([])
        h.s.follow.hint({ type: 'session', sessionId: 's-a' })
        await h.s.conversation('a')
        expect(h.asked()).toEqual(['/lines/a/messages'])
        later(31_000)
        await h.s.conversation('a')
        expect(h.asked()).toEqual(['/lines/a/messages'])
    })
})

describe('what time alone changes', () => {
    it('挂起 and 先放着 that end, one who is late, nobody began: known to the second, read once', async () => {
        const h = hub(), T = Date.now(), waits = { ...row('a', 'running', 1), standing: { place: 'doing', waits: { who: 'x', what: 'y', since: T, until: T + 20_000 } } }
        h.items.set('a', waits as never)
        h.s.follow.up(true)
        const page = () => Promise.all([h.s.items(), h.s.asks()])
        h.marks([{ lineId: 'b', pinnedAt: null, archivedAt: null, snoozedUntil: T + 40_000 }])
        h.later([{ id: 'q', lineId: 'b', snoozedUntil: T + 50_000 }])
        await page(); h.asked()
        const pass = async () => { const ms = h.s.follow.dueIn()!; later(ms); expect(h.s.follow.dueIn()).toBe(0); h.s.follow.due(); await page(); return [Math.round((Date.now() - T) / 1000), h.asked()] }
        expect(await pass()).toEqual([22, ['/items active']])
        expect(await pass()).toEqual([42, ['/item-marks', '/items active']])
        expect(await pass()).toEqual([52, ['/asks', '/items active']])
        // Nothing more is known: the open ones a minute after the last read.
        expect(await pass()).toEqual([113, ['/items active']])
        h.items.set('n', { ...row('n', 'opening', 0), standing: { place: 'doing' } } as never); h.items.get('n')!.line.createdAt = h.items.get('n')!.line.updatedAt = Date.now() - 10 * 60_000 + 5_000
        h.s.follow.hint({ type: 'line', lineId: 'n' }); await page(); h.asked()
        expect(h.s.follow.dueIn()).toBe(6_500)
    })
    it('nobody looks at the list: it is marked, and asked for no more', async () => {
        const h = hub()
        h.s.follow.up(true)
        await h.s.items(); h.asked(); later(62_000)
        expect(h.s.follow.dueIn()).toBe(0)
        h.s.follow.due()
        expect(h.s.follow.dueIn()).toBeNull()
        expect(h.asked()).toEqual([])
    })
})

describe('事项: only the open ones are read again', () => {
    const list = async (h: ReturnType<typeof hub>) => (await h.s.items()).items.map((i) => `${i.id} ${i.title} ${i.side === 'done' ? 'over' : 'open'}`)
    it('one that ends, one that is new, one that was taken back, one that is over and gets a name', async () => {
        const h = hub()
        h.s.follow.up(true)
        expect(await list(h)).toEqual(['a a open', 'b b open', 'c c over']); h.asked()
        h.items.set('b', row('b', 'closed', 2)); h.items.set('d', row('d', 'running', 0))
        h.s.follow.hint({ type: 'line', lineId: 'b' }); h.s.follow.hint({ type: 'line', lineId: 'd' })
        expect(await list(h)).toEqual(['d d open', 'a a open', 'b b over', 'c c over'])
        expect(h.asked()).toEqual(['/items active', '/items/b'])
        h.items.delete('d')
        h.s.follow.hint({ type: 'line', lineId: 'd' })
        expect(await list(h)).toEqual(['a a open', 'b b over', 'c c over']); h.asked()
        h.items.set('c', row('c', 'closed', 3, '新名字'))
        h.s.follow.hint({ type: 'line', lineId: 'c' })
        expect((await list(h))[2]).toBe('c 新名字 over')
        expect(h.asked()).toEqual(['/items active', '/items/c'])
        // Opened again.
        h.items.set('c', row('c', 'running', 3, '新名字'))
        h.s.follow.hint({ type: 'line', lineId: 'c' })
        expect((await list(h))[2]).toBe('c 新名字 open')
        expect(h.asked()).toEqual(['/items active'])
    })
    it('after ten minutes the whole list is read once more', async () => {
        const h = hub()
        h.s.follow.up(true)
        await list(h); h.asked(); later(10 * 60_000 + 1)
        await list(h)
        expect(h.asked()).toContain('/items all')
    })
})

describe('events that were missed', () => {
    it('read as the hints the hub would have sent', () => {
        const data = { scheduleId: 't', lineId: 'L2', groupId: 'g', askId: 'q', lineIds: ['a', 'b'], inboxItemId: 'i', deliveryId: 'd', memoryId: 'm', action: 'created', messageId: 'w', roundId: 'r' }
        for (const type of EVENT_TYPES) for (const lineId of ['L', null]) {
            const e = { id: 7, type, lineId, data, at: 1, actor: 'user', namespace: 'default' }
            expect(hintsOf(e), type).toEqual(eventToHints(e as unknown as Parameters<typeof eventToHints>[0]))
        }
    })
    it('only those since the page opened; too many, or no answer, is said', async () => {
        const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null }), ev = (id: number, at: number) => ({ id, type: 'round_end', lineId: 'L', at, actor: 'x', data: { roundId: `r${id}` } })
        let items = [ev(1, now - 60_000), ev(2, now)]
        // The clock of the hub is five minutes ahead of this device.
        const ahead = 5 * 60_000
        vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ items: items.map((e) => ({ ...e, at: e.at + ahead })), cursor: 2 }), { headers: { date: new Date(now + ahead).toUTCString() } }))
        expect(await s.follow.missed(0, now)).toEqual([{ type: 'message', lineId: 'L', messageId: 'r2' }])
        expect(await s.follow.missed(0)).toHaveLength(2)
        items = Array.from({ length: 500 }, (_, i) => ev(i, now))
        expect(await s.follow.missed(0)).toBeNull()
        vi.stubGlobal('fetch', async () => { throw new Error('down') })
        expect(await s.follow.missed(0)).toBeNull()
    })
})
