/**
 * 小哈悬浮物的位置：只沿右边缘上下走。
 * 纵向位置存成「离可用底线往上抬了多少 px」，这样输入栏变高、底部 tab 出现时它跟着上移，不会被盖住。
 */
export const ORB_SIZE = 52
export const ORB_GAP = 12
/** A press that moves less than this is a tap, not a drag. */
export const DRAG_THRESHOLD = 6
export const ORB_LIFT_SLOT = 'xiaoha.orb.lift.v1'

export type Rect = { left: number; right: number; top: number; bottom: number }

export function orbInset(mobile: boolean): number {
    return mobile ? 16 : 24
}

/**
 * The lowest y the orb's bottom edge may reach: above every bottom obstacle (tab bar, composer, install prompt)
 * that shares the orb's column, and above the bottom inset.
 */
export function floorY(obstacles: readonly Rect[], viewport: { width: number; height: number }, inset: number, safeBottom = 0): number {
    const right = viewport.width - inset
    const left = right - ORB_SIZE
    let floor = viewport.height - inset - safeBottom
    for (const r of obstacles) {
        if (r.right <= left || r.left >= right) continue
        if (r.bottom <= r.top || r.right <= r.left) continue
        // Only obstacles in the lower half push the orb up; a header at the top is not a floor.
        if (r.top < viewport.height / 2) continue
        floor = Math.min(floor, r.top - ORB_GAP)
    }
    return floor
}

/** Top of the orb for a lift, kept inside [ceiling, floor]. */
export function orbTop(floor: number, lift: number, ceiling: number): number {
    const lowest = floor - ORB_SIZE
    return Math.max(ceiling, Math.min(lowest, lowest - Math.max(0, lift)))
}

/** The lift to store for a dragged top, clamped to the reachable range. */
export function liftFor(floor: number, top: number, ceiling: number): number {
    const lowest = floor - ORB_SIZE
    const clamped = Math.max(ceiling, Math.min(lowest, top))
    return Math.round(lowest - clamped)
}

export function readLift(store: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): number {
    try {
        const value = Number(store?.getItem(ORB_LIFT_SLOT))
        return Number.isFinite(value) && value > 0 ? value : 0
    } catch { return 0 }
}

export function writeLift(lift: number, store: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage) {
    try { store?.setItem(ORB_LIFT_SLOT, String(Math.max(0, Math.round(lift)))) } catch { /* ignore */ }
}

/**
 * Where the desktop panel goes: above the orb, right edges aligned; below it when the space above is too short.
 */
export function panelBox(orb: Rect, viewport: { width: number; height: number }, inset: number, want = { width: 360, height: 560 }) {
    const width = Math.min(want.width, viewport.width - 2 * 8)
    const right = viewport.width - inset
    const above = orb.top - 8 - 12
    const below = viewport.height - orb.bottom - 8 - 12
    if (above >= Math.min(want.height, 320) || above >= below) {
        const height = Math.min(want.height, above)
        return { left: right - width, top: orb.top - 8 - height, width, height }
    }
    const height = Math.min(want.height, below)
    return { left: right - width, top: orb.bottom + 8, width, height }
}
