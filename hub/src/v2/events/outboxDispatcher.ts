/**
 * Outbox dispatcher (docs/v2/protocols/outbox-and-dependencies.md, C12). Claims due pending rows atomically,
 * runs the handler registered for the topic, settles the row. A failure backs off 1 s, 5 s, 30 s, 2 min
 * (outboxBackoffAfter); the 5th failure marks the row dead: a heal event with ok=false, and for a critical topic an inbox fault
 * the user can replay (kernel/outboxClaim.ts).
 *
 * A row whose topic has no handler yet stays pending without using an attempt: handlers are
 * registered by other modules, and a row must not die because its handler boots later.
 */
import type { V2Kernel } from '../kernel/ports'
import { claimOutboxRow, outboxBackoffAfter, releaseExpiredLeases, settleOutboxRow, type OutboxOutcome } from '../kernel/outboxClaim'

/** The table lives in kernel/outboxClaim.ts: both dispatch paths use it (round 2 S8). */
export { OUTBOX_BACKOFF_MS, OUTBOX_MAX_ATTEMPTS } from '../kernel/outboxClaim'


/**
 * One pass: release ran-out leases, then claim due rows one by one (kernel/outboxClaim.ts) and run them. A row
 * another dispatcher claimed first is skipped, so a handler never runs twice for one attempt.
 */
export async function dispatchOutbox(kernel: V2Kernel, now: number, limit = 100): Promise<{ done: number; failed: number; dead: number; waiting: number }> {
    const db = kernel.db
    releaseExpiredLeases(db, now)
    const due = db
        .query("SELECT id, topic FROM outbox WHERE namespace = ? AND status = 'pending' AND next_at <= ? ORDER BY next_at, created_at LIMIT ?")
        .all(kernel.namespace, now, limit) as { id: string; topic: string }[]
    const out = { done: 0, failed: 0, dead: 0, waiting: 0 }
    for (const candidate of due) {
        const handler = kernel.outboxHandlers.find(candidate.topic)
        if (!handler) {
            out.waiting++
            continue
        }
        const row = claimOutboxRow(db, candidate.id, now)
        if (!row) continue
        const attempt = row.attempts + 1
        let outcome: OutboxOutcome
        try {
            await handler(JSON.parse(row.payload), { id: row.id, attempt })
            outcome = { ok: true }
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err)
            outcome = { ok: false, error, backoffMs: outboxBackoffAfter(attempt) }
        }
        const result = settleOutboxRow(kernel, row, outcome)
        if (result === 'done') out.done++
        else if (result === 'retry') out.failed++
        else if (result === 'dead') out.dead++
    }
    return out
}
