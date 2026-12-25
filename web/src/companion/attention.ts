import { useSyncExternalStore } from 'react'
import { alerts, type Alert, type Live } from './backside'
import { journal, type Entry, type Journal } from './journal'

/**
 * 「要留意」只有一个来源：backside.ts 的 alerts()，小哈背面右上角的琥珀灯就是它。
 * 这里只给每一项补上时间（取这一类最新一条记录的时间），悬浮物拿它和本机「已看」时间点比。
 */
export type AttentionItem = { alert: Alert; t: number }

const MIN = 60_000

export function startOfDay(t: number): number {
    const d = new Date(t)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
}

/** Same day window as backside(): today from midnight to a minute past now. */
export function attentionItems(entries: readonly Entry[], now: number, live?: Live): AttentionItem[] {
    const day = startOfDay(now)
    const end = now + MIN
    const today = entries.filter(e => e.t >= day && e.t < end)
    const latest = (pick: (e: Entry) => boolean) => today.reduce((t, e) => (pick(e) ? Math.max(t, e.t) : t), 0)
    return alerts(today, day, end, live).map(alert => {
        switch (alert.kind) {
            case 'fault': return { alert, t: latest(e => e.k === 'fault' && e.issue === alert.issue) }
            case 'brain': return { alert, t: alert.t }
            case 'slow': return { alert, t: latest(e => e.k === 'turn') }
            // Call-only alerts have no record; they are "now".
            default: return { alert, t: now }
        }
    })
}

/** True when something needs a look that came in after the user last opened the dashboard. */
export function hasUnseen(items: readonly AttentionItem[], seenAt: number): boolean {
    return items.some(item => item.t > seenAt)
}

/* ─── 「已看」时间点：本机记一个，打开仪表盘时更新 ─────────────────────────────── */

type Store = Pick<Storage, 'getItem' | 'setItem'>
export const SEEN_KEY = 'xiaoha.attention.seenAt.v1'

export class SeenMark {
    private listeners = new Set<() => void>()
    private cached?: number
    constructor(private readonly store: Store | undefined = globalThis.localStorage) {}

    get = (): number => {
        if (this.cached !== undefined) return this.cached
        const raw = Number(this.store?.getItem(SEEN_KEY))
        this.cached = Number.isFinite(raw) && raw > 0 ? raw : 0
        return this.cached
    }

    mark(t: number) {
        this.cached = Math.max(this.get(), t)
        try { this.store?.setItem(SEEN_KEY, String(this.cached)) } catch { /* Full storage: keep it for this visit. */ }
        for (const listener of this.listeners) listener()
    }

    subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
}

export const seenMark = new SeenMark()

/** The orb's view: today's alerts from the device journal, and whether any is newer than the seen mark. */
export function useAttention(log: Journal = journal) {
    useSyncExternalStore(log.subscribe, log.snapshot)
    const seenAt = useSyncExternalStore(seenMark.subscribe, seenMark.get)
    const items = attentionItems(log.all(), Date.now())
    return { items, count: items.length, unseen: hasUnseen(items, seenAt), markSeen: () => seenMark.mark(Date.now()) }
}
