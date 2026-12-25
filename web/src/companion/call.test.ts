import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Carry } from './cerebellum'

type Lost = (carry: Carry, quota: boolean) => void
const connects: { carry?: Carry; onLost: Lost; close: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn> }[] = []
let failConnect = false
const cloud: { start: ReturnType<typeof vi.fn>; input: ReturnType<typeof vi.fn>; commit: ReturnType<typeof vi.fn>; aside: ReturnType<typeof vi.fn> }[] = []
const channels: { listen: (f: (s: Int16Array) => void) => void; frame?: (s: Int16Array) => void; close: ReturnType<typeof vi.fn> }[] = []

vi.mock('./duplex', async importOriginal => ({
    ...await importOriginal<typeof import('./duplex')>(),
    openChannel: vi.fn(async () => {
        const channel = {
            enqueue: vi.fn(), silence: vi.fn(), remaining: () => 0, close: vi.fn(),
            listen(f: (s: Int16Array) => void) { channel.frame = f }
        } as { listen: (f: (s: Int16Array) => void) => void; frame?: (s: Int16Array) => void; close: ReturnType<typeof vi.fn>; enqueue: unknown; silence: unknown; remaining: () => number }
        channels.push(channel)
        return channel
    })
}))
vi.mock('./cerebellum', () => ({
    connectCerebellum: vi.fn(async (_c: unknown, _e: unknown, _s: unknown, _b: unknown, options: { carry?: Carry; onLost: Lost }) => {
        if (failConnect) throw Error('down')
        const entry = {
            carry: options.carry, onLost: options.onLost, close: vi.fn(),
            detach: vi.fn((): Carry => ({ callId: 'call-1', tail: [], mailbox: [], waiting: [] }))
        }
        connects.push(entry)
        const connection = { start: vi.fn(), input: vi.fn(), commit: vi.fn(), discard: vi.fn(), mute: vi.fn(), aside: vi.fn(), close: entry.close, detach: entry.detach }
        cloud.push(connection)
        return connection
    })
}))

const { VoiceCall, IDLE_HANGUP_MS, idleHangupMs } = await import('./call')
const { uplink } = await import('./uplink')

function rig() {
    const page = { hidden: false, online: true }
    const events = {
        began: vi.fn(), level: vi.fn(), speaking: () => false, heard: vi.fn(), listening: vi.fn(),
        answered: vi.fn(), question: vi.fn(async () => {}), fault: vi.fn(), reconnecting: vi.fn()
    }
    const brain = { ask: vi.fn(), wait: vi.fn(), cancel: vi.fn(), end: vi.fn() }
    const call = new VoiceCall({ engine: 'brain', brain }, events, { hidden: () => page.hidden, online: () => page.online })
    // A live microphone delivers frames all the time, unless the page is frozen.
    const mic = setInterval(() => { if (!page.hidden) channels.at(-1)?.frame?.(new Int16Array(320)) }, 500)
    return { call, events, page, brain, stopMic: () => clearInterval(mic) }
}
const carry: Carry = { callId: 'call-1', tail: [{ q: '你好', a: '你好呀' }], mailbox: [], waiting: [{ question: 'q', consult: 'c1', version: 2, steps: 1 }] }

afterEach(() => { vi.useRealTimers(); connects.length = 0; channels.length = 0; cloud.length = 0; failConnect = false; localStorage.clear() })

describe('a call that stays up', () => {
    it('reconnects a dropped Gemini connection with the same call, keeps the microphone, gives up after five tries', async () => {
        vi.useFakeTimers()
        const { call, events } = rig()
        await call.open()
        connects[0].onLost(carry, false)
        expect(events.reconnecting).toHaveBeenLastCalledWith(true)
        await vi.advanceTimersByTimeAsync(600)
        expect(connects).toHaveLength(2)
        expect(connects[1].carry).toBe(carry)
        expect(events.reconnecting).toHaveBeenLastCalledWith(false)
        expect(channels).toHaveLength(1)
        failConnect = true
        connects[1].onLost(carry, false)
        await vi.advanceTimersByTimeAsync(40_000)
        expect(connects).toHaveLength(2)
        expect(events.fault).toHaveBeenCalledWith('disconnected', true)
        call.close()
    })

    it('waits while offline without spending its tries; a quota error ends the call', async () => {
        vi.useFakeTimers()
        const { call, events, page } = rig()
        await call.open()
        page.online = false
        connects[0].onLost(carry, false)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(connects).toHaveLength(1)
        page.online = true
        await vi.advanceTimersByTimeAsync(600)
        expect(connects).toHaveLength(2)
        connects[1].onLost(carry, true)
        expect(events.fault).toHaveBeenCalledWith('cloudLimit', true)
        call.close()
    })

    it('a silent microphone in the background is a frozen page: wait; back in front, reopen both with the call', async () => {
        vi.useFakeTimers()
        const { call, events, page, stopMic } = rig()
        await call.open()
        // The phone freezes the page: this microphone never delivers again.
        page.hidden = true
        stopMic()
        await vi.advanceTimersByTimeAsync(10_000)
        expect(channels).toHaveLength(1)
        expect(events.fault).not.toHaveBeenCalled()
        page.hidden = false
        await vi.advanceTimersByTimeAsync(1600)
        expect(connects[0].detach).toHaveBeenCalledOnce()
        expect(channels[0].close).toHaveBeenCalled()
        expect(channels).toHaveLength(2)
        expect(connects).toHaveLength(2)
        expect(connects[1].carry?.callId).toBe('call-1')
        call.close()
    })

    it('phone in the background: pause closes the microphone and Gemini; back in front it resumes the same call and says what came in', async () => {
        vi.useFakeTimers()
        localStorage.setItem('xiaoha.idleMinutes', '1')
        const { call, events, page, stopMic } = rig()
        await call.open()
        page.hidden = true
        call.pause()
        expect(call.isPaused).toBe(true)
        expect(connects[0].detach).toHaveBeenCalledOnce()
        expect(channels[0].close).toHaveBeenCalled()
        // A proactive line while paused waits for the next connection.
        call.aside('【需要你】任务「修语音」交付了，等你验收。')
        // Paused is not silence: no hang-up after the quiet limit, no new connection.
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(events.fault).not.toHaveBeenCalled()
        expect(connects).toHaveLength(1)
        page.hidden = false
        await call.resume()
        expect(call.isPaused).toBe(false)
        expect(connects).toHaveLength(2)
        expect(connects[1].carry?.callId).toBe('call-1')
        expect(cloud[1].aside).toHaveBeenCalledWith('【需要你】任务「修语音」交付了，等你验收。')
        stopMic()
        call.close()
    })

    it('hanging up between connections still releases the brain requests', async () => {
        vi.useFakeTimers()
        const { call, brain } = rig()
        await call.open()
        connects[0].onLost(carry, false)
        call.close()
        expect(brain.end).toHaveBeenCalledWith('call-1')
        await vi.advanceTimersByTimeAsync(5000)
        expect(connects).toHaveLength(1)
    })
})

describe('standby: the local gate decides what reaches Gemini', () => {
    it('ten quiet seconds send nothing; one sentence sends its pre-roll and frames, then commits', async () => {
        vi.useFakeTimers()
        vi.spyOn(console, 'info').mockImplementation(() => {})
        uplink.reset()
        const { call, stopMic } = rig()
        await call.open()
        stopMic()
        const feed = (n: number, loud: boolean) => { for (let i = 0; i < n; i++) channels[0].frame!(new Int16Array(320).fill(loud ? 3200 : 0)) }
        feed(500, false)
        expect(cloud[0].start).not.toHaveBeenCalled()
        expect(cloud[0].input).not.toHaveBeenCalled()
        // About 80 ms of voice opens the sentence, half a second of quiet closes it.
        feed(50, true)
        feed(25, false)
        expect(cloud[0].start).toHaveBeenCalledOnce()
        expect(cloud[0].commit).toHaveBeenCalledOnce()
        // After the 4-frame onset: 46 voiced frames and the 25 quiet ones that close the sentence. Nothing before it.
        expect(cloud[0].input).toHaveBeenCalledTimes(71)
        expect(uplink.heard).toBeCloseTo(575 * 0.02, 5)
        expect(uplink.sentences).toBe(1)
        call.close()
    })

    it('turns the microphone off after the quiet limit; a test switch makes it one minute', async () => {
        expect(idleHangupMs(() => null)).toBe(IDLE_HANGUP_MS)
        expect(IDLE_HANGUP_MS).toBe(30 * 60_000)
        expect(idleHangupMs(() => '1')).toBe(60_000)
        expect(idleHangupMs(() => '0')).toBe(IDLE_HANGUP_MS)
        expect(idleHangupMs(() => 'x')).toBe(IDLE_HANGUP_MS)
        vi.useFakeTimers()
        localStorage.setItem('xiaoha.idleMinutes', '1')
        const { call, events } = rig()
        await call.open()
        await vi.advanceTimersByTimeAsync(59_000)
        expect(events.fault).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(events.fault).toHaveBeenCalledWith('silent', true)
        call.close()
    })
})
