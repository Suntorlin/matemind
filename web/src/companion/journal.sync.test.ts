import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClient } from '@/api/client'
import { Journal, type Entry, type JournalRemote } from './journal'

function memory() {
    const data = new Map<string, string>()
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) } }
}

/** The Hub's journal API as agreed: GET ?from&to, POST {entries} (dedup by id), DELETE. */
function fakeHub() {
    const hub = {
        rows: new Map<string, Entry>(),
        online: true,
        /** Store the POST but fail the reply, as when the answer is lost on the way back. */
        loseReply: 0,
        failDelete: 0,
        urls: [] as string[],
        posted: [] as string[],
        deletes: 0
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        hub.urls.push(url)
        if (!hub.online) throw new TypeError('Failed to fetch')
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
        const method = init?.method ?? 'GET'
        if (method === 'GET') {
            const q = new URL(url, 'http://hub').searchParams
            const from = Number(q.get('from')), to = Number(q.get('to'))
            return json({ entries: [...hub.rows.values()].filter(e => e.t >= from && e.t < to) })
        }
        if (method === 'POST') {
            const { entries } = JSON.parse(String(init!.body)) as { entries: Entry[] }
            for (const e of entries) { hub.posted.push(e.id!); hub.rows.set(e.id!, e) }
            if (hub.loseReply > 0) { hub.loseReply--; return json({ error: 'lost' }, 502) }
            return json({ saved: entries.length })
        }
        hub.deletes++
        if (hub.failDelete > 0) { hub.failDelete--; return json({ error: 'busy' }, 503) }
        const deleted = hub.rows.size
        hub.rows.clear()
        return json({ deleted })
    }))
    return hub
}

/** The same wiring as XiaohaProvider: the app's ApiClient and its login. */
function remote(): JournalRemote {
    const api = new ApiClient('token')
    return {
        list: (from, to) => api.getCompanionJournal<Entry>(from, to),
        save: entries => api.saveCompanionJournal(entries),
        clear: () => api.clearCompanionJournal()
    }
}

const now = () => Date.now()

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('journal on the Hub', () => {
    it('offline: N entries wait on the device, then the Hub gets exactly N once back online', async () => {
        const hub = fakeHub()
        hub.online = false
        const store = memory()
        const log = new Journal(store)
        log.connect(remote())
        const N = 137
        for (let i = 0; i < N; i++) { log.add({ t: now(), k: 'turn', ms: i }); vi.advanceTimersByTime(1000) }
        await vi.advanceTimersByTimeAsync(60_000)
        expect(hub.rows.size).toBe(0)
        expect(JSON.parse(store.getItem('xiaoha.journal.outbox.v1')!)).toHaveLength(N)
        // A reload while offline keeps the queue.
        expect(new Journal(store).all()).toHaveLength(N)

        hub.online = true
        globalThis.dispatchEvent(new Event('online'))
        await log.flush()
        expect(hub.rows.size).toBe(N)
        expect(new Set(hub.posted).size).toBe(N)
        expect(hub.posted).toHaveLength(N)
        expect(JSON.parse(store.getItem('xiaoha.journal.outbox.v1')!)).toEqual([])
        expect(log.all()).toHaveLength(N)
    })

    it('a retry after a lost reply sends the same ids, so the Hub still has N', async () => {
        const hub = fakeHub()
        hub.loseReply = 2
        const log = new Journal(memory())
        log.connect(remote())
        for (let i = 0; i < 60; i++) log.add({ t: now() + i, k: 'reconnect' })
        await log.flush()
        expect(hub.rows.size).toBe(60)
        await vi.advanceTimersByTimeAsync(30_000)
        await vi.advanceTimersByTimeAsync(30_000)
        await log.flush()
        expect(hub.posted.length).toBeGreaterThan(60)
        expect(new Set(hub.posted).size).toBe(60)
        expect(hub.rows.size).toBe(60)
    })

    it('batches: one POST within 5 seconds, not one per entry', async () => {
        const hub = fakeHub()
        const log = new Journal(memory())
        log.connect(remote())
        await log.flush()
        const before = hub.urls.length
        for (let i = 0; i < 4; i++) log.add({ t: now(), k: 'turn', ms: 300 })
        expect(hub.urls.length).toBe(before)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(hub.urls.slice(before)).toEqual(['/api/companion/journal'])
        expect(hub.rows.size).toBe(4)
    })

    it('moves the old device-only journal to the Hub, then the old key is empty', async () => {
        const hub = fakeHub()
        const store = memory()
        const old: Entry[] = [{ t: now() - 3000, k: 'call', a: 'start' }, { t: now() - 2000, k: 'turn', ms: 500 }, { t: now() - 1000, k: 'call', a: 'end' }]
        store.setItem('xiaoha.journal.v1', JSON.stringify(old))
        const log = new Journal(store)
        expect(log.all()).toHaveLength(3)
        expect(store.getItem('xiaoha.journal.v1')).toBeNull()
        log.connect(remote())
        await log.flush()
        expect(hub.rows.size).toBe(3)
        expect([...hub.rows.values()].every(e => typeof e.id === 'string')).toBe(true)
        expect(JSON.parse(store.getItem('xiaoha.journal.outbox.v1')!)).toEqual([])
        expect(log.all().map(e => e.k)).toEqual(['call', 'turn', 'call'])
    })

    it('two tabs moving the same old journal make one copy on the Hub', async () => {
        const hub = fakeHub()
        const old: Entry[] = [{ t: now() - 3000, k: 'call', a: 'start' }, { t: now() - 2000, k: 'turn', ms: 500 }, { t: now() - 2000, k: 'turn', ms: 500 }]
        const tabA = memory(), tabB = memory()
        tabA.setItem('xiaoha.journal.v1', JSON.stringify(old))
        tabB.setItem('xiaoha.journal.v1', JSON.stringify(old))
        const a = new Journal(tabA), b = new Journal(tabB)
        expect(a.all().map(e => e.id)).toEqual(b.all().map(e => e.id))
        a.connect(remote())
        b.connect(remote())
        await a.flush()
        await b.flush()
        expect(hub.rows.size).toBe(3)
    })

    it('reads the Hub when the page opens and every minute, merged with what waits locally', async () => {
        const hub = fakeHub()
        const phone = new Journal(memory())
        phone.connect(remote())
        phone.add({ t: now() - 5000, k: 'remind', why: 'seated' })
        await phone.flush()

        const desk = new Journal(memory())
        desk.add({ t: now(), k: 'reconnect' })
        expect(desk.all()).toHaveLength(1)
        desk.connect(remote())
        const stop = desk.follow()
        await desk.refresh()
        expect(desk.all().map(e => e.k)).toEqual(['remind', 'reconnect'])

        phone.add({ t: now(), k: 'camera', a: 'on' })
        await phone.flush()
        await vi.advanceTimersByTimeAsync(60_000)
        await desk.refresh()
        expect(desk.all().map(e => e.k).sort()).toEqual(['camera', 'reconnect', 'remind'])
        expect(new Set(desk.all().map(e => e.id)).size).toBe(3)
        stop()
    })

    it('not signed in: no request, no error, only the local queue', async () => {
        const hub = fakeHub()
        const log = new Journal(memory())
        log.add({ t: now(), k: 'reconnect' })
        log.follow()
        await vi.advanceTimersByTimeAsync(120_000)
        await log.refresh()
        expect(hub.urls).toEqual([])
        expect(log.all()).toHaveLength(1)
    })

    it('clear deletes on the Hub, retries a failed delete, and old rows do not come back', async () => {
        const hub = fakeHub()
        const store = memory()
        const log = new Journal(store)
        log.connect(remote())
        for (let i = 0; i < 5; i++) log.add({ t: now() + i, k: 'reconnect' })
        await log.flush()
        expect(hub.rows.size).toBe(5)

        hub.failDelete = 2
        log.clear()
        await log.flush()
        // clear() tried once and flush() once more: both failed.
        expect(hub.deletes).toBe(2)
        expect(hub.rows.size).toBe(5)
        expect(store.getItem('xiaoha.journal.clearing.v1')).not.toBeNull()
        // While the clear is pending, reading the Hub must not bring the old rows back.
        await log.refresh()
        expect(log.all()).toHaveLength(0)
        // A reload still remembers the pending clear.
        const reloaded = new Journal(store)
        expect(reloaded.all()).toHaveLength(0)

        log.add({ t: now() + 10, k: 'camera', a: 'on' })
        await vi.advanceTimersByTimeAsync(30_000)
        await log.flush()
        expect(hub.deletes).toBe(3)
        expect(store.getItem('xiaoha.journal.clearing.v1')).toBeNull()
        // The Hub is cleared before the new entry goes up, so only the new one is there.
        expect([...hub.rows.values()].map(e => e.k)).toEqual(['camera'])

        // Another browser after a reload sees the same.
        const other = new Journal(memory())
        other.connect(remote())
        await other.refresh()
        expect(other.all().map(e => e.k)).toEqual(['camera'])
    })

    it('only talks to this site\'s /api', async () => {
        const hub = fakeHub()
        const log = new Journal(memory())
        log.connect(remote())
        log.add({ t: now(), k: 'consult', q: '有什么等我处理', s: 'answered', ms: 800, steps: 2 })
        log.add({ t: now(), k: 'mood', m: 'calm', p: 1 })
        await log.flush()
        log.clear()
        await log.refresh()
        expect(hub.urls.length).toBeGreaterThan(0)
        expect(hub.urls.every(u => u.startsWith('/api/companion/journal'))).toBe(true)
    })
})
