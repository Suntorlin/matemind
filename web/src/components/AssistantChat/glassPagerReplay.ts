/**
 * Recorded-shape trackpad input for the glass pager tests: one two-finger swipe and its macOS inertia.
 * Seeded, so a failing case repeats.
 */

export type WheelEventSample = { dx: number; t: number }

export function seededRandom(seed: number): () => number {
    let s = seed >>> 0 || 1
    return () => {
        // mulberry32
        s = (s + 0x6d2b79f5) >>> 0
        let r = Math.imul(s ^ (s >>> 15), 1 | s)
        r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * One swipe: the fingers speed up over ~6 events, then the inertia decays for `inertiaMs` (default ~1 s).
 * Each event is jittered by ±`jitter` (default 30%); now and then the browser merges two frames into
 * one event (about 2x the size, 32 ms after the previous one). `sign` 1 goes to the next page.
 */
export function inertiaSwipe(
    seed: number,
    { start = 0, peak = 40, decay = 0.93, inertiaMs = 1000, jitter = 0.3, mergeChance = 0.12, sign = 1 }: {
        start?: number; peak?: number; decay?: number; inertiaMs?: number; jitter?: number; mergeChance?: number; sign?: number
    } = {},
): WheelEventSample[] {
    const rand = seededRandom(seed)
    const out: WheelEventSample[] = []
    let t = start
    const shake = (v: number) => v * (1 + (rand() * 2 - 1) * jitter)
    for (const f of [0.2, 0.4, 0.62, 0.82, 0.95, 1]) {
        t += 16
        out.push({ dx: sign * shake(peak * f), t })
    }
    let level = peak
    const end = t + inertiaMs
    while (t < end && level > 0.5) {
        if (rand() < mergeChance) {
            t += 32
            const a = level * decay
            level = a * decay
            out.push({ dx: sign * shake(a + level), t })
        } else {
            t += 16
            level *= decay
            out.push({ dx: sign * shake(level), t })
        }
    }
    return out
}
