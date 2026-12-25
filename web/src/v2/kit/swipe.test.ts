import { describe, expect, it, vi } from 'vitest'
import { createScrollOwner } from './swipe'

/** One push of a trackpad: it speeds up, then runs out. */
const PUSH = [4, 12, 30, 60, 90, 80, 60, 44, 32, 24, 16, 10, 6, 4, 2, 1]
describe('one swipe belongs to one thing', () => {
    const push = (feed: ReturnType<typeof createScrollOwner>, from: number, owns: (i: number) => boolean, dy = 0) => PUSH.map((dx, i) => feed(dx, dy, from + i * 16, () => owns(i)))
    it('a table keeps the whole swipe, also after its end; the next swipe is judged anew', () => {
        const feed = createScrollOwner()
        expect(push(feed, 0, (i) => i < 5)).toEqual(PUSH.map(() => true))
        expect(push(feed, 1000, () => false)).toEqual(PUSH.map(() => false))
    })
    it('a new push while the first one runs out is the next swipe', () => {
        const feed = createScrollOwner()
        push(feed, 0, () => true)
        const second = push(feed, PUSH.length * 16, () => false)
        expect(second.at(-1)).toBe(false)
    })
    it('a vertical scroll over a table asks nobody', () => {
        const owns = vi.fn(() => true)
        expect(push(createScrollOwner(), 0, owns, 200).some(Boolean)).toBe(false)
        expect(owns).not.toHaveBeenCalled()
    })
})
