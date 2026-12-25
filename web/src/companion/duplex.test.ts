import { describe, it, expect, vi } from 'vitest'
import { SentenceGate, downsample } from './duplex'

function setup() {
    const began = vi.fn()
    const failed = vi.fn()
    const commit = vi.fn()
    const audio = vi.fn()
    const gate = new SentenceGate({ began, failed, commit, audio })
    function feed(frames: number, loud = false, playing = false) {
        for (let i = 0; i < frames; i++) gate.push(new Int16Array(320).fill(loud ? 3200 : 0), playing)
    }
    return { began, failed, commit, audio, gate, feed }
}

describe('streamed turn detection', () => {
    it('starts on sustained voice with a pre-roll, streams every frame, ends after half a second of quiet', () => {
        const { feed, began, commit, audio } = setup()
        feed(10)
        feed(4, true)
        expect(began).toHaveBeenCalledOnce()
        expect(began.mock.calls[0][0].length).toBe(14)
        feed(20, true)
        // A pause between clauses does not end the turn.
        feed(20)
        feed(5, true)
        expect(commit).not.toHaveBeenCalled()
        feed(25)
        expect(commit).toHaveBeenCalledOnce()
        expect(audio).toHaveBeenCalledTimes(20 + 20 + 5 + 25)
    })
    it('needs sustained barge-in speech while playing and never submits an overlong utterance', () => {
        const { feed, began, failed, commit } = setup()
        feed(15)
        feed(7, true, true)
        expect(began).not.toHaveBeenCalled()
        feed(1, true, true)
        expect(began.mock.calls[0][0].length).toBe(22)
        feed(1480, true)
        expect(failed).toHaveBeenCalledWith(true)
        expect(commit).not.toHaveBeenCalled()
    })
    it('closing drops a sentence in progress', () => {
        const { feed, gate, commit } = setup()
        feed(10, true)
        gate.close()
        feed(40)
        expect(commit).not.toHaveBeenCalled()
    })
    it('downsamples device audio to 16 kHz frames', () => {
        for (const rate of [44100, 48000]) {
            const samples = downsample(new Float32Array(rate / 50).fill(.5), rate)
            expect(samples.length).toBe(320)
            expect(samples[1]).toBeGreaterThanOrEqual(16383)
        }
    })
})
