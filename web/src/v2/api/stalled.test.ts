import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { READ_MS, WRITE_MS } from '@/lib/silence'
import { createHubSource } from './hub'
import { NoAnswer } from './source'

/** The hub answered, but the answer never comes through (a tunnel holds it). The page must not wait without end. */
describe('a read whose answer does not come', () => {
    const link = { url: (p: string) => `http://hub${p}`, token: () => 't0' }
    const bytes = (t: string) => new TextEncoder().encode(t)
    /** Like the browser: a request that is broken off fails, and so does the reading of its answer. */
    const held = (signal: AbortSignal | null | undefined, first?: string) => (first === undefined
        ? new Promise<Response>((_, no) => signal?.addEventListener('abort', () => no(signal.reason)))
        : Promise.resolve(new Response(new ReadableStream({ start(c) { c.enqueue(bytes(first)); signal?.addEventListener('abort', () => c.error(signal.reason)) } }))))

    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

    /** holds: what the first requests for the open items get. The other requests are answered at once. */
    function hub(times: number, holds: (signal: AbortSignal | null | undefined) => Promise<Response>) {
        const asked: string[] = []
        vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
            const path = url.replace('http://hub', '')
            asked.push(path)
            if (path.includes('/items?status=active') && asked.filter((p) => p === path).length <= times) return holds(init?.signal)
            return Promise.resolve(new Response(JSON.stringify({ items: [], nextCursor: null })))
        }))
        return asked
    }
    const [first, second] = READ_MS as [number, number]

    it.each([['nothing comes', undefined], ['it stops half way', '{"items":[']])('%s: it is asked again, and the page has its items', async (_, part) => {
        const asked = hub(1, (signal) => held(signal, part)), read = createHubSource(link).items()
        await vi.advanceTimersByTimeAsync(first - 100)
        expect(asked.filter((p) => p.includes('status=active'))).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(200)
        expect((await read).items).toEqual([])
        expect(asked.filter((p) => p.includes('status=active'))).toHaveLength(2)
    })

    it('silent again: it fails, and what asks later has them', async () => {
        const asked = hub(2, (signal) => held(signal)), source = createHubSource(link), said = vi.fn(), read = source.items().catch(said)
        await vi.advanceTimersByTimeAsync(first + second + 100)
        await read
        expect(said.mock.calls[0]![0]).toBeInstanceOf(NoAnswer)
        expect(said.mock.calls[0]![0]).toMatchObject({ message: '服务器没响应', code: 'unavailable' })
        expect(asked.filter((p) => p.includes('status=active'))).toHaveLength(2)
        expect((await source.items()).items).toEqual([])
    })

    it('an answer that is slow but goes on coming is read to its end', async () => {
        const asked = hub(1, () => Promise.resolve(new Response(new ReadableStream({
            async start(c) { for (const part of ['{"items"', ':[],', '"nextCursor"', ':null}']) { await new Promise((r) => setTimeout(r, first * 0.8)); c.enqueue(bytes(part)) } c.close() },
        }))))
        const read = createHubSource(link).openItems()
        await vi.advanceTimersByTimeAsync(first * 4)
        expect(await read).toEqual([])
        expect(asked.filter((p) => p.includes('status=active'))).toHaveLength(1)
    })

    it('a write that is not answered fails after its time and is not sent again; a file has no limit', async () => {
        const sent: (AbortSignal | null | undefined)[] = []
        vi.stubGlobal('fetch', vi.fn((_: string, init?: RequestInit) => { sent.push(init?.signal); return held(init?.signal) }))
        const source = createHubSource(link), said = vi.fn(), write = source.closeItem('a').catch(said)
        await vi.advanceTimersByTimeAsync(WRITE_MS[0]! - 100)
        expect(said).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(200)
        await write
        expect(said.mock.calls[0]![0]).toBeInstanceOf(NoAnswer)
        expect(sent).toHaveLength(1)
        void source.upload([new File(['x'], 'x.txt')])
        await vi.advanceTimersByTimeAsync(0)
        expect(sent[1]).toBeUndefined()
    })
})
