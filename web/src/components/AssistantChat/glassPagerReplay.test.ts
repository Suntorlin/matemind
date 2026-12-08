import { describe, expect, it } from 'vitest'
import { createGlassPager, WHEEL_IDLE_MS } from './glassPager'
import { inertiaSwipe, type WheelEventSample } from './glassPagerReplay'

/**
 * Feeds events at their time stamps on a fake clock, with a frame every 16 ms between them.
 * Before the fix (event size compared with the event before it) one swipe turned 2–5 pages
 * (seed 1: 4 pages; 49 of 50 seeds more than 1).
 */
function replay(events: WheelEventSample[], { count = 8, width = 390 } = {}) {
    let now = 0
    const pager = createGlassPager({ count, width, now: () => now })
    let maxTarget = 0
    for (const e of events) {
        while (now + 16 < e.t) { now += 16; pager.tick(now) }
        now = e.t
        pager.wheel(e.dx, e.t)
        pager.tick(now)
        maxTarget = Math.max(maxTarget, pager.state().target)
    }
    for (let i = 0; i < 120; i++) { now += 16; pager.tick(now) }
    return { page: pager.state().position, maxTarget }
}

const seeds = Array.from({ length: 200 }, (_, i) => i + 1)

describe('trackpad inertia replay (jitter ±30%, merged frames, ~1 s)', () => {
    it('one swipe and its inertia turn exactly one page', () => {
        for (const seed of seeds) {
            const r = replay(inertiaSwipe(seed))
            expect({ seed, ...r }).toEqual({ seed, page: 1, maxTarget: 1 })
        }
    })

    it('holds with more merged frames, slower and faster decay', () => {
        for (const seed of seeds) {
            for (const opts of [{ mergeChance: 0.3 }, { decay: 0.96, inertiaMs: 1200 }, { decay: 0.88, peak: 60 }, { jitter: 0.2, peak: 25 }]) {
                const r = replay(inertiaSwipe(seed, opts))
                expect({ seed, opts, ...r }).toEqual({ seed, opts, page: 1, maxTarget: 1 })
            }
        }
    })

    it('without the event time stamps (frame forwarded from a report) it still turns one page', () => {
        for (const seed of seeds.slice(0, 20)) {
            let now = 0
            const pager = createGlassPager({ count: 8, width: 390, now: () => now })
            for (const e of inertiaSwipe(seed)) {
                while (now + 16 < e.t) { now += 16; pager.tick(now) }
                now = e.t
                pager.wheel(e.dx)
                pager.tick(now)
            }
            for (let i = 0; i < 120; i++) { now += 16; pager.tick(now) }
            expect(pager.state().position).toBe(1)
        }
    })

    it('two real swipes with a pause between them turn two pages', () => {
        for (const seed of seeds) {
            const first = inertiaSwipe(seed)
            const second = inertiaSwipe(seed + 1000, { start: first[first.length - 1].t + 200 })
            expect({ seed, ...replay([...first, ...second]) }).toEqual({ seed, page: 2, maxTarget: 2 })
        }
    })

    it('a second swipe that speeds up again while the inertia still runs turns a second page', () => {
        for (const seed of seeds) {
            // The fingers come back 400 ms into the inertia (it is at ~15% of its peak) and swipe again.
            const first = inertiaSwipe(seed, { inertiaMs: 400 })
            const second = inertiaSwipe(seed + 1000, { start: first[first.length - 1].t })
            expect({ seed, ...replay([...first, ...second]) }).toEqual({ seed, page: 2, maxTarget: 2 })
        }
    })

    it('a swipe back during the inertia turns back', () => {
        const first = inertiaSwipe(3, { inertiaMs: 400 })
        const back = inertiaSwipe(4, { start: first[first.length - 1].t + 200, sign: -1 })
        expect(replay([...first, ...back]).page).toBe(0)
    })
})

describe('busy main thread: lift judged on event time', () => {
    /** 14 events, 16 ms apart in event time, deltaX 40. The first is handled on time, the rest `lateMs` later in one burst. */
    function lateBurst(lateMs: number, withStamps: boolean) {
        let now = 0
        const pager = createGlassPager({ count: 5, width: 390, now: () => now })
        pager.wheel(40, withStamps ? 0.5 : undefined)
        // Frames keep running while the events wait in the queue.
        while (now < lateMs) { now += 16; pager.tick(now) }
        const liftedMeanwhile = !pager.state().dragging
        for (let i = 1; i < 14; i++) {
            pager.wheel(40, withStamps ? 0.5 + i * 16 : undefined)
            pager.tick(now)
        }
        for (let i = 0; i < 100; i++) { now += 16; pager.tick(now) }
        return { liftedMeanwhile, page: pager.state().position }
    }

    it('events with close time stamps but handled > WHEEL_IDLE_MS apart are one gesture and flip', () => {
        const r = lateBurst(WHEEL_IDLE_MS + 60, true)
        // A frame saw no event for > 105 ms and sprang back; the late burst takes that back.
        expect(r.liftedMeanwhile).toBe(true)
        expect(r.page).toBe(1)
    })

    it('without time stamps the same burst counts as a new swipe after the lift', () => {
        // Old behaviour for forwarded events: the burst is a new gesture inside the 260 ms quiet window.
        // It is not a flip from the first event; it must not turn two pages either.
        expect(lateBurst(WHEEL_IDLE_MS + 60, false).page).toBeLessThanOrEqual(1)
    })

    it('a time stamp in the future or not a number falls back to the time of the call', () => {
        let now = 1000
        const pager = createGlassPager({ count: 5, width: 390, now: () => now })
        pager.wheel(4, now + 10_000)
        pager.wheel(4, Number.NaN)
        now += 120
        pager.tick(now)
        expect(pager.state().dragging).toBe(false)
    })
})
