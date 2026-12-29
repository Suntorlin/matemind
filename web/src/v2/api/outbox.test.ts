import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DataSource } from './source'
import { SourceError } from './source'
import { arrivedIn, flush, keep, takeOut, type Out, type Say } from './outbox'

const say = (text: string): Say => ({ kind: 'say', line: 'l1', text, files: [], draft: 'item:l1' })
const disk = () => JSON.parse(localStorage.getItem('matemind.outbox') ?? '[]') as Out[]
const net = (on: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on)
const hub = (over: Partial<DataSource>) => over as DataSource

beforeEach(() => localStorage.clear())
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear() })

describe('what waits on this device', () => {
    it('is on the disk with its item and one request id; it goes out once, in order, with that id', async () => {
        net(false)
        const reply = vi.fn(async (..._: unknown[]) => {})
        keep('a', say('一')); keep('b', say('二'))
        const before = disk()
        expect(before.map((o) => [(o as Say).line, (o as Say).text])).toEqual([['l1', '一'], ['l1', '二']])
        await flush(hub({ reply })); expect(reply).not.toHaveBeenCalled()
        net(true)
        await Promise.all([flush(hub({ reply })), flush(hub({ reply }))])
        await flush(hub({ reply }))
        expect(reply.mock.calls).toEqual([['l1', '一', [], before[0]!.id], ['l1', '二', [], before[1]!.id]])
    })
    it('an answer lost on the way is asked for again with the same id', async () => {
        vi.useFakeTimers()
        const reply = vi.fn(async (..._: unknown[]) => {}).mockRejectedValueOnce(new SourceError('服务器没响应', 'unavailable'))
        const o = keep('a', say('一'))
        await flush(hub({ reply }))
        expect(disk()).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(2_100)
        expect(reply.mock.calls.map((c) => c[3])).toEqual([o.id, o.id])
        expect(disk()[0]!.sentAt).toBeTruthy()
    })
    it('words that opened a new item do not wait for the old dialogue to show them, and the page is told where they are', async () => {
        const done = vi.fn()
        keep('a', say('一'), { done })
        await flush(hub({ reply: async () => 'l2' }))
        expect(done).toHaveBeenCalledExactlyOnceWith({ went: 'l2' })
        expect(disk()).toEqual([])
    })
    it('refused words are told back, never dropped in silence; a question decided elsewhere needs no word', async () => {
        const onLost = vi.fn()
        keep('a', say('一')); keep('q', { kind: 'answer', ask: 'q', optionId: 'o' })
        await flush(hub({ reply: async () => { throw new SourceError('关了', 'not_found') }, answerAsk: async () => { throw new SourceError('定过了', 'invalid_transition') } }), { onLost })
        expect(onLost).toHaveBeenCalledTimes(1)
        expect(onLost.mock.calls[0]![0]).toMatchObject({ kind: 'say', text: '一' })
        expect(disk()).toEqual([])
    })
    it('a changed answer takes the old one back once, also when the second half has to be tried again', async () => {
        vi.useFakeTimers()
        const reopenAsk = vi.fn(async () => {}), answerAsk = vi.fn(async () => {}).mockRejectedValueOnce(new SourceError('服务器没响应'))
        keep('q', { kind: 'answer', ask: 'q', optionId: 'o2', again: true })
        await flush(hub({ reopenAsk, answerAsk }))
        await vi.advanceTimersByTimeAsync(2_100)
        expect(reopenAsk).toHaveBeenCalledTimes(1)
        expect(answerAsk).toHaveBeenCalledTimes(2)
        expect(disk()).toEqual([])
    })
    it('what is taken back does not go out', async () => {
        const reply = vi.fn(async () => {})
        keep('a', say('一'))
        expect(takeOut('a')).toBe(true); expect(takeOut('a')).toBe(false)
        await flush(hub({ reply })); expect(reply).not.toHaveBeenCalled()
    })
})

it('the dialogue has it only when the words come after what was there; the same words twice are two', () => {
    const me = (id: string, text: string) => ({ id, role: 'me' as const, text }), out = (id: string): Out => ({ ...say('好'), id, key: id, at: 1, sentAt: 1, seen: 't2' })
    expect(arrivedIn([me('t1', '好'), me('t2', '改吗')], [out('a')])).toEqual([])
    expect(arrivedIn([me('t1', '好'), me('t2', '改吗'), me('t3', '好')], [out('a'), out('b')])).toEqual(['a'])
})
