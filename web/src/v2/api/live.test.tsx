import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SourceContext } from './hooks'
import { V2Live } from './live'
import type { DataSource } from './source'

class FakeES {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 2
    static all: FakeES[] = []
    readyState = 0
    onopen: (() => void) | null = null
    onerror: (() => void) | null = null
    onmessage: ((m: MessageEvent) => void) | null = null
    constructor(public url: string) { FakeES.all.push(this) }
    addEventListener() {}
    close() { this.readyState = 2 }
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); FakeES.all = [] })

describe('V2Live', () => {
    it('a report that changed: its text and its questions are read again', async () => {
        vi.useFakeTimers()
        vi.stubGlobal('EventSource', FakeES)
        const qc = new QueryClient(), spy = vi.spyOn(qc, 'invalidateQueries')
        render(<QueryClientProvider client={qc}><SourceContext.Provider value={{ kind: 'hub', ready: Promise.resolve('hub') } as unknown as DataSource}><V2Live url={(p) => `http://hub${p}`} token="t" /></SourceContext.Provider></QueryClientProvider>)
        await vi.advanceTimersByTimeAsync(0)
        FakeES.all[0].onmessage?.({ data: JSON.stringify({ type: 'report', reportId: 'R1' }) } as MessageEvent)
        await vi.advanceTimersByTimeAsync(300)
        expect(spy.mock.calls.map((c) => (c[0]!.queryKey as string[])[1])).toEqual(expect.arrayContaining(['report', 'asks', 'asksOfItem']))
    })
    it('opens a new stream after the hub answers 502 (EventSource gives up by itself)', async () => {
        vi.useFakeTimers()
        vi.stubGlobal('EventSource', FakeES)
        const source = { kind: 'hub', ready: Promise.resolve('hub') } as unknown as DataSource
        const qc = new QueryClient()
        const spy = vi.spyOn(qc, 'invalidateQueries')
        render(<QueryClientProvider client={qc}><SourceContext.Provider value={source}><V2Live url={(p) => `http://hub${p}`} token="t" /></SourceContext.Provider></QueryClientProvider>)
        await vi.advanceTimersByTimeAsync(0)
        expect(FakeES.all).toHaveLength(1)
        // The hub restarts: the answer is 502, so the browser closes the stream.
        FakeES.all[0].readyState = 2
        FakeES.all[0].onerror?.()
        await vi.advanceTimersByTimeAsync(1_999)
        expect(FakeES.all).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(FakeES.all).toHaveLength(2)
        // Back: everything on screen is refreshed once, since events were missed.
        FakeES.all[1].readyState = 1
        FakeES.all[1].onopen?.()
        await vi.advanceTimersByTimeAsync(300)
        expect(spy).toHaveBeenCalledWith({ queryKey: ['v2'] })
        // A plain network drop (still CONNECTING) is left to the browser.
        FakeES.all[1].readyState = 0
        FakeES.all[1].onerror?.()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(FakeES.all).toHaveLength(2)
    })

    it('a new question or a delivery refreshes 要你定的 and the handover', async () => {
        vi.useFakeTimers()
        vi.stubGlobal('EventSource', FakeES)
        const source = { kind: 'hub', ready: Promise.resolve('hub') } as unknown as DataSource
        const qc = new QueryClient()
        const spy = vi.spyOn(qc, 'invalidateQueries')
        render(<QueryClientProvider client={qc}><SourceContext.Provider value={source}><V2Live url={(p) => `http://hub${p}`} token="t" /></SourceContext.Provider></QueryClientProvider>)
        await vi.advanceTimersByTimeAsync(0)
        for (const type of ['inbox', 'delivery']) {
            spy.mockClear()
            FakeES.all[0].onmessage?.({ data: JSON.stringify({ type }) } as MessageEvent)
            await vi.advanceTimersByTimeAsync(300)
            for (const k of ['asks', 'handover', 'home']) expect(spy).toHaveBeenCalledWith({ queryKey: ['v2', k] })
        }
    })
})
