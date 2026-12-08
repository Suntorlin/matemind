import { describe, expect, it } from 'vitest'
import {
    createGlassPager,
    easeGlide,
    edgeFade,
    glideMs,
    GLIDE_MAX_MS,
    GLIDE_MIN_MS,
    KEY_GLIDE_MS,
    velocityOf,
    type GlassPager,
} from './glassPager'

/** A pager on a fake clock. `run` advances time in 16 ms frames and ticks each frame. */
function setup(opts: { count?: number; width?: number; reducedMotion?: boolean; initial?: number } = {}) {
    let now = 0
    const pager = createGlassPager({
        count: opts.count ?? 5,
        width: opts.width ?? 390,
        now: () => now,
        reducedMotion: opts.reducedMotion,
        initial: opts.initial,
    })
    const advance = (ms: number) => {
        now += ms
    }
    const run = (ms: number, step = 16) => {
        const end = now + ms
        while (now < end) {
            now = Math.min(end, now + step)
            pager.tick(now)
        }
        return pager.state()
    }
    const time = () => now
    return { pager, advance, run, time }
}

/** A finger drag from x0 by dx in `steps` moves, `ms` apart, then release. */
function swipe(
    t: ReturnType<typeof setup>,
    dx: number,
    { steps = 10, ms = 16, x0 = 200, y = 300 }: { steps?: number; ms?: number; x0?: number; y?: number } = {},
) {
    expect(t.pager.touchStart(x0, y)).toBe(true)
    for (let i = 1; i <= steps; i++) {
        t.advance(ms)
        t.pager.touchMove(x0 + (dx * i) / steps, y)
        t.pager.tick(t.time())
    }
}

const isWhole = (p: number) => Math.abs(p - Math.round(p)) < 1e-6

describe('touch thresholds', () => {
    it('flips after min(30% of width, 140 px) of a slow drag', () => {
        // 390 px wide: 117 px.
        const a = setup()
        // The axis lock re-anchors the drag where it locks (~13 px in), so 135 px of travel counts as ~121.
        swipe(a, -135, { steps: 20, ms: 40 }) // ~170 px/s, slow
        a.pager.touchEnd()
        expect(a.pager.state().target).toBe(1)

        const b = setup()
        swipe(b, -100, { steps: 20, ms: 40 })
        b.pager.touchEnd()
        expect(b.pager.state().target).toBe(0)
    })

    it('caps the distance threshold at 140 px on a wide page', () => {
        const a = setup({ width: 1000 })
        swipe(a, -160, { steps: 30, ms: 40 }) // ~149 px after the axis lock
        a.pager.touchEnd()
        expect(a.pager.state().target).toBe(1)

        const b = setup({ width: 1000 })
        swipe(b, -140, { steps: 30, ms: 40 }) // ~131 px after the axis lock
        b.pager.touchEnd()
        expect(b.pager.state().target).toBe(0)
    })

    it('flips on a short flick: ≥ 420 px/s and ≥ 20 px', () => {
        const a = setup()
        swipe(a, -30, { steps: 3, ms: 16 }) // ~625 px/s
        a.pager.touchEnd()
        expect(a.pager.state().target).toBe(1)

        // As fast, but under 20 px: stays.
        const b = setup()
        swipe(b, -15, { steps: 2, ms: 10 })
        b.pager.touchEnd()
        expect(b.pager.state().target).toBe(0)
    })

    it('locks the axis after 8 px and gives vertical moves to the page scroll', () => {
        const { pager } = setup()
        pager.touchStart(200, 300)
        expect(pager.touchMove(203, 304)).toBe('pending')
        expect(pager.touchMove(202, 330)).toBe('vertical')
        expect(pager.touchMove(150, 330)).toBe('none')
        expect(pager.state().position).toBe(0)

        pager.touchStart(200, 300)
        expect(pager.touchMove(190, 302)).toBe('horizontal')
    })

    it('leaves the left 20 px to the system back gesture', () => {
        const { pager } = setup({ initial: 2 })
        expect(pager.touchStart(15, 300)).toBe(false)
        expect(pager.touchMove(200, 300)).toBe('none')
        expect(pager.state().position).toBe(2)
        // A mouse is not affected.
        expect(pager.pointerDown(15, 300, 'mouse')).toBe(true)
    })

    it('resists past the first page (rubber band) and springs back', () => {
        const t = setup()
        swipe(t, 200, { steps: 20, ms: 40 })
        const p = t.pager.state().position
        expect(p).toBeLessThan(0)
        expect(p).toBeGreaterThan(-200 / 390)
        t.pager.touchEnd()
        expect(t.pager.state().target).toBe(0)
        expect(t.run(1000).position).toBe(0)
    })
})

describe('rule 1: trackpad flips on the spot, inertia only extends the quiet window', () => {
    it('flips while the fingers still move, inertia neither cancels nor flips again', () => {
        const t = setup()
        // Swipe: 20 px every 16 ms (1250 px/s). The flick threshold (≥ 340 px/s, ≥ 22 px) is met at the
        // 2nd event, long before the fingers stop.
        let flippedAt = -1
        for (let i = 0; i < 8; i++) {
            t.pager.wheel(20)
            if (flippedAt < 0 && t.pager.state().target === 1) flippedAt = i
            t.run(16)
        }
        expect(flippedAt).toBe(1)
        expect(t.pager.state().dragging).toBe(false)

        // Inertia: decaying deltas for 900 ms. The glide keeps going and lands on page 1.
        let prev = t.pager.state().position
        for (let d = 18; d > 0.5; d *= 0.93) {
            t.pager.wheel(d)
            const s = t.run(16)
            expect(s.target).toBe(1)
            expect(s.position).toBeGreaterThanOrEqual(prev - 1e-9)
            prev = s.position
        }
        expect(t.pager.state().position).toBe(1)
    })

    it('treats a clearly bigger event in the quiet window as a new swipe', () => {
        const t = setup()
        for (let i = 0; i < 6; i++) {
            t.pager.wheel(20)
            t.run(16)
        }
        expect(t.pager.state().target).toBe(1)
        t.pager.wheel(6)
        t.run(16)
        // 6 → 30: more than 1.45x and over 14 px.
        for (let i = 0; i < 6; i++) {
            t.pager.wheel(30)
            t.run(16)
        }
        expect(t.pager.state().target).toBe(2)
        expect(t.run(1500).position).toBe(2)
    })

    it('a short slow trackpad move springs back when the fingers lift', () => {
        const t = setup()
        for (let i = 0; i < 4; i++) {
            t.pager.wheel(4)
            t.run(40)
        }
        expect(t.pager.state().dragging).toBe(true)
        t.run(120) // no event for 105 ms: the fingers lifted
        expect(t.pager.state().dragging).toBe(false)
        expect(t.pager.state().target).toBe(0)
        expect(t.run(1000).position).toBe(0)
    })
})

describe('rule 2: velocity is travel over time, not event size', () => {
    it('ignores a batch of events at one time stamp', () => {
        expect(velocityOf([{ x: 0, t: 100 }, { x: -24, t: 100 }])).toBe(0)
        expect(velocityOf([{ x: 0, t: 0 }, { x: -10, t: 16 }, { x: -20, t: 32 }])).toBeCloseTo(-625)
    })

    it('a burst of wheel events in one frame does not count as a flick', () => {
        const t = setup()
        // 3 x 8 px at the same instant: 24 px of travel (over the 22 px flick minimum), but no elapsed time.
        t.pager.wheel(8)
        t.pager.wheel(8)
        t.pager.wheel(8)
        expect(t.pager.state().target).toBe(0)
        expect(t.pager.state().dragging).toBe(true)
    })

    it('the same travel spread over time does count as a flick', () => {
        const t = setup()
        for (let i = 0; i < 4; i++) {
            t.pager.wheel(8)
            t.run(16)
        }
        // 32 px in 48 ms ≈ 666 px/s ≥ 340.
        expect(t.pager.state().target).toBe(1)
    })
})

describe('rule 3: glide curve and duration', () => {
    it('solves cubic-bezier(0.33, 0.5, 0.6, 1)', () => {
        const bez = (s: number, a: number, b: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3
        for (const s of [0.1, 0.25, 0.5, 0.75, 0.9]) {
            expect(easeGlide(bez(s, 0.33, 0.6))).toBeCloseTo(bez(s, 0.5, 1), 5)
        }
        expect(easeGlide(0)).toBe(0)
        expect(easeGlide(1)).toBe(1)
    })

    it('times the glide from distance and speed, within 220–520 ms', () => {
        expect(glideMs(10, 3000)).toBe(GLIDE_MIN_MS)
        expect(glideMs(1200, 100)).toBe(GLIDE_MAX_MS)
        // 300 px at 1500 px/s: 1.55 x 300 / 1.5 = 310 ms.
        expect(glideMs(300, 1500)).toBe(310)
        // A slower release glides longer (above the 1500 px/s floor).
        expect(glideMs(300, 1500)).toBeGreaterThan(glideMs(300, 3000))
        // Below the floor every release glides as if at 1500 px/s.
        expect(glideMs(300, 100)).toBe(glideMs(300, 1500))
    })

    it('a key flip takes a fixed time', () => {
        const t = setup()
        t.pager.key(1)
        expect(t.run(KEY_GLIDE_MS - 16).position).toBeLessThan(1)
        expect(t.run(32).position).toBe(1)
    })

    it('reduced motion shortens the glide and dims the glass', () => {
        const t = setup({ reducedMotion: true })
        swipe(t, -150, { steps: 6, ms: 16 })
        expect(t.pager.state().glass).toBeLessThanOrEqual(0.2)
        t.pager.touchEnd()
        expect(t.run(200).position).toBe(1)
    })
})

describe('rule 4: a new swipe during a glide', () => {
    it('moves from the current position and decides from the glide target', () => {
        const t = setup()
        t.pager.key(1)
        t.run(160)
        const mid = t.pager.state().position
        expect(mid).toBeGreaterThan(0.2)
        expect(mid).toBeLessThan(0.95)

        t.pager.wheel(4)
        // No jump: one 4 px event moves ~1% of a page from where the glide was.
        expect(Math.abs(t.pager.state().position - mid - 4 / 390)).toBeLessThan(1e-6)
        for (let i = 0; i < 8; i++) {
            t.pager.wheel(20)
            t.run(16)
        }
        // The glide was heading to page 1, so a forward swipe goes to page 2.
        expect(t.pager.state().target).toBe(2)
        expect(t.run(1500).position).toBe(2)
    })

    it('repeated arrow keys add up', () => {
        const t = setup()
        t.pager.key(1)
        t.run(50)
        t.pager.key(1)
        t.run(50)
        t.pager.key(1)
        expect(t.pager.state().target).toBe(3)
        t.pager.key(-1)
        expect(t.pager.state().target).toBe(2)
        expect(t.run(1000).position).toBe(2)
    })

    it('a finger swipe during a glide also decides from the glide target', () => {
        const t = setup()
        swipe(t, -150, { steps: 6, ms: 16 })
        t.pager.touchEnd()
        // Still in the first half of the (now quicker) glide when the second swipe starts.
        t.run(32)
        expect(t.pager.state().position).toBeLessThan(0.5)
        swipe(t, -150, { steps: 6, ms: 16 })
        t.pager.touchEnd()
        expect(t.pager.state().target).toBe(2)
        expect(t.run(1500).position).toBe(2)
    })

    it('a touch during a glide picks the page up where it is', () => {
        const t = setup()
        t.pager.key(1)
        t.run(160)
        const mid = t.pager.state().position
        t.pager.touchStart(200, 300)
        expect(t.pager.state().position).toBeCloseTo(mid, 9)
    })
})

describe('rule 5: glass near whole pages and after the stop', () => {
    it('fades out within 12% of a whole page', () => {
        expect(edgeFade(1, 5)).toBe(0)
        expect(edgeFade(1.06, 5)).toBeGreaterThan(0)
        expect(edgeFade(1.06, 5)).toBeLessThan(1)
        expect(edgeFade(1.12, 5)).toBe(1)
        expect(edgeFade(1.5, 5)).toBe(1)
        expect(edgeFade(1.94, 5)).toBeLessThan(1)
        // The rubber band past the ends keeps the glass.
        expect(edgeFade(-0.05, 5)).toBe(1)
    })

    it('shows glass mid-drag but not within 12% of the page', () => {
        const t = setup()
        swipe(t, -20, { steps: 4, ms: 16 }) // 5% of a page
        const near = t.pager.state().glass
        t.pager.touchMove(200 - 150, 300) // ~38%
        const far = t.pager.state().glass
        expect(far).toBeGreaterThan(0.2)
        expect(near).toBeLessThan(far * 0.5)
    })

    it('reaches 0 within 200 ms of the stop and reports settled', () => {
        const t = setup()
        swipe(t, -160, { steps: 6, ms: 16 })
        t.pager.touchEnd()
        let stoppedAt = -1
        for (let i = 0; i < 120; i++) {
            const s = t.run(4, 4)
            if (stoppedAt < 0 && s.position === 1) stoppedAt = t.time()
            if (stoppedAt >= 0 && t.time() - stoppedAt >= 200) break
        }
        expect(stoppedAt).toBeGreaterThan(0)
        const s = t.pager.state()
        expect(s.glass).toBe(0)
        expect(s.settled).toBe(true)
    })
})

describe('rule 6: never rest between two pages', () => {
    it('a press that never became a drag lets the glide finish', () => {
        const t = setup()
        t.pager.key(1)
        t.run(160)
        t.pager.touchStart(200, 300)
        t.run(300) // held: the page waits
        const held = t.pager.state().position
        expect(isWhole(held)).toBe(false)
        t.pager.touchEnd()
        expect(t.run(1000).position).toBe(1)
    })

    it('a press that turned into a vertical scroll also lets the glide finish', () => {
        const t = setup()
        t.pager.key(1)
        t.run(160)
        t.pager.touchStart(200, 300)
        expect(t.pager.touchMove(201, 340)).toBe('vertical')
        expect(t.run(1000).position).toBe(1)
    })

    it('any mix of input ends on a whole page after 1 s idle', () => {
        let seed = 7
        const rand = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed / 2147483648
        }
        for (let round = 0; round < 40; round++) {
            const t = setup({ count: 4 })
            for (let step = 0; step < 30; step++) {
                const r = rand()
                if (r < 0.4) t.pager.wheel((rand() - 0.5) * 60)
                else if (r < 0.55) t.pager.key(rand() < 0.5 ? -1 : 1)
                else if (r < 0.7) t.pager.touchStart(100 + rand() * 200, 300)
                else if (r < 0.85) t.pager.touchMove(rand() * 390, 300 + (rand() - 0.5) * 20)
                else t.pager.touchEnd()
                t.run(Math.floor(rand() * 60) + 1)
            }
            t.pager.touchEnd()
            const s = t.run(1000)
            expect(isWhole(s.position)).toBe(true)
            expect(s.position).toBeGreaterThanOrEqual(0)
            expect(s.position).toBeLessThanOrEqual(3)
            // The glass may still be fading (≤ 180 ms after the latest glide's end).
            expect(t.run(200).settled).toBe(true)
        }
    })
})

describe('api', () => {
    it('goTo glides to a page and clamps', () => {
        const t = setup()
        t.pager.goTo(9)
        expect(t.pager.state().target).toBe(4)
        expect(t.run(1000).position).toBe(4)
    })

    it('starts settled on the initial page', () => {
        const { pager }: { pager: GlassPager } = setup({ initial: 2 })
        expect(pager.state()).toMatchObject({ position: 2, glass: 0, target: 2, settled: true })
    })

    it('jump stands on a page at once, mid-glide too, with no glass', () => {
        const t = setup()
        t.pager.key(1)
        t.run(100)
        t.pager.jump(3)
        expect(t.pager.state()).toMatchObject({ position: 3, glass: 0, target: 3, settled: true })
        expect(t.run(500).position).toBe(3)
    })
})
