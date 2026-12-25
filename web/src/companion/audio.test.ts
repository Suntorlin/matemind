import { afterEach, describe, expect, it, vi } from 'vitest'
import { capture, chineseVoice, EndOfTurn, InterruptionGate, speak } from './audio'

const zh: SpeechSynthesisVoice = { name: 'Tingting', localService: true, lang: 'zh-CN', default: false, voiceURI: 'local' }
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('companion audio boundary', () => {
    it('never hands work summaries to a remote voice', () => {
        const remote = { ...zh, localService: false }
        expect(chineseVoice([remote, { ...zh, lang: 'en-US' }])).toBeUndefined()
        expect(chineseVoice([remote, zh])).toBe(zh)
    })
    it('ends after speech and a pause, not after an initial breath', () => {
        const turn = new EndOfTurn()
        expect(turn.sample(60, .2)).toBe('listen')
        expect(turn.sample(1500, 0)).toBe('listen')
        turn.sample(1800, .09)
        turn.sample(1900, .07)
        expect(turn.sample(2500, 0)).toBe('listen')
        expect(turn.sample(3500, 0)).toBe('listen')
        expect(turn.sample(3600, .09)).toBe('listen')
        expect(turn.sample(5600, 0)).toBe('finish')
        expect(new EndOfTurn().sample(9000, 0)).toBe('silent')
    })
    it('stops the mic if permission arrives after closing', async () => {
        const abort = new AbortController()
        const stop = vi.fn()
        vi.stubGlobal('MediaRecorder', class {})
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } })
        const ready = vi.fn()
        const pending = capture(abort.signal, ready, vi.fn())
        abort.abort()
        await expect(pending).rejects.toBeDefined()
        expect(stop).toHaveBeenCalledOnce()
        expect(ready).not.toHaveBeenCalled()
    })
    it('gives permission failures a text fallback', async () => {
        vi.stubGlobal('MediaRecorder', class {})
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => { throw new DOMException('', 'NotAllowedError') } } })
        await expect(capture(new AbortController().signal, vi.fn(), vi.fn())).rejects.toMatchObject({ issue: 'denied' })
    })
    it('stops current speech synchronously and drops late callbacks', async () => {
        const abort = new AbortController()
        const cancel = vi.fn()
        const start = vi.fn()
        const play = vi.fn<(line: SpeechSynthesisUtterance) => void>()
        vi.stubGlobal('SpeechSynthesisUtterance', class {})
        vi.stubGlobal('speechSynthesis', { getVoices: () => [zh], speak: play, cancel })
        const pending = speak('正在核对。', abort.signal, start)
        const line = play.mock.calls[0][0]
        expect(line.voice).toBe(zh)
        abort.abort()
        expect(cancel).toHaveBeenCalledOnce()
        expect(line.onstart).toBeNull()
        expect(line.onend).toBeNull()
        await pending
        expect(start).not.toHaveBeenCalled()
    })
})

it('keeps the recorder closed for single clicks, opening noise and short bursts', () => {
    const gate = new InterruptionGate()
    for (const elapsed of [0, 60, 120, 180, 240]) expect(gate.sample(elapsed, 0.2)).toBe(false)
    expect(gate.sample(300, 0.9)).toBe(false)
    expect(gate.sample(360, 0.003)).toBe(false)
    for (const elapsed of [420, 480, 540]) expect(gate.sample(elapsed, 0.045)).toBe(false)
    expect(gate.sample(600, 0.045)).toBe(true)
})
