import { describe, expect, test } from 'bun:test'
import { BRAIN_LIMITS, BrainDesk, envelope, extractSay, FALLBACK, readTurn, speakable, type BrainPort } from './brain'

const user = (seq: number, text: string) => ({ seq, content: { role: 'user', content: { type: 'text', text } } })
const said = (seq: number, ...blocks: unknown[]) => ({
    seq, content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { content: blocks } } } }
})
const ready = (seq: number) => ({ seq, content: { role: 'agent', content: { type: 'event', data: { type: 'ready' } } } })
const text = (t: string) => ({ type: 'text', text: t })
const tool = { type: 'tool_use', name: 'Bash', input: {} }
const callId = '00000000-0000-4000-8000-000000000001'
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe('extractSay', () => {
    test('takes the 小哈说 line', () => {
        expect(extractSay(['查了 12 个会话。\n\n小哈说：有 2 个会话在等你回复。'])).toBe('有 2 个会话在等你回复。')
    })
    test('falls back to the first sentence of the last text', () => {
        expect(extractSay(['先看看', '现在有 3 个任务在跑。其余都完成了。'])).toBe('现在有 3 个任务在跑。')
    })
    test('drops links, ids and paths, refuses secrets', () => {
        expect(speakable('看 https://x.io/a 和 /Users/me/dev/matemind 里的 abcdefghijklmnopqrstuvwxyz12')).toBe('看 和 里的')
        expect(speakable('密码是 1234')).toBeUndefined()
    })
})

describe('readTurn', () => {
    const id = 'r1'
    test('waits for our message, counts tools, ends at ready', () => {
        expect(readTurn([user(1, 'other')], id).found).toBe(false)
        const rows = [user(1, 'old'), said(2, text('old answer')), user(3, envelope(id, { question: 'q', callId })), said(4, tool), said(5, tool, text('小哈说：好了'))]
        expect(readTurn(rows, id)).toEqual({ found: true, texts: ['小哈说：好了'], steps: 2, done: false })
        expect(readTurn([...rows, ready(6)], id).done).toBe(true)
    })
    test('a later user message closes the turn', () => {
        const rows = [user(3, `[小哈语音 · rid=${id}]`), said(4, text('半句')), user(5, 'next')]
        expect(readTurn(rows, id)).toEqual({ found: true, texts: ['半句'], steps: 0, done: true })
    })
})

function fakePort(script: (calls: number) => unknown[], wake?: () => Promise<{ sessionId: string }>) {
    let calls = 0
    let sent = ''
    const port: BrainPort = {
        wake: async (body) => { sent = body; return wake ? wake() : { sessionId: 's1' } },
        messages: async () => script(++calls)
    }
    return { port, sent: () => sent, calls: () => calls }
}

const fast = { ...BRAIN_LIMITS, fastPollMs: 0, slowPollMs: 0 }
const instant = async () => { await tick() }

describe('BrainDesk', () => {
    test('delivers, reports steps and answers with the spoken line', async () => {
        let rid = ''
        const { port, sent } = fakePort(n => {
            rid = sent().match(/rid=([\w-]+)]/)![1]
            const head = [user(1, sent())]
            if (n === 1) return head
            if (n === 2) return [...head, said(2, tool)]
            return [...head, said(2, tool), said(3, text('依据……\n小哈说：有 1 份草案等你确认。')), ready(4)]
        })
        const desk = new BrainDesk(port, fast, Date.now, instant)
        const asked = desk.ask('me', { question: '有什么等我处理', callId })
        if (asked === 'busy') throw Error('busy')
        expect(asked.status).toBe('pending')
        const done = await waitFor(desk, asked.id, v => v.status === 'answered')
        expect(done.instruction).toBe('有 1 份草案等你确认。')
        expect(done.steps).toBe(1)
        expect(rid).toBe(asked.id)
        expect(done.timings.deliveredAt).toBeDefined()
        expect(desk.get('someone else', asked.id)).toBeUndefined()
    })

    test('wake failure gives the offline fallback', async () => {
        const { port } = fakePort(() => [], async () => { throw Error('503') })
        const desk = new BrainDesk(port, fast, Date.now, instant)
        const asked = desk.ask('me', { question: 'q', callId }) as { id: string }
        const done = await waitFor(desk, asked.id, v => v.status !== 'pending')
        expect(done).toMatchObject({ status: 'failed', instruction: FALLBACK.offline })
    })

    test('times out with a fixed line, never an invented answer', async () => {
        let clock = 0
        const { port, sent } = fakePort(() => { clock += 60_000; return [user(1, sent())] })
        const desk = new BrainDesk(port, fast, () => clock, instant)
        const asked = desk.ask('me', { question: 'q', callId }) as { id: string }
        const done = await waitFor(desk, asked.id, v => v.status === 'timed_out')
        expect(done.instruction).toBe(FALLBACK.timeout)
    })

    test('limits open requests per owner; cancel and endCall stop waiting', async () => {
        const { port, sent } = fakePort(() => [user(1, sent())])
        const desk = new BrainDesk(port, { ...fast, fastPollMs: 5, slowPollMs: 5 }, Date.now, (ms, signal) => new Promise((resolve, reject) => {
            const t = setTimeout(resolve, ms)
            signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason) }, { once: true })
        }))
        const a = desk.ask('me', { question: 'a', callId }) as { id: string }
        const b = desk.ask('me', { question: 'b', callId }) as { id: string }
        expect(desk.ask('me', { question: 'c', callId })).toBe('busy')
        expect(desk.ask('you', { question: 'c', callId })).not.toBe('busy')
        expect(desk.cancel('me', a.id)?.status).toBe('cancelled')
        desk.endCall('me', callId)
        expect(desk.get('me', b.id)?.status).toBe('cancelled')
        await tick()
        expect(desk.get('me', a.id)?.status).toBe('cancelled')
    })

    test('long poll returns on change and on timeout', async () => {
        const { port, sent } = fakePort(n => n < 3 ? [user(1, sent())] : [user(1, sent()), said(2, text('小哈说：好')), ready(3)])
        const desk = new BrainDesk(port, { ...fast, fastPollMs: 5 }, Date.now, (ms) => new Promise(r => setTimeout(r, ms)))
        const asked = desk.ask('me', { question: 'q', callId }) as { id: string; version: number }
        const changed = await desk.wait('me', asked.id, asked.version, 2000, AbortSignal.timeout(3000))
        expect(changed!.version).toBeGreaterThan(asked.version)
        const final = await waitFor(desk, asked.id, v => v.status === 'answered')
        const same = await desk.wait('me', asked.id, final.version, 10, AbortSignal.timeout(1000))
        expect(same!.version).toBe(final.version)
    })
})

async function waitFor(desk: BrainDesk, id: string, ok: (v: NonNullable<ReturnType<BrainDesk['get']>>) => boolean) {
    for (let i = 0; i < 500; i++) {
        const v = desk.get('me', id)
        if (v && ok(v)) return v
        await new Promise(resolve => setTimeout(resolve, 2))
    }
    throw Error('Timed out: ' + JSON.stringify(desk.get('me', id)))
}
