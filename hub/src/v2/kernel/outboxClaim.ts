/**
 * The one way to run an outbox row. Every dispatcher (the monitor's tick dispatcher,
 * the lines scheduler's run-right-after-commit path and its drainOutbox) claims a row with one atomic UPDATE
 * (pending → leased, with a lease and a fresh lease token), runs the handler, and settles it here.
 *
 * - A second dispatcher cannot claim a leased row, so a handler runs once per claim.
 * - A lease that ran out (the hub died mid-handler) goes back to pending and is claimed again with a new token.
 *   The first holder, coming back late, settles with its old token and gets 'lost': it cannot touch the new lease.
 * - Tries: a failure backs off OUTBOX_BACKOFF_MS[n-1] after the n-th failure; the OUTBOX_MAX_ATTEMPTS-th failure is
 *   final (dead). Both dispatch paths use outboxBackoffAfter, so they agree.
 * - Dead rows: every dead row writes a heal event with ok=false. A dead row of a critical topic also goes to the
 *   inbox as a fault the user can replay by the original outbox id; a successful replay settles it through InboxPort.
 *   A topic owner can register a replay check: a replay that would do nothing (a spawn whose operation was abandoned)
 *   is refused and the fault stays.
 */
import type { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { OUTBOX_CRITICAL_TOPICS, type OutboxTopic } from '@matemind/protocol/v2'
import type { V2Kernel } from './ports'

/**
 * 60 s, as the lines scheduler's old lease. It must stay shorter than a spawn operation's own lease: a spawn cut
 * by a crash is then re-run under the same operation id (the runner returns the same session), before the operation
 * itself expires and tries again with a new id (drill scenario 5c: two sessions for one line). A handler that runs
 * longer may be claimed again; handlers are idempotent on the outbox id, and the late holder's settle is refused.
 */
export const OUTBOX_LEASE_MS = 60_000

/** Waits after the 1st, 2nd, 3rd and 4th failure. The 5th failure is final. */
export const OUTBOX_BACKOFF_MS: readonly number[] = [1_000, 5_000, 30_000, 120_000]
export const OUTBOX_MAX_ATTEMPTS = OUTBOX_BACKOFF_MS.length + 1

/** The wait after the `failures`-th failure (1-based), or undefined when that failure is final. */
export function outboxBackoffAfter(failures: number, table: readonly number[] = OUTBOX_BACKOFF_MS): number | undefined {
    return failures >= table.length + 1 ? undefined : table[failures - 1]
}

export { OUTBOX_CRITICAL_TOPICS }

/** ruleKey of the inbox fault for a dead critical row; target is `outbox:<id>`. */
export const OUTBOX_DEAD_RULE = 'outbox.dead'

export type ClaimedOutboxRow = { id: string; topic: string; payload: string; attempts: number; leaseToken: string }

/** Leases that ran out go back to pending (their token is dropped). Returns how many. */
export function releaseExpiredLeases(db: Database, now: number): number {
    return db.query("UPDATE outbox SET status = 'pending', lease_until = NULL, lease_token = NULL WHERE status = 'leased' AND lease_until < ?").run(now).changes
}

/** Claims one due pending row with a fresh lease token. Null when another dispatcher has it, or it is not due. */
export function claimOutboxRow(db: Database, id: string, now: number, leaseMs = OUTBOX_LEASE_MS): ClaimedOutboxRow | null {
    const token = randomBytes(9).toString('base64url')
    const won = db
        .query("UPDATE outbox SET status = 'leased', lease_until = ?, lease_token = ? WHERE id = ? AND status = 'pending' AND next_at <= ?")
        .run(now + leaseMs, token, id, now).changes === 1
    if (!won) return null
    const row = db.query('SELECT id, topic, payload, attempts FROM outbox WHERE id = ?').get(id) as Omit<ClaimedOutboxRow, 'leaseToken'>
    return { ...row, leaseToken: token }
}

export type OutboxOutcome = { ok: true } | { ok: false; error: string; /** undefined = no more tries: the row is dead. */ backoffMs: number | undefined }

/**
 * Settles a claimed row. Only the current holder settles it: status 'leased' and the same lease token.
 * 'lost' = the lease is gone (ran out and was claimed again, or released): nothing changed.
 */
export function settleOutboxRow(kernel: V2Kernel, row: ClaimedOutboxRow, outcome: OutboxOutcome): 'done' | 'retry' | 'dead' | 'lost' {
    const db = kernel.db
    const now = kernel.clock.now()
    const attempts = row.attempts + 1
    const held = "id = ? AND status = 'leased' AND lease_token = ?"
    if (outcome.ok) {
        const changed = db.transaction(() => {
            const n = db
                .query(`UPDATE outbox SET status = 'done', attempts = ?, done_at = ?, lease_until = NULL, lease_token = NULL, error = NULL WHERE ${held}`)
                .run(attempts, now, row.id, row.leaseToken).changes
            // A replayed dead row that now worked: its inbox fault is settled (through the port, I1).
            if (n === 1) kernel.inbox.settle?.(deadKey(row.id))
            return n
        })()
        return changed === 1 ? 'done' : 'lost'
    }
    const error = outcome.error.slice(0, 500)
    if (outcome.backoffMs === undefined) {
        const changed = db.transaction(() => {
            const n = db
                .query(`UPDATE outbox SET status = 'dead', attempts = ?, error = ?, lease_until = NULL, lease_token = NULL WHERE ${held}`)
                .run(attempts, error, row.id, row.leaseToken).changes
            if (n !== 1) return n
            kernel.events.append({
                type: 'heal',
                lineId: null,
                data: { ruleKey: 'outbox', action: row.topic.slice(0, 60), target: row.id.slice(0, 120), ok: false },
                actor: 'system:outbox',
                dedupeKey: `outbox_dead:${row.id}:${attempts}`,
            })
            if (OUTBOX_CRITICAL_TOPICS.includes(row.topic as OutboxTopic)) {
                kernel.inbox.put({
                    kind: 'fault',
                    title: `后台步骤 ${row.topic} 失败 ${attempts} 次，停住了`,
                    lineId: lineOf(row.payload) as never,
                    employeeId: null,
                    dedupeKey: deadKey(row.id),
                    payload: { ruleKey: OUTBOX_DEAD_RULE, target: `outbox:${row.id}`, detail: `最后一次错误：${error}。修好原因后可以重放（按原 outbox id 再跑一次）。` },
                })
            }
            return n
        })()
        return changed === 1 ? 'dead' : 'lost'
    }
    const changed = db
        .query(`UPDATE outbox SET status = 'pending', attempts = ?, next_at = ?, error = ?, lease_until = NULL, lease_token = NULL WHERE ${held}`)
        .run(attempts, now + outcome.backoffMs, error, row.id, row.leaseToken).changes
    return changed === 1 ? 'retry' : 'lost'
}

/** A topic owner's answer to "would a replay of this row do anything?". */
export type ReplayCheck = (payload: unknown) => { ok: true } | { ok: false; reason: string }

const replayChecks = new WeakMap<Database, Map<string, ReplayCheck>>()

/** The owner of a topic registers its check at install (lines: lines.spawn needs a live spawn operation). */
export function registerOutboxReplayCheck(db: Database, topic: string, check: ReplayCheck): void {
    let byTopic = replayChecks.get(db)
    if (!byTopic) replayChecks.set(db, (byTopic = new Map()))
    if (byTopic.has(topic)) throw new Error(`outbox replay check already registered: ${topic}`)
    byTopic.set(topic, check)
}

export type ReplayResult = { ok: true } | { ok: false; code: 'not_dead' | 'refused'; reason: string }

/**
 * Puts a dead row back to pending, due now, with its tries reset. Refused when the row is not dead, or when the
 * topic's replay check says the replay would do nothing (the fault then stays, with the reason).
 */
export function replayOutboxRow(db: Database, id: string, now: number): ReplayResult {
    const row = db.query("SELECT topic, payload FROM outbox WHERE id = ? AND status = 'dead'").get(id) as { topic: string; payload: string } | null
    if (!row) return { ok: false, code: 'not_dead', reason: `outbox ${id} is not dead any more` }
    const check = replayChecks.get(db)?.get(row.topic)
    if (check) {
        let payload: unknown = null
        try {
            payload = JSON.parse(row.payload)
        } catch {}
        const verdict = check(payload)
        if (!verdict.ok) return { ok: false, code: 'refused', reason: verdict.reason }
    }
    const changed = db
        .query("UPDATE outbox SET status = 'pending', attempts = 0, next_at = ?, error = NULL, lease_until = NULL, lease_token = NULL WHERE id = ? AND status = 'dead'")
        .run(now, id).changes
    return changed === 1 ? { ok: true } : { ok: false, code: 'not_dead', reason: `outbox ${id} is not dead any more` }
}

export function deadKey(outboxId: string): string {
    return `outbox_dead:${outboxId}`
}

function lineOf(payload: string): string | null {
    try {
        const p = JSON.parse(payload) as { lineId?: unknown }
        return typeof p.lineId === 'string' ? p.lineId : null
    } catch {
        return null
    }
}
