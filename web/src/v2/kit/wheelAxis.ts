/**
 * Axis lock for trackpad wheel streams on 一问一页.
 *
 * A two-finger scroll is a stream of wheel events. A vertical scroll often has small sideways parts (a few px
 * of deltaX, and in the inertia tail deltaY can reach 0 before deltaX does). Judged one event at a time, those
 * events looked like a sideways swipe: the pager started a page drag and the glass layer showed over the page.
 *
 * So the lock judges the whole stream: it adds up |deltaX| and |deltaY| until one axis has travelled
 * DECIDE_PX, then keeps that axis until the wheel is quiet for QUIET_MS. Only a stream locked sideways moves the
 * pages; its first events (held while undecided) are let through at once when it locks, so no travel is lost.
 * A sideways drift under DECIDE_PX never moves the pages.
 */

/** No wheel event for this long: the next event starts a new stream. */
export const WHEEL_AXIS_QUIET_MS = 140
/** Travel (px) on one axis before the stream is judged. */
export const WHEEL_AXIS_DECIDE_PX = 12
/** Sideways only when the sideways travel beats the vertical travel by this much. */
export const WHEEL_AXIS_RATIO = 1.5

export type WheelAxis = 'x' | 'y' | null

export type WheelStep = {
    /** Axis of the stream: null while undecided. */
    axis: WheelAxis
    /** Sideways events to feed to the pager now (the held ones when the stream just locked sideways). */
    release: Array<{ dx: number; t: number }>
}

export type WheelAxisLock = {
    /** One wheel event; `t` in ms (event.timeStamp or performance.now()). */
    feed: (dx: number, dy: number, t: number) => WheelStep
    /** Axis of the current stream (null when undecided or quiet). */
    axis: (t: number) => WheelAxis
    reset: () => void
}

export function createWheelAxisLock(): WheelAxisLock {
    let axis: WheelAxis = null
    let sumX = 0
    let sumY = 0
    let lastT = -Infinity
    let held: Array<{ dx: number; t: number }> = []

    const reset = () => {
        axis = null
        sumX = 0
        sumY = 0
        held = []
        lastT = -Infinity
    }

    return {
        feed(dx, dy, t) {
            if (!(t - lastT < WHEEL_AXIS_QUIET_MS)) reset()
            lastT = Math.max(lastT, t)
            if (axis === 'y') return { axis, release: [] }
            if (axis === 'x') return { axis, release: dx === 0 ? [] : [{ dx, t }] }
            sumX += Math.abs(dx)
            sumY += Math.abs(dy)
            if (dx !== 0) held.push({ dx, t })
            if (Math.max(sumX, sumY) < WHEEL_AXIS_DECIDE_PX) return { axis: null, release: [] }
            axis = sumX > sumY * WHEEL_AXIS_RATIO ? 'x' : 'y'
            const release = axis === 'x' ? held : []
            held = []
            return { axis, release }
        },
        axis: (t) => (t - lastT < WHEEL_AXIS_QUIET_MS ? axis : null),
        reset,
    }
}
