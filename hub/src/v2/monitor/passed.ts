/**
 * Cards whose matter is over close by themselves. They are marked done, never deleted, and
 * payload.clearedBy = CLEARED tells them from the ones the user or a rule closed, so all of them can be opened again with one statement.
 *
 * - Cards nothing writes any more: the memory morning report, the daily check, 遗留问题 3 天没人再提 (the issue itself stays, on the page of its employee).
 * - 额度用完: the time the account named has come, or it named none and QUOTA_QUIET_MS went by without another refusal. The next refusal writes a new card.
 * - 试了几次没能开工: the line has a session after all; or it is over, and so is the line that opened it, which heard of it at the time.
 * Nothing else: what waits for the user stays.
 */
import type { V2Kernel } from '../kernel/ports'
import { tellInbox } from '../kernel/sqlPorts'
import { RETIRED_RULES } from './rules'

export const CLEARED = 'passed'
/** The window of a subscription is 5 hours; one more for the refusal to show again. */
export const QUOTA_QUIET_MS = 6 * 3_600_000
const EVERY_MS = 5 * 60_000

const FIND = `SELECT i.id FROM inbox_items i WHERE i.namespace = ?1 AND i.status IN ('open','seen') AND json_valid(i.payload) AND (
    i.kind = 'digest'
    OR (i.kind = 'fault' AND json_extract(i.payload, '$.ruleKey') IN (SELECT value FROM json_each(?2)))
    OR (i.kind = 'fault' AND json_extract(i.payload, '$.ruleKey') = 'guard.quota_refused' AND ?3 >= coalesce(
        (SELECT coalesce(json_extract(e.data, '$.resetsAt'), e.at + ?4) FROM line_events e
            WHERE e.namespace = ?1 AND e.type = 'account_state' AND 'account:' || json_extract(e.data, '$.accountId') = json_extract(i.payload, '$.target') ORDER BY e.id DESC LIMIT 1),
        i.updated_at + ?4))
    OR (i.kind = 'fault' AND json_extract(i.payload, '$.ruleKey') = 'spawn_failed' AND EXISTS (
        SELECT 1 FROM work_lines l LEFT JOIN work_lines p ON p.id = l.parent_id WHERE l.id = i.line_id
            AND (l.current_session_id IS NOT NULL OR (l.upstream = 'line' AND l.status IN ('closed','failed') AND p.status IN ('closed','failed')))))
)`

export function clearPassed(kernel: V2Kernel, now: number): number {
    const { db, namespace } = kernel
    return db.transaction(() => {
        const rows = db.query(FIND).all(namespace, JSON.stringify(RETIRED_RULES), now, QUOTA_QUIET_MS) as { id: string }[]
        const done = db.query("UPDATE inbox_items SET status = 'done', payload = json_set(payload, '$.clearedBy', ?), updated_at = ? WHERE id = ?")
        for (const { id } of rows) { done.run(CLEARED, now, id); tellInbox(kernel.events, id) }
        return rows.length
    })()
}

/** For the tick: at the first one after a start, then every five minutes. */
export function passedClearer(kernel: V2Kernel): (now: number) => void {
    let last = -Infinity
    return (now) => {
        if (now - last < EVERY_MS) return
        last = now
        clearPassed(kernel, now)
    }
}
