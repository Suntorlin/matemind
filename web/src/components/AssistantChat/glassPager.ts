/**
 * Gesture engine of the liquid-glass page flip (一问一页), ported from the WebGL prototype (B).
 * Pure: no DOM, no React, no timers. The caller feeds it input events and animation frames (`tick`),
 * and reads `position` (fractional page: 0, 1, 2 …) and `glass` (0–1 strength of the glass edge).
 *
 * Rules kept from the prototype:
 * 1. Trackpad: the swipe flips the moment it is far or fast enough; the inertia that follows only extends
 *    a quiet window (it never cancels the glide nor flips again). One swipe flips one page. A new swipe
 *    needs a quiet gap (WHEEL_COOLDOWN_MS without events) or, once the stream has slowed to half its
 *    peak, 3 events that each beat all of the 3 before them and add up to 1.8x their travel. One
 *    jittered or merged inertia event never counts.
 *    Times are the events' own time stamps (event.timeStamp), so a busy main thread that delivers a
 *    burst late is not read as lifted fingers; a lift that a late burst proves wrong is taken back.
 * 2. Velocity is travel over time across a short window of events, not the size of one event.
 * 3. The glide follows cubic-bezier(0.33, 0.5, 0.6, 1) (Newton-Raphson); its time comes from the distance
 *    left and the release speed, 220–520 ms; a key or a button uses a fixed time.
 * 4. A new swipe during a glide moves from where the page is now; it decides relative to the glide's
 *    target page; repeated ← → add up.
 * 5. Glass fades out within 12% of a whole page; after the page stops, glass reaches 0 within 200 ms.
 * 6. A press that never became a drag lets the glide finish; idle off a whole page glides to the
 *    nearest one: the page never rests between two pages.
 */

export type GlassPagerOptions = {
    /** Number of pages (≥ 1). */
    count: number
    /** Page width in px. */
    width: number
    /** Clock in ms (performance.now in the browser, a fake clock in tests). */
    now?: () => number
    /** prefers-reduced-motion: shorter glides, glass at 0.2x. */
    reducedMotion?: boolean
    /** Start page. */
    initial?: number
}

export type GlassPagerState = {
    /** Fractional page; past the ends during a rubber-band drag. */
    position: number
    /** Glass strength 0–1, already faded near whole pages. Feed it to the shader as is. */
    glass: number
    /** Direction of motion for the shader: -1 toward the next page, 1 toward the previous one (smoothed). */
    dir: number
    /** Page the pager is heading to (or resting on). */
    target: number
    /** A finger, mouse or trackpad is moving the page. */
    dragging: boolean
    /** At rest on a whole page with no glass: the caller may show the real DOM and stop the frame loop. */
    settled: boolean
}

export type PointerSource = 'touch' | 'mouse'
/** Result of a pointer move: `pending` (under the 8 px axis lock), `horizontal` (the pager owns it, call
 * preventDefault), `vertical` (the gesture was released to the page's own scroll), `none` (no gesture). */
export type MoveResult = 'pending' | 'horizontal' | 'vertical' | 'none'

export type GlassPager = {
    /** Returns false when the press is ignored (a touch on the left 20 px belongs to the system back gesture). */
    pointerDown: (x: number, y: number, source?: PointerSource) => boolean
    pointerMove: (x: number, y: number) => MoveResult
    pointerUp: () => void
    touchStart: (x: number, y: number) => boolean
    touchMove: (x: number, y: number) => MoveResult
    touchEnd: () => void
    /**
     * Trackpad horizontal wheel delta (deltaX > 0 goes to the next page). `timeStamp`: the event's
     * time (event.timeStamp, same clock as `now`); left out, the time of the call is used.
     */
    wheel: (deltaX: number, timeStamp?: number) => void
    /** ← (-1) or → (1), and the prev / next buttons. */
    key: (delta: -1 | 1) => void
    /** Glide to a page (dots, links). */
    goTo: (index: number) => void
    /** Stand on a page at once, no glide and no glass (the turn list, older turns loaded in front). */
    jump: (index: number) => void
    /** Advance the animation to `t` (default: the clock). Call once per frame while not settled. */
    tick: (t?: number) => GlassPagerState
    state: () => GlassPagerState
    setWidth: (width: number) => void
    setCount: (count: number) => void
    setReducedMotion: (reduced: boolean) => void
}

/* ---------------------------------------------------------------- constants */

export const GLIDE_EASE = 'cubic-bezier(0.33, 0.5, 0.6, 1)'
export const GLIDE_MIN_MS = 220
export const GLIDE_MAX_MS = 520
/** A key or a button has no swipe speed to match: a fixed, brisk flip. */
export const KEY_GLIDE_MS = 340
export const REDUCED_GLIDE_MS = 180
/** The curve leaves at ~1.52x its average speed, so the time is 1.55 x distance / speed. */
const GLIDE_SLOPE = 1.55
const GLIDE_FLOOR_VELOCITY = 1500 // px/s (user: flips should be quicker)
/** Glass decay after the page stops (≤ 200 ms). */
export const GLASS_DECAY_MS = 180
/** Glass fades out within this share of a page from a whole page. */
export const EDGE_FADE = 0.12
const REDUCED_GLASS = 0.2

/** Touch / mouse. */
export const AXIS_LOCK_PX = 8
export const EDGE_RESERVE_PX = 20
export const FLIP_RATIO = 0.3
export const FLIP_MAX_PX = 140
export const FLIP_VELOCITY = 420 // px/s
export const MIN_FLICK_PX = 20
const CANCEL_VELOCITY = 300 // px/s
const VELOCITY_WINDOW_MS = 90

/** Trackpad. */
export const WHEEL_FLIP_RATIO = 0.22
export const WHEEL_FLIP_MAX_PX = 110
export const WHEEL_FLICK_VELOCITY = 340 // px/s
export const WHEEL_MIN_FLICK_PX = 22
/** No wheel event for this long: the fingers lifted. */
export const WHEEL_IDLE_MS = 105
/** Quiet window after a flip; each inertia event extends it. */
export const WHEEL_COOLDOWN_MS = 160
const WHEEL_IDLE_COOLDOWN_MS = 260
/**
 * A new swipe during the quiet window. Inertia slows down; fingers that swipe again speed up. So compare the
 * latest IMPULSE_SPAN events with the IMPULSE_SPAN before them: a new swipe when the latest ones all go the
 * same way, each is bigger than every one before them, together they are NEW_IMPULSE_RATIO x the travel of
 * the ones before, and the latest is over NEW_IMPULSE_MIN px. Only after the travel of 3 events in a row
 * fell to IMPULSE_ARM_RATIO of its peak, or one event fell to IMPULSE_DROP_RATIO of the peak's mean (a
 * swipe that is still speeding up is the same swipe).
 * Sizes are per 16 ms (an event 32 ms after the last counts half), so an event that Chrome merged from two
 * frames is not a jump. macOS inertia jitters ±30%: one big event is noise; three that all beat the three
 * before, by 1.8x in sum, are fingers.
 */
const IMPULSE_SPAN = 3
/** Event sizes are compared per frame of this length. */
const FRAME_MS = 16
const NEW_IMPULSE_RATIO = 1.8
const NEW_IMPULSE_MIN = 14
const IMPULSE_ARM_RATIO = 0.5
const IMPULSE_DROP_RATIO = 0.35

const RUBBER = 0.55
const EPS = 0.0005

/* ---------------------------------------------------------------- pure helpers */

export function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v
}

/** cubic-bezier solved with Newton-Raphson on x, then sampled on y. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (u: number) => number {
    const cx = 3 * x1
    const bx = 3 * (x2 - x1) - cx
    const ax = 1 - cx - bx
    const cy = 3 * y1
    const by = 3 * (y2 - y1) - cy
    const ay = 1 - cy - by
    const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t
    const sampleY = (t: number) => ((ay * t + by) * t + cy) * t
    const sampleDX = (t: number) => (3 * ax * t + 2 * bx) * t + cx
    return (u: number) => {
        if (u <= 0) return 0
        if (u >= 1) return 1
        let t = u
        for (let i = 0; i < 8; i++) {
            const err = sampleX(t) - u
            if (Math.abs(err) < 1e-6) break
            const d = sampleDX(t)
            if (Math.abs(d) < 1e-6) break
            t -= err / d
        }
        return sampleY(clamp(t, 0, 1))
    }
}

export const easeGlide = cubicBezier(0.33, 0.5, 0.6, 1)

/** Glide time from the distance left (px) and the release speed (px/s). */
export function glideMs(remainingPx: number, velocityPx: number): number {
    const speed = Math.max(Math.abs(velocityPx), GLIDE_FLOOR_VELOCITY) / 1000
    const ms = (GLIDE_SLOPE * Math.max(1, Math.abs(remainingPx))) / speed
    return Math.round(clamp(ms, GLIDE_MIN_MS, GLIDE_MAX_MS))
}

export function rubberBand(overshoot: number, width: number): number {
    const sign = overshoot < 0 ? -1 : 1
    const d = Math.abs(overshoot)
    return (sign * (d * RUBBER * width)) / (width + RUBBER * d)
}

/** 0 on a whole page, 1 from 12% of a page away (smoothstep). */
export function edgeFade(position: number, count: number): number {
    if (position < 0 || position > count - 1) return 1
    const t = position - Math.floor(position)
    const f = clamp(Math.min(t, 1 - t) / EDGE_FADE, 0, 1)
    return f * f * (3 - 2 * f)
}

type Sample = { x: number; t: number }

function pushSample(samples: Sample[], x: number, t: number): void {
    samples.push({ x, t })
    const cutoff = t - VELOCITY_WINDOW_MS
    while (samples.length > 2 && samples[0].t < cutoff) samples.shift()
}

/** Travel over time across the window (px/s): a burst of wheel events in one frame does not inflate it. */
export function velocityOf(samples: Sample[]): number {
    if (samples.length < 2) return 0
    const a = samples[0]
    const b = samples[samples.length - 1]
    const dt = (b.t - a.t) / 1000
    if (dt < 0.004) return 0
    return (b.x - a.x) / dt
}

/**
 * Touch / mouse release. `dx` > 0 dragged the content right (toward the previous page).
 * Returns -1 (previous), 1 (next) or 0 (stay).
 */
export function decideFlip(dx: number, velocity: number, width: number): -1 | 0 | 1 {
    if (dx === 0) return 0
    if (velocity * dx < 0 && Math.abs(velocity) >= CANCEL_VELOCITY) return 0
    const far = Math.abs(dx) >= Math.min(width * FLIP_RATIO, FLIP_MAX_PX)
    const quick = Math.abs(velocity) >= FLIP_VELOCITY && Math.abs(dx) >= MIN_FLICK_PX
    if (!far && !quick) return 0
    return dx > 0 ? -1 : 1
}

/* ---------------------------------------------------------------- state machine */

type Glide = { from: number; to: number; start: number; duration: number; prevPos: number; prevT: number }
type Decay = { from: number; start: number }
type Drag = {
    source: PointerSource
    startX: number
    startY: number
    startPos: number
    baseIndex: number
    locked: boolean
    lastX: number
    lastT: number
    samples: Sample[]
}
type WheelGesture = {
    active: boolean
    startPos: number
    baseIndex: number
    travel: number
    /** Time stamp of the latest event (any event, in a gesture or in the quiet window). */
    lastT: number
    cooldownUntil: number
    samples: Sample[]
    /** The latest events, newest last (at most 2 x IMPULSE_SPAN). */
    recent: Array<{ dx: number; t: number; size: number }>
    /** Largest travel of IMPULSE_SPAN events in a row since the gesture began, and whether the stream has since fallen to half of it. */
    peak: number
    armed: boolean
    /** The last lift that sprang back: taken back when a later event proves the fingers never lifted. */
    lifted: { startPos: number; baseIndex: number; travel: number; samples: Sample[] } | null
}

export function createGlassPager(options: GlassPagerOptions): GlassPager {
    const clock = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
    let count = Math.max(1, Math.floor(options.count))
    let width = Math.max(1, options.width)
    let reduced = options.reducedMotion ?? false

    let pos = clamp(Math.round(options.initial ?? 0), 0, count - 1)
    let target = pos
    let glass = 0 // raw, before the edge fade
    let dir = -1
    let dragging = false
    let lastMotion = 0
    let lastFrame = clock()
    let glide: Glide | null = null
    let decay: Decay | null = null
    let drag: Drag | null = null
    const wheel: WheelGesture = {
        active: false, startPos: 0, baseIndex: 0, travel: 0, lastT: 0, cooldownUntil: 0, samples: [],
        recent: [], peak: 0, armed: true, lifted: null,
    }

    const maxIdx = () => count - 1
    const nearest = (p: number) => clamp(Math.round(p), 0, maxIdx())
    const glideBase = () => (glide ? target : nearest(pos))

    function placeWithRubber(raw: number): void {
        if (raw < 0) pos = -rubberBand(-raw * width, width) / width
        else if (raw > maxIdx()) pos = maxIdx() + rubberBand((raw - maxIdx()) * width, width) / width
        else pos = raw
    }

    function startDecay(t: number): void {
        if (glass <= EPS) {
            glass = 0
            decay = null
            return
        }
        decay = { from: glass, start: t }
    }

    /**
     * `velocityPages` > 0 moves toward higher pages. `gesture` is true for a release (the glide matches
     * its speed); false for a key, a button or a programmatic move (fixed time, a small glass pulse).
     */
    function animateTo(index: number, velocityPages: number, t: number, gesture = false): void {
        const to = nearest(index)
        target = to
        const rem = to - pos
        if (Math.abs(rem) < EPS) {
            pos = to
            glide = null
            startDecay(t)
            return
        }
        let duration: number
        if (reduced) duration = REDUCED_GLIDE_MS
        else if (!gesture) duration = KEY_GLIDE_MS
        else duration = glideMs(rem * width, velocityPages * width)
        decay = null
        dir = rem > 0 ? -1 : 1
        glide = { from: pos, to, start: t, duration, prevPos: pos, prevT: t }
        if (!gesture) glass = Math.max(glass, reduced ? 0.12 : 0.36)
    }

    function feedGlass(speedPx: number, scale: number, floor: number, rate: number, signedDir: number, t: number): void {
        const n = clamp(speedPx / scale, 0, 1)
        const goal = reduced ? n * REDUCED_GLASS : clamp(floor + n * (1 - floor), floor, 1)
        glass += (goal - glass) * rate
        if (signedDir !== 0) dir += (signedDir - dir) * 0.35
        lastMotion = t
    }

    /* ---- touch / mouse */

    function pointerDown(x: number, y: number, source: PointerSource = 'touch'): boolean {
        if (source === 'touch' && x <= EDGE_RESERVE_PX) return false
        const t = clock()
        wheel.lifted = null
        // A drag during a glide decides relative to the glide's target page (rule 4), like the trackpad.
        const baseIndex = glideBase()
        // A press stops the glide where it is; release finishes it if no drag happens (rule 6).
        if (glide) {
            pos = currentGlidePos(t)
            glide = null
        }
        decay = null
        drag = {
            source,
            startX: x,
            startY: y,
            startPos: pos,
            baseIndex,
            locked: source === 'mouse',
            lastX: x,
            lastT: t,
            samples: [{ x, t }],
        }
        if (drag.locked) dragging = true
        return true
    }

    function pointerMove(x: number, y: number): MoveResult {
        if (!drag) return 'none'
        const t = clock()
        if (!drag.locked) {
            const dx = x - drag.startX
            const dy = y - drag.startY
            if (Math.hypot(dx, dy) < AXIS_LOCK_PX) return 'pending'
            if (Math.abs(dx) > Math.abs(dy) * 1.12) {
                drag.locked = true
                drag.startX = x
                drag.startPos = pos
                drag.samples = [{ x, t }]
                drag.lastX = x
                drag.lastT = t
                dragging = true
            } else {
                // Vertical: hand it to the page's scroll. If it stopped a glide, finish that glide.
                drag = null
                if (Math.abs(pos - Math.round(pos)) > EPS) animateTo(target, 0, t)
                return 'vertical'
            }
        }
        placeWithRubber(drag.startPos - (x - drag.startX) / width)
        pushSample(drag.samples, x, t)
        const dt = Math.max(0.004, (t - drag.lastT) / 1000)
        const inst = (x - drag.lastX) / dt
        drag.lastX = x
        drag.lastT = t
        feedGlass(Math.abs(inst), 1350, 0.18, 0.45, Math.abs(inst) > 15 ? (inst < 0 ? -1 : 1) : 0, t)
        return 'horizontal'
    }

    function pointerUp(): void {
        if (!drag) return
        const ctx = drag
        drag = null
        dragging = false
        const t = clock()
        if (!ctx.locked) {
            if (Math.abs(pos - Math.round(pos)) > EPS) animateTo(target, 0, t)
            return
        }
        const vx = velocityOf(ctx.samples)
        const dx = ctx.lastX - ctx.startX
        let to: number
        if (pos < 0) to = 0
        else if (pos > maxIdx()) to = maxIdx()
        else {
            const flip = decideFlip(dx, vx, width)
            to = flip !== 0 ? clamp(ctx.baseIndex + flip, 0, maxIdx()) : nearest(pos)
            // Flung back against the drag: back to where it started.
            if (vx * dx < 0 && Math.abs(vx) >= CANCEL_VELOCITY) to = ctx.baseIndex
        }
        animateTo(to, -vx / width, t, true)
    }

    /* ---- trackpad */

    function endWheel(): void {
        wheel.active = false
        dragging = false
    }

    /** The event's time stamp when it is usable (same clock, not in the future); else the time of the call. */
    function eventTime(timeStamp: number | undefined): number {
        const now = clock()
        if (timeStamp === undefined || !Number.isFinite(timeStamp) || timeStamp <= 0 || timeStamp > now + 1) return now
        // Never earlier than the event before it: the gesture's own time only moves forward.
        return Math.max(timeStamp, wheel.lastT)
    }

    /** Remember an event for the new-swipe test. */
    function noteEvent(dx: number, t: number): void {
        // Size per 16 ms frame: a merged event (two frames, 32 ms after the last one) counts as one frame's worth.
        const prev = wheel.recent[wheel.recent.length - 1]
        const gap = prev ? clamp(t - prev.t, FRAME_MS, 4 * FRAME_MS) : FRAME_MS
        const size = (Math.abs(dx) * FRAME_MS) / gap
        wheel.recent.push({ dx, t, size })
        if (wheel.recent.length > 2 * IMPULSE_SPAN) wheel.recent.shift()
        // Travel of the latest IMPULSE_SPAN events: one merged frame does not make a peak or a slowdown.
        let level = 0
        for (const e of wheel.recent.slice(-IMPULSE_SPAN)) level += e.size
        if (level > wheel.peak) wheel.peak = level
        else if (level <= wheel.peak * IMPULSE_ARM_RATIO) wheel.armed = true
        // One sharp drop (fingers that stopped): further below the mean than ±30% jitter can reach.
        else if (size <= (wheel.peak / IMPULSE_SPAN) * IMPULSE_DROP_RATIO) wheel.armed = true
    }

    /** The latest events speed up against the ones before them (see NEW_IMPULSE_RATIO). */
    function isNewImpulse(): boolean {
        const r = wheel.recent
        if (!wheel.armed || r.length < 2 * IMPULSE_SPAN) return false
        const before = r.slice(0, IMPULSE_SPAN).map((e) => e.size)
        const latest = r.slice(IMPULSE_SPAN)
        const sign = Math.sign(latest[0].dx)
        if (latest.some((e) => Math.sign(e.dx) !== sign)) return false
        const sizes = latest.map((e) => e.size)
        const sum = (v: number[]) => v.reduce((a, b) => a + b, 0)
        return Math.min(...sizes) > Math.max(...before)
            && sum(sizes) >= NEW_IMPULSE_RATIO * sum(before)
            && Math.abs(latest[latest.length - 1].dx) > NEW_IMPULSE_MIN
    }

    function wheelInput(deltaX: number, timeStamp?: number): void {
        if (deltaX === 0) return
        const t = eventTime(timeStamp)
        const gap = t - wheel.lastT

        // A lift that sprang back, then events that follow the last one closely in event time: the fingers
        // never lifted (the main thread was busy and delivered them late). Take the lift back.
        const lifted = wheel.lifted
        wheel.lifted = null
        if (!wheel.active && lifted && gap >= 0 && gap < WHEEL_IDLE_MS) {
            if (glide) pos = currentGlidePos(t)
            glide = null
            decay = null
            wheel.active = true
            wheel.startPos = lifted.startPos
            wheel.baseIndex = lifted.baseIndex
            wheel.travel = lifted.travel
            wheel.samples = lifted.samples
            wheel.cooldownUntil = 0
            dragging = true
            noteEvent(deltaX, t)
            applyWheel(deltaX, t)
            return
        }

        noteEvent(deltaX, t)
        if (!wheel.active && t < wheel.cooldownUntil) {
            if (!isNewImpulse()) {
                // Inertia (or noise): it only extends the quiet window.
                wheel.lastT = t
                wheel.cooldownUntil = t + WHEEL_COOLDOWN_MS
                return
            }
            // A new swipe: it started with the first of the latest events.
            const events = wheel.recent.slice(IMPULSE_SPAN)
            wheel.recent = []
            wheel.cooldownUntil = 0
            for (const e of events) {
                if (!wheel.active && e.t < wheel.cooldownUntil) {
                    // It flipped before the last of them: the rest belong to the same swipe.
                    wheel.cooldownUntil = e.t + WHEEL_COOLDOWN_MS
                    continue
                }
                applyWheel(e.dx, e.t)
            }
            for (const e of events) noteEvent(e.dx, e.t)
            return
        }
        applyWheel(deltaX, t)
    }

    /** An event that moves the page: starts a gesture when none is on, and flips once it is far or fast enough. */
    function applyWheel(deltaX: number, t: number): void {
        const absDx = Math.abs(deltaX)
        if (!wheel.active) {
            if (glide) pos = currentGlidePos(t)
            wheel.active = true
            wheel.startPos = pos
            wheel.baseIndex = glideBase()
            wheel.travel = 0
            wheel.samples = []
            wheel.lastT = t
            wheel.peak = 0
            glide = null
            decay = null
            dragging = true
        }
        wheel.travel -= deltaX
        placeWithRubber(wheel.startPos - wheel.travel / width)
        pushSample(wheel.samples, wheel.travel, t)
        const dt = Math.max(0.008, (t - wheel.lastT) / 1000)
        wheel.lastT = t
        feedGlass(absDx / dt, 1400, 0.22, 0.42, absDx > 1 ? (deltaX > 0 ? -1 : 1) : 0, t)

        const v = velocityOf(wheel.samples)
        const travel = wheel.travel
        const far = Math.abs(travel) >= Math.min(width * WHEEL_FLIP_RATIO, WHEEL_FLIP_MAX_PX)
        const flicked = Math.abs(v) >= WHEEL_FLICK_VELOCITY && Math.abs(travel) >= WHEEL_MIN_FLICK_PX && v * travel > 0
        if (far || flicked) {
            endWheel()
            wheel.cooldownUntil = t + WHEEL_COOLDOWN_MS
            // The swipe goes on (fingers, then inertia): no new swipe until it has slowed down.
            wheel.armed = false
            animateTo(clamp(wheel.baseIndex + (travel < 0 ? 1 : -1), 0, maxIdx()), -v / width, t, true)
        }
    }

    /** The fingers lifted without reaching a threshold (no event for WHEEL_IDLE_MS). */
    function wheelIdle(t: number): void {
        endWheel()
        const v = velocityOf(wheel.samples)
        const travel = wheel.travel
        let to = wheel.baseIndex
        const far = Math.abs(travel) >= Math.min(width * WHEEL_FLIP_RATIO, WHEEL_FLIP_MAX_PX)
        const quick = Math.abs(v) >= WHEEL_FLICK_VELOCITY && Math.abs(travel) >= WHEEL_MIN_FLICK_PX
        if (far || quick) to = clamp(wheel.baseIndex + (travel < 0 ? 1 : -1), 0, maxIdx())
        wheel.cooldownUntil = t + WHEEL_IDLE_COOLDOWN_MS
        wheel.armed = true
        // Sprang back: keep the gesture, in case late events show the fingers were still moving.
        wheel.lifted = to === wheel.baseIndex
            ? { startPos: wheel.startPos, baseIndex: wheel.baseIndex, travel, samples: wheel.samples }
            : null
        animateTo(to, -v / width, t, true)
    }

    /* ---- keys, goTo */

    function key(delta: -1 | 1): void {
        const t = clock()
        if (drag || wheel.active) return
        wheel.lifted = null
        if (glide) pos = currentGlidePos(t)
        animateTo(clamp(glideBase() + delta, 0, maxIdx()), 0, t)
    }

    function goTo(index: number): void {
        const t = clock()
        if (drag) return
        wheel.lifted = null
        if (wheel.active) endWheel()
        if (glide) pos = currentGlidePos(t)
        animateTo(index, 0, t)
    }

    function jump(index: number): void {
        drag = null
        wheel.lifted = null
        if (wheel.active) endWheel()
        dragging = false
        glide = null
        decay = null
        glass = 0
        pos = nearest(index)
        target = pos
    }

    /* ---- frame */

    function currentGlidePos(t: number): number {
        if (!glide) return pos
        const u = clamp((t - glide.start) / glide.duration, 0, 1)
        return glide.from + (glide.to - glide.from) * easeGlide(u)
    }

    function tick(at?: number): GlassPagerState {
        const t = at ?? clock()
        const dt = clamp((t - lastFrame) / 1000, 0.001, 0.05)
        lastFrame = t

        if (wheel.active && t - wheel.lastT >= WHEEL_IDLE_MS) wheelIdle(t)

        if (glide) {
            const g = glide
            const u = clamp((t - g.start) / g.duration, 0, 1)
            const next = g.from + (g.to - g.from) * easeGlide(u)
            const speed = Math.abs(next - g.prevPos) / Math.max(0.004, (t - g.prevT) / 1000)
            g.prevPos = next
            g.prevT = t
            pos = next
            const tail = u > 0.78 ? clamp((1 - u) / 0.22, 0, 1) : 1
            const goal = (reduced ? 0.15 : 1) * clamp(speed / 2.2, 0, 1) * tail
            glass += (goal - glass) * 0.32
            if (u >= 1) {
                pos = g.to
                glide = null
                startDecay(t)
            }
        } else if (dragging) {
            if (t - lastMotion > 90) {
                const hold = reduced ? 0.05 : 0.12
                glass += (hold - glass) * Math.min(1, dt * 8)
            }
        } else if (decay) {
            const du = clamp((t - decay.start) / GLASS_DECAY_MS, 0, 1)
            glass = decay.from * Math.pow(1 - du, 3)
            if (du >= 1 || glass < EPS) {
                glass = 0
                decay = null
            }
        } else if (glass > 0) {
            startDecay(t)
        }

        // Never rest between two pages (rule 6).
        if (!dragging && !drag && !glide && Math.abs(pos - Math.round(pos)) > EPS) animateTo(nearest(pos), 0, t)
        // A press that stopped a glide within EPS of a page: stand on the page itself.
        else if (!dragging && !drag && !glide && pos >= 0 && pos <= maxIdx() && pos !== Math.round(pos)) pos = Math.round(pos)

        return state()
    }

    function state(): GlassPagerState {
        const shown = clamp(glass, 0, 1) * edgeFade(pos, count)
        return {
            position: pos,
            glass: shown,
            dir,
            target,
            dragging,
            settled: !dragging && !drag && !glide && !decay && glass === 0 && Math.abs(pos - Math.round(pos)) <= EPS,
        }
    }

    return {
        pointerDown,
        pointerMove,
        pointerUp,
        touchStart: (x, y) => pointerDown(x, y, 'touch'),
        touchMove: pointerMove,
        touchEnd: pointerUp,
        wheel: wheelInput,
        key,
        goTo,
        jump,
        tick,
        state,
        setWidth: (w) => {
            width = Math.max(1, w)
        },
        setCount: (c) => {
            count = Math.max(1, Math.floor(c))
            target = clamp(target, 0, count - 1)
            if (pos > count - 1 && !dragging) animateTo(count - 1, 0, clock())
        },
        setReducedMotion: (r) => {
            reduced = r
        },
    }
}
