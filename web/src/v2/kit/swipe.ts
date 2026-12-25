import { useEffect, useRef, type RefObject } from 'react'
import { createWheelAxisLock } from './wheelAxis'

/** How far a swipe goes before the page turns, and how long the wheel is quiet before the next swipe counts. */
const TURN = 80, QUIET = 140, EDGE = 24
/** Something under the pointer that scrolls sideways itself (a wide table, code) keeps the swipe. */
function ownScroll(from: EventTarget | null, box: HTMLElement, dx: number): boolean {
    for (let e = from as HTMLElement | null; e && e !== box; e = e.parentElement) {
        const room = e.scrollWidth - e.clientWidth
        if (room > 1 && /auto|scroll/.test(getComputedStyle(e).overflowX) && (dx > 0 ? e.scrollLeft < room - 1 : e.scrollLeft > 1)) return true
    }
    return false
}

/**
 * One whole swipe belongs to one thing. A swipe that starts on something that can still scroll sideways keeps scrolling
 * that, also when it reaches its end and while the wheel runs out: the page turns with the next swipe only.
 * feed: one wheel event; owns = is there something under it that scrolls that way. True = the page leaves it alone.
 */
export function createScrollOwner() {
    let last = -Infinity, owned: boolean | null = null, start = 0, peak = 0, low = Infinity
    return (dx: number, dy: number, t: number, owns: () => boolean): boolean => {
        const now = Math.abs(dx)
        if (t - last > QUIET) { owned = null; peak = 0; low = Infinity }
        last = t
        // The wheel was running out, and now there is a clear push again: a new swipe.
        if (owned !== null && t - start > 220 && low < peak / 3 && now > 24 && now > low * 2) { owned = null; peak = 0; low = Infinity }
        if (owned === null) {
            if (now <= Math.abs(dy)) return false
            owned = owns(); start = t
        }
        if (now > peak) { peak = now; low = now } else low = Math.min(low, now)
        return owned
    }
}

/**
 * Turns pages sideways: two fingers on a trackpad, one finger on a phone. The page follows the finger a little, so the
 * user sees that it listens; one swipe turns one page. turn(1) = the next page, turn(-1) = the one before; false = there
 * is none that way, and the page springs back. The page itself is the element with .m-turn inside the box.
 */
export function useSwipe(box: RefObject<HTMLElement | null>, turn: (by: 1 | -1) => boolean) {
    const go = useRef(turn)
    go.current = turn
    useEffect(() => {
        const el = box.current
        if (!el) return
        const lock = createWheelAxisLock(), owner = createScrollOwner()
        let sum = 0, done = false, low = Infinity, turned = 0, timer: ReturnType<typeof setTimeout> | undefined
        const drag = (x: number) => { const p = el.querySelector<HTMLElement>('.m-turn'); if (p) { p.style.transition = x ? 'none' : ''; p.style.transform = x ? `translateX(${Math.max(-64, Math.min(64, x))}px)` : '' } }
        const settle = () => { sum = 0; done = false; low = Infinity; drag(0) }
        const move = (dx: number, t: number) => {
            // The page has turned, but the wheel still runs out. A push that is clearly stronger is a new swipe.
            const now = Math.abs(dx)
            if (done && t - turned > 220 && now > 24 && now > low * 2) { done = false; sum = 0 }
            low = done ? Math.min(low, now) : Infinity
            if (done) return
            sum += dx
            if (Math.abs(sum) < TURN) { drag(-sum * 0.5); return }
            done = true; turned = t; low = now
            drag(0)
            go.current(sum > 0 ? 1 : -1)
        }
        const wheel = (e: WheelEvent) => {
            if (e.ctrlKey || e.shiftKey) return
            const k = e.deltaMode === 1 ? 16 : 1
            if (owner(e.deltaX * k, e.deltaY * k, e.timeStamp, () => ownScroll(e.target, el, e.deltaX))) return
            const step = lock.feed(e.deltaX * k, e.deltaY * k, e.timeStamp)
            if (step.axis !== 'x') return
            e.preventDefault()
            step.release.forEach((r) => move(r.dx, r.t))
            clearTimeout(timer)
            timer = setTimeout(settle, QUIET)
        }
        let start: { x: number; y: number; axis: 'x' | 'y' | null } | null = null
        const down = (e: TouchEvent) => { const t = e.touches[0]; start = e.touches.length === 1 && t && t.clientX > EDGE && t.clientX < innerWidth - EDGE ? { x: t.clientX, y: t.clientY, axis: null } : null }
        const slide = (e: TouchEvent) => {
            const t = e.touches[0]
            if (!start || !t) return
            const x = t.clientX - start.x, y = t.clientY - start.y
            if (!start.axis && Math.max(Math.abs(x), Math.abs(y)) > 10) start.axis = Math.abs(x) > Math.abs(y) * 1.5 && !ownScroll(e.target, el, -x) ? 'x' : 'y'
            if (start.axis === 'x') { if (e.cancelable) e.preventDefault(); drag(x * 0.5) }
        }
        const up = (e: TouchEvent) => {
            const t = e.changedTouches[0], x = start?.axis === 'x' && t ? t.clientX - start.x : 0
            start = null
            drag(0)
            if (Math.abs(x) > 60) go.current(x < 0 ? 1 : -1)
        }
        el.addEventListener('wheel', wheel, { passive: false })
        el.addEventListener('touchstart', down, { passive: true }); el.addEventListener('touchmove', slide, { passive: false }); el.addEventListener('touchend', up); el.addEventListener('touchcancel', settle)
        return () => { clearTimeout(timer); el.removeEventListener('wheel', wheel); el.removeEventListener('touchstart', down); el.removeEventListener('touchmove', slide); el.removeEventListener('touchend', up); el.removeEventListener('touchcancel', settle) }
    }, [box])
}
