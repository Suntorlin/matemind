import { describe, expect, it } from 'vitest'
import { BUBBLE_HOLD_MS, faceOf, nextBubble, type Bubble, type CallView } from './standby'

const base: CallView = { calling: true, stage: 'idle', voicing: false, transcript: '' }
const turn = (question: string, text: string) => ({ question, answer: { text } })

describe('faceOf', () => {
    it('follows the call', () => {
        expect(faceOf({ ...base, calling: false })).toBe('off')
        expect(faceOf(base)).toBe('standby')
        expect(faceOf({ ...base, stage: 'listening' })).toBe('hearing')
        expect(faceOf({ ...base, stage: 'checking' })).toBe('thinking')
        expect(faceOf({ ...base, brain: [{}] })).toBe('thinking')
        expect(faceOf({ ...base, stage: 'speaking', voicing: true })).toBe('speaking')
        expect(faceOf({ ...base, calling: false, asleep: true })).toBe('asleep')
    })
})

describe('nextBubble', () => {
    it('shows the question, then the answer, then hides a few seconds after 小哈 finishes', () => {
        let b: Bubble | undefined
        b = nextBubble(b, { ...base, stage: 'listening', transcript: '' }, 0)
        expect(b).toBeUndefined()
        b = nextBubble(b, { ...base, stage: 'listening', transcript: '小哈，验收了没' }, 100)
        expect(b).toEqual({ question: '小哈，验收了没', answer: '' })
        b = nextBubble(b, { ...base, stage: 'checking', transcript: '小哈，验收了没' }, 200)
        expect(b).toEqual({ question: '小哈，验收了没', answer: '' })
        b = nextBubble(b, { ...base, stage: 'speaking', voicing: true, turn: turn('小哈，验收了没', '还没验收') }, 300)
        expect(b).toEqual({ question: '小哈，验收了没', answer: '还没验收' })
        b = nextBubble(b, { ...base, turn: turn('小哈，验收了没', '还没验收') }, 1000)
        expect(b?.closeAt).toBe(1000 + BUBBLE_HOLD_MS)
        b = nextBubble(b, { ...base, turn: turn('小哈，验收了没', '还没验收') }, 1000 + BUBBLE_HOLD_MS - 1)
        expect(b?.answer).toBe('还没验收')
        b = nextBubble(b, { ...base, turn: turn('小哈，验收了没', '还没验收') }, 1000 + BUBBLE_HOLD_MS)
        expect(b).toBeUndefined()
    })

    it('a new sentence replaces a bubble that is about to close', () => {
        const closing: Bubble = { question: 'a', answer: 'b', closeAt: 5000 }
        expect(nextBubble(closing, { ...base, stage: 'listening', transcript: '再问一个' }, 100)).toEqual({ question: '再问一个', answer: '' })
    })

    it('a dropped sentence does not leave the bubble up', () => {
        let b = nextBubble(undefined, { ...base, stage: 'listening', transcript: '嗯' }, 0)
        b = nextBubble(b, base, 10)
        expect(b?.closeAt).toBe(10 + BUBBLE_HOLD_MS)
    })

    it('hangs up: no bubble', () => {
        expect(nextBubble({ question: 'a', answer: 'b' }, { ...base, calling: false }, 0)).toBeUndefined()
    })
})
