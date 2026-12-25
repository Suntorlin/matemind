import { afterEach, describe, expect, it, vi } from 'vitest'
import { companionBrainSetup } from '@matemind/protocol'
import { uplink } from './uplink'
import { connectCerebellum, type BrainClient, type ConsultView } from './cerebellum'
import type { CallEvents } from './call'
import type { CallChannel } from './duplex'

class Wire {
    static OPEN = 1
    readyState = Wire.OPEN
    bufferedAmount = 0
    sent: Record<string, any>[] = []
    onopen?: () => void
    onclose?: (e: { code: number }) => void
    onerror?: () => void
    onmessage?: (m: { data: string }) => void
    binaryType = ''
    send(data: string) { this.sent.push(JSON.parse(data)) }
    packet(content: object) { this.onmessage?.({ data: JSON.stringify(content) }) }
    close() { this.readyState = 3 }
    responses() { return this.sent.flatMap(m => m.toolResponse?.functionResponses ?? []) }
    texts() { return this.sent.map(m => m.realtimeInput?.text).filter(Boolean) }
}

const audio = { parts: [{ inlineData: { data: 'AQACAA==', mimeType: 'audio/pcm;rate=24000' } }] }

/** A brain whose answers the test releases by hand. */
function fakeBrain() {
    const views = new Map<string, ConsultView>()
    const waiting = new Map<string, (v: ConsultView) => void>()
    let n = 0
    const asked: { question: string; tail: unknown[] }[] = []
    const ended: string[] = []
    const brain: BrainClient = {
        ask: async input => {
            asked.push(input)
            const view: ConsultView = { id: `c${++n}`, status: 'pending', version: 1, steps: 0 }
            views.set(view.id, view)
            return view
        },
        wait: (id, _since, signal) => new Promise((resolve, reject) => {
            waiting.set(id, resolve)
            signal.addEventListener('abort', () => {
                if (waiting.get(id) === resolve) waiting.delete(id)
                reject(Error('aborted'))
            }, { once: true })
        }),
        cancel: vi.fn(),
        end: callId => { ended.push(callId) }
    }
    function release(id: string, patch: Partial<ConsultView>) {
        const view = { ...views.get(id)!, ...patch }
        view.version++
        views.set(id, view)
        const resolve = waiting.get(id)
        waiting.delete(id)
        resolve?.(view)
    }
    return { brain, asked, ended, release, waiting }
}

async function open(now = { t: 0 }, extra: Partial<Parameters<typeof connectCerebellum>[4]> = {}, b = fakeBrain()) {
    const wire = new Wire()
    const events = {
        began: vi.fn(), level: vi.fn(), speaking: () => false, heard: vi.fn(), listening: vi.fn(),
        answered: vi.fn(), question: vi.fn(async () => {}), fault: vi.fn(), brain: vi.fn(), mark: vi.fn()
    } satisfies CallEvents
    let remaining = 0
    const channel: CallChannel = {
        enqueue: vi.fn(), silence: vi.fn(() => { remaining = 0 }), listen: vi.fn(), remaining: () => remaining, output: () => 0, close: vi.fn()
    }
    const controller = new AbortController()
    const pending = connectCerebellum(channel, events, controller.signal, b.brain, {
        ticket: async () => 'auth_tokens/example', now: () => now.t, socket: () => wire as unknown as WebSocket, ...extra
    })
    await vi.waitFor(() => expect(wire.onopen).toBeDefined())
    wire.onopen!()
    wire.packet({ setupComplete: {} })
    const connection = await pending
    return { ...b, wire, events, channel, connection, controller, now, setRemaining: (v: number) => { remaining = v } }
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('cerebellum: Gemini Live as the fast layer, Matemind as the brain', () => {
    it('uses the MINIMAL setup with one ask_matemind tool and user transcription', async () => {
        const { wire, connection } = await open()
        expect(wire.sent[0]).toEqual({ setup: companionBrainSetup })
        expect(companionBrainSetup.generationConfig.thinkingConfig.thinkingLevel).toBe('MINIMAL')
        expect(companionBrainSetup.tools[0].functionDeclarations.map(f => f.name)).toEqual(['ask_matemind', 'look_at_user', 'pause_reminders'])
        connection.close()
    })

    it('hands the question to the brain, keeps listening, then answers WHEN_IDLE', async () => {
        const { wire, connection, asked, release, waiting, events, now } = await open()
        connection.start([])
        wire.packet({ serverContent: { inputTranscription: { text: '现在有什么等我处理' } } })
        connection.commit()
        wire.packet({ serverContent: { modelTurn: audio, outputTranscription: { text: '我问一下 Matemind。' } } })
        wire.packet({ toolCall: { functionCalls: [{ id: 'f1', name: 'ask_matemind', args: { question: '现在有什么等我处理？' } }] } })
        await vi.waitFor(() => expect(waiting.has('c1')).toBe(true))
        expect(asked[0].question).toBe('现在有什么等我处理？')
        expect(events.brain).toHaveBeenLastCalledWith([expect.objectContaining({ question: '现在有什么等我处理？' })])
        // The microphone is still open: a new utterance does not cancel the consult.
        connection.start([])
        connection.commit()
        // Progress after six seconds goes in SILENT with willContinue.
        now.t = 7000
        release('c1', { status: 'delivered', steps: 3 })
        await vi.waitFor(() => expect(wire.responses()).toHaveLength(1))
        expect(wire.responses()[0]).toEqual({
            id: 'f1', name: 'ask_matemind', response: { status: 'working', steps: 3 }, willContinue: true, scheduling: 'SILENT'
        })
        await vi.waitFor(() => expect(waiting.has('c1')).toBe(true))
        release('c1', { status: 'answered', instruction: '有 1 份草案等你确认。' })
        await vi.waitFor(() => expect(wire.responses()).toHaveLength(2))
        expect(wire.responses()[1]).toEqual({
            id: 'f1', name: 'ask_matemind', response: { status: 'answered', instruction: '有 1 份草案等你确认。' },
            willContinue: false, scheduling: 'WHEN_IDLE'
        })
        expect(events.brain).toHaveBeenLastCalledWith([])
        connection.close()
    })

    it('a cancelled tool call still gets its late answer through the mailbox, once both sides are quiet', async () => {
        vi.useFakeTimers()
        const { wire, connection, release, waiting, setRemaining } = await open()
        wire.packet({ toolCall: { functionCalls: [{ id: 'f1', name: 'ask_matemind', args: { question: '任务进度' } }] } })
        await vi.waitFor(() => expect(waiting.has('c1')).toBe(true))
        wire.packet({ toolCallCancellation: { ids: ['f1'] } })
        connection.start([])
        release('c1', { status: 'answered', instruction: '3 个任务都在跑。' })
        await vi.advanceTimersByTimeAsync(1000)
        // The user is still talking: nothing is injected.
        expect(wire.texts()).toEqual([])
        expect(wire.responses()).toEqual([])
        connection.commit()
        setRemaining(1)
        await vi.advanceTimersByTimeAsync(500)
        expect(wire.texts()).toEqual([])
        setRemaining(0)
        await vi.advanceTimersByTimeAsync(500)
        expect(wire.texts()).toEqual(['【Matemind 回复】刚才问的「任务进度」：3 个任务都在跑。'])
        connection.close()
    })

    it('brain failures and bad tool calls answer with fixed lines, never silence', async () => {
        const { wire, connection, brain } = await open()
        wire.packet({ toolCall: { functionCalls: [{ id: 'f0', name: 'ask_matemind', args: {} }] } })
        expect(wire.responses()[0].response.status).toBe('failed')
        brain.ask = async () => { throw Error('busy') }
        wire.packet({ toolCall: { functionCalls: [{ id: 'f1', name: 'ask_matemind', args: { question: 'q' } }] } })
        await vi.waitFor(() => expect(wire.responses()).toHaveLength(2))
        expect(wire.responses()[1].response.instruction).toContain('两件事')
        brain.ask = async () => { throw Error('unavailable') }
        wire.packet({ toolCall: { functionCalls: [{ id: 'f2', name: 'ask_matemind', args: { question: 'q' } }] } })
        await vi.waitFor(() => expect(wire.responses()).toHaveLength(3))
        expect(wire.responses()[2].response.instruction).toContain('连不上')
        connection.close()
    })

    it('hanging up stops every wait and tells the brain desk', async () => {
        const { wire, connection, waiting, ended } = await open()
        wire.packet({ toolCall: { functionCalls: [{ id: 'f1', name: 'ask_matemind', args: { question: 'q' } }] } })
        await vi.waitFor(() => expect(waiting.has('c1')).toBe(true))
        connection.close()
        expect(ended).toHaveLength(1)
        expect(wire.readyState).toBe(3)
    })

    it('records user turns and replies as the six-turn tail for the next question', async () => {
        vi.useFakeTimers()
        const { wire, connection, asked, waiting } = await open()
        connection.start([])
        wire.packet({ serverContent: { inputTranscription: { text: '你好' } } })
        connection.commit()
        wire.packet({ serverContent: { modelTurn: audio, outputTranscription: { text: '你好呀。' } } })
        wire.packet({ serverContent: { turnComplete: true } })
        await vi.advanceTimersByTimeAsync(200)
        wire.packet({ toolCall: { functionCalls: [{ id: 'f1', name: 'ask_matemind', args: { question: 'q' } }] } })
        await vi.waitFor(() => expect(waiting.has('c1')).toBe(true))
        expect(asked[0].tail).toEqual([{ q: '你好', a: '你好呀。' }])
        connection.close()
    })

    it('a dropped connection hands over the call: same id, tail and the brain request still running', async () => {
        const lost = vi.fn()
        const first = await open({ t: 0 }, { onLost: lost })
        first.connection.start([])
        first.wire.packet({ serverContent: { inputTranscription: { text: '你好' } } })
        first.connection.commit()
        first.wire.packet({ toolCall: { functionCalls: [{ id: 'f1', name: 'ask_matemind', args: { question: '任务进度' } }] } })
        await vi.waitFor(() => expect(first.waiting.has('c1')).toBe(true))
        first.wire.onclose?.({ code: 1006 })
        expect(first.events.fault).not.toHaveBeenCalled()
        expect(first.ended).toEqual([])
        const [carry, quota] = lost.mock.calls[0]
        expect(quota).toBe(false)
        expect(carry.waiting).toEqual([{ question: '任务进度', consult: 'c1', version: 1, steps: 0 }])
        // The next connection keeps waiting on the same request and reads the answer out when quiet.
        const second = await open({ t: 0 }, { carry }, first)
        await vi.waitFor(() => expect(first.waiting.has('c1')).toBe(true))
        first.release('c1', { status: 'answered', instruction: '3 个任务在跑。' })
        await vi.waitFor(() => expect(second.wire.texts()).toEqual(['【Matemind 回复】刚才问的「任务进度」：3 个任务在跑。']))
        expect(first.asked).toHaveLength(1)
        second.connection.close()
        expect(first.ended).toEqual([carry.callId])
    })

    it('retires before Google\'s limit and on goAway, at a quiet moment', async () => {
        vi.useFakeTimers()
        const lost = vi.fn()
        const { wire, connection, setRemaining } = await open({ t: 0 }, { onLost: lost, lifetimeMs: 1000 })
        connection.start([])
        await vi.advanceTimersByTimeAsync(1500)
        expect(lost).not.toHaveBeenCalled()
        connection.commit()
        setRemaining(0)
        await vi.advanceTimersByTimeAsync(600)
        expect(lost).toHaveBeenCalledOnce()
        expect(wire.readyState).toBe(3)
        const again = await open({ t: 0 }, { onLost: lost })
        again.wire.packet({ goAway: { timeLeft: '5s' } })
        await vi.advanceTimersByTimeAsync(600)
        expect(lost).toHaveBeenCalledTimes(2)
    })

    it('answers the camera tools on the device, without the brain; a rest reminder waits for quiet', async () => {
        vi.useFakeTimers()
        const look = vi.fn(() => ({ status: 'ok', instruction: '看起来挺平静，已连续坐了 12 分钟。' }))
        const pause = vi.fn()
        const r = await open()
        Object.assign(r.events, { look, pause })
        r.wire.packet({ toolCall: { functionCalls: [{ id: 'l1', name: 'look_at_user', args: {} }, { id: 'p1', name: 'pause_reminders', args: { minutes: 999 } }] } })
        expect(r.wire.responses()).toEqual([
            { id: 'l1', name: 'look_at_user', response: { status: 'ok', instruction: '看起来挺平静，已连续坐了 12 分钟。' }, scheduling: 'WHEN_IDLE' },
            { id: 'p1', name: 'pause_reminders', response: { status: 'ok', instruction: '好的，240 分钟内不再提醒休息。' }, scheduling: 'WHEN_IDLE' }
        ])
        expect(pause).toHaveBeenCalledWith(240)
        expect(r.asked).toHaveLength(0)
        r.connection.start([])
        r.connection.aside('【身体信号】用户已连续坐了 50 分钟。')
        await vi.advanceTimersByTimeAsync(1000)
        expect(r.wire.texts()).toEqual([])
        r.connection.commit()
        await vi.advanceTimersByTimeAsync(500)
        expect(r.wire.texts()).toEqual(['【身体信号】用户已连续坐了 50 分钟。'])
        r.connection.close()
    })
    it('counts the audio seconds it sends; typed lines and device notes send no audio', async () => {
        uplink.reset()
        const { wire, connection, events } = await open()
        connection.start([new Int16Array(320), new Int16Array(320)])
        for (let i = 0; i < 48; i++) connection.input(new Int16Array(320))
        connection.commit()
        // 50 frames of 20 ms.
        expect(uplink.sent).toBeCloseTo(1, 5)
        connection.type('  看得到我吗 ')
        expect(wire.texts()).toContain('看得到我吗')
        expect(events.heard).toHaveBeenLastCalledWith('看得到我吗')
        connection.note('摄像头正在打开')
        expect(wire.sent.at(-1)).toEqual({ clientContent: { turns: [{ role: 'user', parts: [{ text: '【设备状态】摄像头正在打开' }] }], turnComplete: false } })
        expect(uplink.sent).toBeCloseTo(1, 5)
        connection.close()
    })

    it('tells a new connection the camera state before anyone speaks', async () => {
        const context = vi.fn(() => '摄像头正在打开')
        const wire = new Wire()
        const channel = { enqueue: vi.fn(), silence: vi.fn(), listen: vi.fn(), remaining: () => 0, output: () => 0, close: vi.fn() }
        const events = { began: vi.fn(), level: vi.fn(), speaking: () => false, heard: vi.fn(), listening: vi.fn(),
            answered: vi.fn(), question: vi.fn(async () => {}), fault: vi.fn(), context } satisfies CallEvents
        const pending = connectCerebellum(channel, events, new AbortController().signal, fakeBrain().brain, {
            ticket: async () => 'auth_tokens/example', socket: () => wire as unknown as WebSocket
        })
        await vi.waitFor(() => expect(wire.onopen).toBeDefined())
        wire.onopen!()
        wire.packet({ setupComplete: {} })
        const connection = await pending
        expect(wire.sent[1].clientContent.turns[0].parts[0].text).toBe('【设备状态】摄像头正在打开')
        connection.close()
    })
    it('a late brain result shows the question it answers', async () => {
        const { wire, connection, events, release, waiting } = await open()
        connection.start([])
        wire.packet({ serverContent: { inputTranscription: { text: '有什么等我处理' } } })
        connection.commit()
        wire.packet({ toolCall: { functionCalls: [{ id: 'f1', name: 'ask_matemind', args: { question: '现在有什么事等我处理？' } }] } })
        wire.packet({ serverContent: { modelTurn: audio, outputTranscription: { text: '我看看。' } } })
        wire.packet({ serverContent: { turnComplete: true } })
        await vi.waitFor(() => expect(waiting.has('c1')).toBe(true))
        await new Promise(r => setTimeout(r, 200))
        release('c1', { status: 'answered', instruction: '有两件事。' })
        await vi.waitFor(() => expect(wire.responses().some(r => r.id === 'f1' && r.response.status === 'answered')).toBe(true))
        wire.packet({ serverContent: { modelTurn: audio, outputTranscription: { text: '你有两件事。' } } })
        expect(events.answered).toHaveBeenLastCalledWith('现在有什么事等我处理？', '你有两件事。', false)
        connection.close()
    })
})
