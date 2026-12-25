/**
 * 任务总览: how the whole team stands. Read only. What each number counts is written at OverviewSchema
 * (shared/src/v2/desk.ts). Days are the server's local days, like the handover.
 */
import type { Overview } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import type { Asks } from './asks'
import type { DeskPorts } from './ports'

type Row = Overview['employees'][number]
/** Same rule as itemList (lines/routes.ts): a root the user sees, or work right under an employee's main line. */
const IS_ITEM = `((l.parent_id IS NULL AND l.kind IN ('session','task','clone','run')) OR (p.kind = 'main' AND l.kind IN ('task','clone','run')))`

export function overview(kernel: V2Kernel, ports: DeskPorts, asks: Asks): Overview {
    const { db, namespace } = kernel
    const at = kernel.clock.now(), now = new Date(at)
    const starts = Array.from({ length: 7 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i).getTime())
    const days = starts.map((start) => ({ start, added: 0, delivered: 0 }))
    const dayOf = (t: number) => days[starts.filter((s) => s <= t).length - 1]

    const rows = new Map<string | null, Row>()
    const row = (id: string | null) => {
        let r = rows.get(id)
        if (!r) rows.set(id, r = { employeeId: id, asks: 0, running: 0, held: 0, noted: 0, stuck: 0, delivered: 0, memories: 0, lastAt: null })
        return r
    }
    const seen = (id: string | null, t: number | null) => { if (t !== null && id !== null) { const r = row(id); r.lastAt = Math.max(r.lastAt ?? 0, t) } }

    const open = asks.list(), counted = new Set<string>()
    for (const a of open) {
        const matter = a.reportId ?? a.id
        if (!counted.has(matter)) { counted.add(matter); row(a.employeeId).asks++ }
    }
    const first = open.reduce<(typeof open)[number] | null>((m, a) => (!m || a.createdAt < m.createdAt ? a : m), null)

    const items = db
        .query(`SELECT l.id, l.status, l.created_at, l.parent_id, s.employee_id, s.legacy_ref, EXISTS (SELECT 1 FROM item_marks m WHERE m.namespace = l.namespace AND m.line_id = l.id AND (m.archived_at IS NOT NULL OR m.snoozed_until > ?)) AS away,
                (l.status = 'running' AND l.current_session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM line_rounds r WHERE r.destination_line_id = l.id AND r.status IN ('claimed','sent','running'))
                    AND NOT EXISTS (SELECT 1 FROM line_queue q WHERE q.destination_line_id = l.id AND q.status IN ('pending','enqueued','running'))
                    AND NOT EXISTS (SELECT 1 FROM work_lines k WHERE k.parent_id = l.id AND k.status IN ('opening','running','blocked','delivered'))) AS answered
            FROM work_lines l JOIN line_specs s ON s.line_id = l.id LEFT JOIN work_lines p ON p.id = l.parent_id
            WHERE l.namespace = ? AND ${IS_ITEM} AND (l.status IN ('opening','running','blocked') OR l.created_at >= ?)`)
        .all(at, namespace, starts[0]!) as { id: string; status: string; created_at: number; parent_id: string | null; employee_id: string | null; legacy_ref: string | null; away: number; answered: number }[]
    const mains = new Map((db.query(`SELECT employee_id, line_id FROM line_slots WHERE namespace = ? AND slot_key = 'main'`).all(namespace) as { employee_id: string; line_id: string }[]).map((r) => [r.employee_id, r.line_id]))
    const supervisors = new Set((db.query(`SELECT employee_id AS id FROM employee_roles WHERE namespace = ? AND position = 'supervisor'`).all(namespace) as { id: string }[]).map((r) => r.id))
    /** 先记下, by the same rule as 事项 (web, itemActions.isHanded), so both pages say the same number under the same word. */
    const isNoted = (i: (typeof items)[number], reason: string | null) => {
        const unstarted = reason === 'draft' || reason === 'migrated'
        if (!unstarted || (i.status !== 'opening' && i.status !== 'running')) return false
        const main = mains.get(i.employee_id ?? '')
        // Handing over changes the owner and leaves the line above it, so another line above it than the owner's = handed over.
        if (i.parent_id && main) return i.parent_id === main
        return !!i.legacy_ref || !i.employee_id || supervisors.has(i.employee_id)
    }
    for (const i of items) {
        if (i.created_at >= starts[0]! && i.created_at <= at) dayOf(i.created_at)!.added++
        seen(i.employee_id, i.created_at)
        // Put away by the user: off the list, so off the counts too.
        if (i.away || !['opening', 'running', 'blocked'].includes(i.status)) continue
        if (ports.lines.isPaused(i.id)) row(i.employee_id)[isNoted(i, ports.lines.pauseReason(i.id)) ? 'noted' : 'held']++
        // A blocked line waits for an answer: its question is in asks already. One that answered and has nothing to run waits for the user's next word.
        else if (i.status !== 'blocked' && !i.answered) row(i.employee_id).running++
    }

    const faults = db
        .query(`SELECT count(DISTINCT coalesce(i.line_id, i.id)) AS n, coalesce(s.employee_id, i.employee_id) AS employee_id FROM inbox_items i LEFT JOIN line_specs s ON s.line_id = i.line_id
            WHERE i.namespace = ? AND i.kind = 'fault' AND i.status IN ('open','seen') AND coalesce(json_extract(i.payload, '$.target'), '') NOT LIKE 'issue:%' GROUP BY 2`)
        .all(namespace) as { n: number; employee_id: string | null }[]
    for (const f of faults) row(f.employee_id).stuck = f.n

    // Handing over an answer to a colleague's question is not a finished thing.
    const handed = db
        .query(`SELECT s.employee_id, d.created_at FROM deliveries d JOIN work_lines l ON l.id = d.line_id JOIN line_specs s ON s.line_id = l.id
            WHERE d.namespace = ? AND d.status = 'ok' AND l.kind NOT IN ('ask','tell') AND d.created_at >= ? AND d.created_at <= ?`)
        .all(namespace, starts[0]!, at) as { employee_id: string | null; created_at: number }[]
    for (const d of handed) { dayOf(d.created_at)!.delivered++; row(d.employee_id).delivered++ }

    const memories = db
        .query(`SELECT t.value AS id, count(*) AS n FROM memory_entries m JOIN memory_entry_tags t ON t.memory_id = m.id AND t.kind = 'coord' AND t.key = 'employee'
            WHERE m.namespace = ? AND m.status = 'active' GROUP BY t.value`)
        .all(namespace) as { id: string; n: number }[]
    for (const m of memories) row(m.id).memories = m.n

    // The last sign of work: something handed over, or a round. updated_at is no sign: moving a line sets it too.
    const last = db
        .query(`SELECT s.employee_id AS id, max(t) AS t FROM (SELECT line_id, max(created_at) AS t FROM deliveries WHERE namespace = ?1 GROUP BY line_id
                UNION ALL SELECT destination_line_id, max(coalesce(finished_at, created_at)) FROM line_rounds WHERE namespace = ?1 GROUP BY 1) x
            JOIN line_specs s ON s.line_id = x.line_id WHERE s.employee_id IS NOT NULL GROUP BY 1`)
        .all(namespace) as { id: string; t: number }[]
    for (const l of last) seen(l.id, l.t)

    // Every delivery of this system has a command; one without came from the old system.
    const moved = db.query('SELECT max(created_at) AS t FROM deliveries WHERE namespace = ? AND command_id IS NULL').get(namespace) as { t: number | null }
    return {
        at, movedAt: moved.t, days, employees: [...rows.values()],
        oldest: first ? { id: first.id, question: first.question, employeeId: first.employeeId, createdAt: first.createdAt } : null,
    }
}
