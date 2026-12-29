import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { SourceContext } from './hooks'
import { AWAY_MS, V2Live } from './live'
import { isPushed } from './pushed'
import type { DataSource } from './source'
import type { Hint } from './reads'

class FakeES {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 2
    static all: FakeES[] = []
    static get now() { return FakeES.all.at(-1)! }
    readyState = 0
    onopen: (() => void) | null = null
    onerror: (() => void) | null = null
    onmessage: ((m: MessageEvent) => void) | null = null
    constructor(public url: string) { FakeES.all.push(this) }
    names: string[] = []
    addEventListener(type: string) { this.names.push(type) }
    close() { this.readyState = 2 }
    say(e: object) { this.onmessage?.({ data: JSON.stringify(e) } as MessageEvent) }
    async open(cursor: number) { this.readyState = 1; this.onopen?.(); this.say({ type: 'hello', cursor }); await vi.advanceTimersByTimeAsync(0) }
}
let sight: DocumentVisibilityState = 'visible'
const see = (s: DocumentVisibilityState) => { sight = s; document.dispatchEvent(new Event('visibilitychange')) }

beforeEach(() => {
    vi.useFakeTimers(); vi.stubGlobal('EventSource', FakeES)
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => sight)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); FakeES.all = []; sight = 'visible' })

async function start(missed: Hint[] | null = []) {
    const follow = { hint: vi.fn(), up: vi.fn(), all: vi.fn(), missed: vi.fn(async () => missed), left: vi.fn() }
    const source = { kind: 'hub', ready: Promise.resolve('hub'), follow } as unknown as DataSource, qc = new QueryClient(), spy = vi.spyOn(qc, 'invalidateQueries')
    const page = (token: string) => <QueryClientProvider client={qc}><SourceContext.Provider value={source}><V2Live url={url} token={token} /></SourceContext.Provider></QueryClientProvider>
    const view = render(page('t'))
    await vi.advanceTimersByTimeAsync(0)
    /** The views read since the last look. */
    const read = () => { const l = spy.mock.calls.map((c) => (c[0]!.queryKey as string[])[1] ?? '*'); spy.mockClear(); return l }
    return { follow, qc, read, token: (t: string) => view.rerender(page(t)) }
}
const url = (p: string) => `http://hub${p}`

describe('V2Live', () => {
    it('a report no page keeps any more is let go of below too; other views are not told', async () => {
        const { follow, qc } = await start()
        qc.setQueryDefaults(['v2', 'report'], { gcTime: 60_000 })
        qc.setQueryData(['v2', 'report', 'R1'], {}); qc.setQueryData(['v2', 'item', 'L1'], {})
        await vi.advanceTimersByTimeAsync(59_000)
        expect(follow.left).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(2_000)
        qc.removeQueries({ queryKey: ['v2', 'item'] })
        expect(follow.left.mock.calls).toEqual([['R1']])
    })
    it('a report that changed: its text and its questions are read again', async () => {
        const { read } = await start()
        await FakeES.now.open(1); read()
        FakeES.now.say({ type: 'report', reportId: 'R1' })
        await vi.advanceTimersByTimeAsync(300)
        expect(read()).toEqual(expect.arrayContaining(['report', 'asks', 'asksOfItem']))
    })
    it('a new question or a delivery refreshes 要你定的, the lists and the handover', async () => {
        for (const type of ['inbox', 'delivery']) {
            const { read } = await start()
            await FakeES.now.open(1); read()
            FakeES.now.say({ type, lineId: 'L' })
            await vi.advanceTimersByTimeAsync(300)
            const got = read()
            for (const k of ['asks', 'handover', 'home', 'items']) expect(got).toContain(k)
            cleanup()
        }
    })
    it('a pin, a group or a question put off on another device: the lists are read again, by the named event too', async () => {
        for (const [type, views] of [['marks', ['home', 'open', 'items']], ['group', ['open', 'items', 'groups']], ['ask', ['asks', 'asksLater', 'home', 'items']]] as const) {
            const { read } = await start()
            await FakeES.now.open(1); read()
            expect(FakeES.now.names).toContain(type)
            FakeES.now.say({ type, lineIds: ['L'] })
            await vi.advanceTimersByTimeAsync(300)
            expect(read()).toEqual(expect.arrayContaining([...views]))
            cleanup()
        }
    })
    it('a thing that changes by time alone is read when its time comes, not while the page is out of sight', async () => {
        const { follow, read } = await start(), f = Object.assign(follow, { dueIn: vi.fn(() => 5_000 as number | null), due: vi.fn(() => { f.dueIn.mockReturnValue(null) }) })
        await FakeES.now.open(1); await vi.advanceTimersByTimeAsync(3_000); read()
        expect(f.due).not.toHaveBeenCalled()
        see('hidden'); f.dueIn.mockReturnValue(0); await vi.advanceTimersByTimeAsync(5_000)
        expect(f.due).not.toHaveBeenCalled()
        see('visible'); await vi.advanceTimersByTimeAsync(1_300)
        expect(f.due).toHaveBeenCalledTimes(1)
        expect(read()).toEqual(expect.arrayContaining(['home', 'items', 'asks']))
    })
    it('the use of a tool reads nothing but 运行情况, and that not more often than every 5 seconds', async () => {
        const { read } = await start()
        await FakeES.now.open(1); read()
        for (let i = 0; i < 20; i++) { FakeES.now.say({ type: 'ops', eventId: 2 + i }); await vi.advanceTimersByTimeAsync(500) }
        const got = read()
        expect(new Set(got)).toEqual(new Set(['runtime']))
        expect(got.length).toBeLessThanOrEqual(3)
    })
    it('polling is off only while the stream is up', async () => {
        await start()
        expect(isPushed()).toBe(false)
        await FakeES.now.open(1)
        expect(isPushed()).toBe(true)
        FakeES.now.onerror?.()
        expect(isPushed()).toBe(false)
    })
    it('opens a new stream after a break, later each time and not at the same moment as other tabs', async () => {
        await start()
        const waits: number[] = []
        for (const r of [0, 0.999, 0.5, 0.5, 0.5, 0.5]) {
            vi.mocked(Math.random).mockReturnValue(r)
            const n = FakeES.all.length, t = Date.now()
            FakeES.now.onerror?.()
            while (FakeES.all.length === n) await vi.advanceTimersByTimeAsync(50)
            waits.push(Date.now() - t)
        }
        expect(waits).toEqual([500, 3000, 4000, 8000, 15000, 15000])
    })
    it('back after a break: reads the events of that time, and what they touch', async () => {
        const { follow, read } = await start([{ type: 'message', lineId: 'L', messageId: 'm' }])
        await FakeES.now.open(5)
        FakeES.now.say({ type: 'ops', eventId: 8 })
        await vi.advanceTimersByTimeAsync(6_000)
        follow.missed.mockClear(); follow.hint.mockClear(); read()
        FakeES.now.onerror?.()
        await vi.advanceTimersByTimeAsync(1_000)
        await FakeES.now.open(12)
        expect(follow.missed).toHaveBeenCalledWith(8)
        expect(follow.hint).toHaveBeenCalledWith({ type: 'message', lineId: 'L', messageId: 'm' })
        expect(follow.all).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(300)
        expect(read()).toContain('conversation')
        // Nothing happened: nothing is asked.
        follow.missed.mockClear()
        FakeES.now.onerror?.()
        await vi.advanceTimersByTimeAsync(1_000)
        await FakeES.now.open(12)
        expect(follow.missed).not.toHaveBeenCalled()
    })
    it('too much was missed, it cannot be read, or it is another log: the page is read once more', async () => {
        const { follow, read } = await start(null)
        await FakeES.now.open(5)
        for (const cursor of [9, 5_000, 3]) {
            follow.all.mockClear(); read()
            FakeES.now.onerror?.()
            await vi.advanceTimersByTimeAsync(1_000)
            await FakeES.now.open(cursor)
            expect(follow.all).toHaveBeenCalledTimes(1)
            await vi.advanceTimersByTimeAsync(300)
            expect(read()).toContain('*')
        }
    })
    it('out of sight nothing is read; back, once, with all that was told', async () => {
        const { read } = await start()
        await FakeES.now.open(1); await vi.advanceTimersByTimeAsync(300); read()
        see('hidden')
        for (let i = 0; i < 5; i++) { FakeES.now.say({ type: 'inbox', itemId: 'x' }); FakeES.now.say({ type: 'line', lineId: 'L' }); await vi.advanceTimersByTimeAsync(5_000) }
        expect(read()).toEqual([])
        see('visible')
        await vi.advanceTimersByTimeAsync(300)
        const got = read()
        expect(got.filter((k) => k === 'home')).toHaveLength(1)
        expect(got.filter((k) => k === 'asks')).toHaveLength(1)
    })
    it('out of sight for long it lets go of the stream and does not come back while the hub restarts; then it asks what it missed', async () => {
        const { follow, read } = await start()
        await FakeES.now.open(1); read()
        see('hidden')
        await vi.advanceTimersByTimeAsync(AWAY_MS + 60 * 60_000)
        expect(FakeES.now.readyState).toBe(2)
        expect(FakeES.all).toHaveLength(1)
        expect(read()).toEqual([])
        follow.missed.mockClear()
        see('visible')
        expect(FakeES.all).toHaveLength(2)
        await FakeES.now.open(40)
        expect(follow.missed).toHaveBeenCalledWith(1)
        // A break while it is out of sight: it does not try again there.
        see('hidden'); FakeES.now.onerror?.()
        await vi.advanceTimersByTimeAsync(20_000)
        expect(FakeES.all).toHaveLength(2)
        see('visible')
        expect(FakeES.all).toHaveLength(3)
    })
    it('a stream that says nothing for 65 s is dead; a new token does not break one that lives', async () => {
        const { token } = await start()
        await FakeES.now.open(1)
        for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(25_000); FakeES.now.say({ type: 'ping', at: 1 }) }
        token('t2')
        expect(FakeES.all).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(80_000)
        expect(FakeES.all.length).toBeGreaterThan(1)
        expect(FakeES.now.url).toContain('token=t2')
    })
    it('the network is back: at once, not at the end of the wait', async () => {
        await start()
        for (let i = 0; i < 5; i++) { FakeES.now.onerror?.(); await vi.advanceTimersByTimeAsync(15_000) }
        const n = FakeES.all.length
        FakeES.now.onerror?.()
        window.dispatchEvent(new Event('online'))
        await vi.advanceTimersByTimeAsync(300)
        expect(FakeES.all).toHaveLength(n + 1)
    })
    it('a slow hub: a view is not read anew before its last read ended', async () => {
        const { qc } = await start()
        await FakeES.now.open(1)
        let running = 0, most = 0, reads = 0
        const Home = () => { useQuery({ queryKey: ['v2', 'home'], queryFn: async () => { reads++; most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 3_000)); running--; return reads } }); return null }
        render(<QueryClientProvider client={qc}><Home /></QueryClientProvider>)
        await vi.advanceTimersByTimeAsync(3_100)
        for (let i = 0; i < 12; i++) { FakeES.now.say({ type: 'line', lineId: 'L' }); await vi.advanceTimersByTimeAsync(1_000) }
        await vi.advanceTimersByTimeAsync(4_000)
        expect(most).toBe(1)
        expect(qc.getQueryData(['v2', 'home'])).toBe(reads)
    })
})
