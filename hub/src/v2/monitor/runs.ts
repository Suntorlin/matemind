/**
 * One card for one schedule, however many of its runs went wrong.
 * The card says how many in a row, counted back from the newest run to the last one that went well.
 */
import type { Database } from 'bun:sqlite'
import type { LineId, RuleHit } from '@matemind/protocol/v2'

/** The predicate whose hits the engine keeps up to date (engine.followRuns). */
export const RUN_WATCHDOG = 'run_watchdog'
/** The episode of a hit: one run is told once, whatever the cooldown. */
export const TOLD = 'told'

type Run = { id: string; status: string; note: string | null; line_id: string | null; created_at: number; updated_at: number }
type Schedule = { id: string; name: string; max_minutes: number | null; employee_id: string | null; goes_on: number }
/** at: when it went wrong. open: it still is. */
type Trouble = { run: Run; at: number; open: boolean; says: string }

/** A streak longer than this reads as this. */
const LOOK_BACK = 500

/** When a run that is done was done: its first result, not the last. One that is asked again hours later answers again, and was in time all the same. */
export function doneAt(db: Database, run: { line_id: string | null; updated_at: number }): number {
    return (run.line_id && (db.query("SELECT MIN(created_at) AS at FROM deliveries WHERE line_id = ? AND status <> 'failed'").get(run.line_id) as { at: number | null }).at) || run.updated_at
}

export function troubledSchedules(db: Database, now: number, noStartMs: number, defaultMaxMinutes: number): RuleHit[] {
    const schedules = db.query(
        `SELECT s.id, s.name, s.max_minutes, s.employee_id, (s.enabled = 1 OR s.cron LIKE '@once%') AND instr(s.namespace, '#deleted') = 0 AS goes_on FROM schedules s
         WHERE goes_on OR EXISTS (SELECT 1 FROM schedule_runs r WHERE r.schedule_id = s.id AND r.status IN ('claimed','prepared','started'))`,
    ).all() as Schedule[]
    const runs = db.query('SELECT id, status, note, line_id, created_at, updated_at FROM schedule_runs WHERE schedule_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')

    /** null: it says nothing about the schedule (not over yet, skipped, or closed by somebody before its time). */
    const judge = (s: Schedule, r: Run): Trouble | 'good' | null => {
        const minutes = s.max_minutes ?? defaultMaxMinutes, max = minutes * 60_000, late = r.created_at + max
        switch (r.status) {
            case 'claimed':
            case 'prepared':
                return now - r.created_at < noStartMs ? null : { run: r, at: r.created_at + noStartMs, open: true, says: `${Math.round((now - r.created_at) / 60_000)} 分钟没起来` }
            case 'started':
                return now - r.updated_at < max ? null : { run: r, at: r.updated_at + max, open: true, says: `超过 ${minutes} 分钟还没结束` }
            case 'done':
                return doneAt(db, r) < late ? 'good' : { run: r, at: late, open: false, says: `超过 ${minutes} 分钟才做完` }
            case 'failed':
                return r.updated_at < late && r.note === 'closed' ? null : { run: r, at: Math.min(late, r.updated_at), open: false, says: '没做成' }
            default:
                return null
        }
    }

    const hits: RuleHit[] = []
    for (const s of schedules) {
        const row: Trouble[] = []
        for (const r of runs.all(s.id, LOOK_BACK) as Run[]) {
            const is = judge(s, r)
            if (is === 'good') break
            if (is) row.push(is)
        }
        if (!row.length) continue
        const last = row.reduce((a, b) => (b.at > a.at ? b : a))
        // One late finish is over and nothing to act on. A failure, and from the second in a row anything, stays between the runs, until one
        // goes well or the schedule is switched off.
        if (!row.some((t) => t.open) && !(s.goes_on && (row.length > 1 || last.run.status === 'failed'))) continue
        const why = last.run.status === 'failed' && /[\u4e00-\u9fff]/.test(last.run.note ?? '') ? { help: last.run.note } : {}, what = `定时「${s.name}」${last.says}`
        // The target stays the run: its cooldown is its own, so the next bad run is told at once.
        hits.push({
            target: `run:${last.run.id}`,
            lineId: last.run.line_id as LineId | null,
            // The number first: a long name is cut off on a phone.
            summary: row.length > 1 ? `连续 ${row.length} 次出问题：${what}` : what,
            // A run that never came up has no line to know its employee from.
            evidence: { runId: last.run.id, employeeId: s.employee_id, card: `schedule:${s.id}`, episode: TOLD, ...why },
        })
    }
    return hits
}
