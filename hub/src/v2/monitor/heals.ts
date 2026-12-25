/**
 * Registered heal actions. Monitor never writes another context's tables: each heal (and
 * the pause and remind actions) enqueues a typed outbox message (shared/src/v2/outbox.ts)
 * that the owning context handles.
 */
import type { Database } from 'bun:sqlite'
import type { ClockPort, HealAction, OutboxMessage, RuleHit } from '@matemind/protocol/v2'
import type { OutboxPort } from '../kernel/ports'

/** Every outbox topic the monitor emits. The contract test checks each one is in OutboxMessage. */
export const MONITOR_TOPICS = {
    remind: 'line.remind',
    pause: 'line.pause',
    close: 'line.close',
    revive: 'line.revive',
    settleQueue: 'queue.settle',
    resendDelivery: 'delivery.resend',
    rebindAccount: 'account.rebind',
} as const satisfies Record<string, OutboxMessage['topic']>

export type MonitorOutboxMessage = Extract<OutboxMessage, { topic: (typeof MONITOR_TOPICS)[keyof typeof MONITOR_TOPICS] }>

/** Typed enqueue: the payload shape is checked against the topic. Call inside the caller's transaction. */
export function enqueue(outbox: OutboxPort, m: MonitorOutboxMessage, id?: string): string {
    return outbox.enqueue(m.topic, m.payload, id ? { id } : {})
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
const ev = (hit: RuleHit, k: string) => str((hit.evidence ?? {})[k])

/** heal name -> outbox message, or null when the hit has nothing to act on. */
const HEALS: Record<string, (hit: RuleHit) => MonitorOutboxMessage | null> = {
    revive_line: (h) => (h.lineId ? { topic: 'line.revive', payload: { lineId: h.lineId, reason: h.summary, target: h.target } } : null),
    close_line: (h) => (h.lineId ? { topic: 'line.close', payload: { lineId: h.lineId, reason: h.summary, target: h.target } } : null),
    settle_queue: (h) => {
        const queueId = ev(h, 'queueId')
        return queueId ? { topic: 'queue.settle', payload: { queueId, reason: h.summary, target: h.target } } : null
    },
    /** The lines context delivers it again, whether the queue item failed or never existed. */
    resend_delivery: (h) => {
        const deliveryId = ev(h, 'deliveryId')
        return deliveryId ? { topic: 'delivery.resend', payload: { deliveryId, reason: h.summary, target: h.target } } : null
    },
    rebind_account: (h) => (h.lineId ? { topic: 'account.rebind', payload: { lineId: h.lineId, fromAccountId: ev(h, 'accountId'), reason: h.summary, target: h.target } } : null),
}

/**
 * Heals on the monitor's own tables (issues). These write directly: the table belongs to this context.
 */
export function buildLocalHeals(db: Database, clock: ClockPort): Record<string, HealAction> {
    return {
        async expire_issue(hit) {
            const id = ev(hit, 'issueId')
            if (!id) return { ok: false, note: 'no issue id' }
            const now = clock.now()
            const res = db.query("UPDATE issues SET status = 'expired', closed_at = ?, updated_at = ? WHERE id = ? AND status = 'open'").run(now, now, id)
            return res.changes > 0 ? { ok: true } : { ok: false, note: 'issue is no longer open' }
        },
    }
}

export function buildHeals(outbox: OutboxPort, outboxId: (topic: string, hit: RuleHit) => string): Record<string, HealAction> {
    const out: Record<string, HealAction> = {}
    for (const [name, build] of Object.entries(HEALS)) {
        out[name] = async (hit) => {
            const m = build(hit)
            if (!m) return { ok: false, note: 'nothing to act on' }
            enqueue(outbox, m, outboxId(m.topic, hit))
            return { ok: true }
        }
    }
    return out
}
