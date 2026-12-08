/**
 * Drag that does not come from the pager's own touch handling: a trackpad's two-finger swipe, and
 * swipes the report frame forwards (a frame swallows its pointer events). It moves the pages 1:1
 * while it lasts, then flips or springs back like a finger release.
 */

/** Share of the page width a drag must cover to flip on release (capped in px). */
const FLIP_RATIO = 0.3
const FLIP_MAX_PX = 140
/** A quick flick flips even when short. */
const FLIP_VELOCITY = 450 // px/s
const MIN_FLICK_PX = 24
/** Moving back toward the start this fast cancels the flip. */
const CANCEL_VELOCITY = 300 // px/s
/** Release velocity is measured over this much recent travel. */
const VELOCITY_WINDOW_MS = 50
/** Past the first / last page the drag meets resistance (the closer to the page width, the stiffer). */
const RUBBER = 0.55

/**
 * The glide after a release. The curve leaves at GLIDE_SLOPE times its average speed, so the glide is
 * stretched until it leaves at about the finger's speed: no jump at release, no slow crawl either.
 */
/** Nearly decelerate-only: it leaves at 1.52x its average speed, is never faster than 1.55x, and lands flat. */
export const GLIDE_EASE = 'cubic-bezier(0.33, 0.5, 0.6, 1)'
const GLIDE_SLOPE = 1.55
const GLIDE_MIN_MS = 280
const GLIDE_MAX_MS = 640
/** A release slower than this glides as if it were this fast (a slow drag still settles briskly). */
const GLIDE_FLOOR_VELOCITY = 900 // px/s

export function glideMs(remainingPx: number, velocity: number): number {
    const speed = Math.max(Math.abs(velocity), GLIDE_FLOOR_VELOCITY) / 1000 // px/ms
    const ms = (GLIDE_SLOPE * Math.abs(remainingPx)) / speed
    return Math.round(Math.min(GLIDE_MAX_MS, Math.max(GLIDE_MIN_MS, ms)))
}

export function rubberBand(overshoot: number, width: number): number {
    const sign = overshoot < 0 ? -1 : 1
    const d = Math.abs(overshoot)
    return sign * (d * RUBBER * width) / (width + RUBBER * d)
}

/**
 * Which way to go on release. `dx` > 0 drags the content right (toward the previous page);
 * returns -1 (previous), 1 (next) or 0 (stay).
 */
export function decideFlip(dx: number, velocity: number, width: number): -1 | 0 | 1 {
    if (dx === 0) return 0
    // Flung back against the drag: the reader changed their mind.
    if (velocity * dx < 0 && Math.abs(velocity) >= CANCEL_VELOCITY) return 0
    const far = Math.abs(dx) >= Math.min(width * FLIP_RATIO, FLIP_MAX_PX)
    const quick = Math.abs(velocity) >= FLIP_VELOCITY && Math.abs(dx) >= MIN_FLICK_PX
    if (!far && !quick) return 0
    return dx > 0 ? -1 : 1
}

export type DragTarget = {
    /** Current translate of the page strip (0 at the first page, negative after). */
    getTranslate: () => number
    setTranslate: (x: number) => void
    /** Translate range: max is 0 (first page), min is the last page. */
    minTranslate: () => number
    maxTranslate: () => number
    width: () => number
}

/**
 * One drag at a time; `move` takes a delta in px (positive moves the content right). `onRelease` gets the
 * direction and the release velocity in px/s, for the glide.
 */
export function createDragDriver(target: DragTarget, onRelease: (direction: -1 | 0 | 1, velocity: number) => void) {
    // Velocity comes from the travel over the last VELOCITY_WINDOW_MS, not from two neighbouring events:
    // browsers deliver wheel events in bursts, and a burst would read as a huge speed.
    let drag: { base: number; dx: number; t: number; samples: Array<{ t: number; dx: number }> } | null = null
    const velocityOf = (d: NonNullable<typeof drag>, now: number): number => {
        const recent = d.samples.filter((s) => now - s.t <= VELOCITY_WINDOW_MS)
        const first = recent[0]
        if (!first) return 0
        const span = Math.max(16, now - first.t)
        return ((d.dx - first.dx) / span) * 1000
    }
    const place = () => {
        if (!drag) return
        const raw = drag.base + drag.dx
        const max = target.maxTranslate()
        const min = target.minTranslate()
        const x = raw > max ? max + rubberBand(raw - max, target.width()) : raw < min ? min + rubberBand(raw - min, target.width()) : raw
        target.setTranslate(x)
    }
    return {
        active: () => drag !== null,
        /**
         * What a release now would do. A trackpad cannot tell when the fingers lift (its inertia keeps
         * sending events), so the wheel path commits as soon as this says flip.
         */
        decision(): -1 | 0 | 1 {
            return drag ? decideFlip(drag.dx, velocityOf(drag, performance.now()), target.width()) : 0
        },
        begin() {
            const now = performance.now()
            drag = { base: target.getTranslate(), dx: 0, t: now, samples: [{ t: now, dx: 0 }] }
        },
        move(delta: number) {
            if (!drag) this.begin()
            const d = drag!
            const now = performance.now()
            d.samples.push({ t: d.t, dx: d.dx })
            if (d.samples.length > 12) d.samples.shift()
            d.t = now
            d.dx += delta
            place()
        },
        end() {
            if (!drag) return
            // A pause before release means no flick.
            const now = performance.now()
            const velocity = now - drag.t > 100 ? 0 : velocityOf(drag, now)
            const direction = decideFlip(drag.dx, velocity, target.width())
            drag = null
            onRelease(direction, velocity)
        },
        cancel() {
            drag = null
        }
    }
}
