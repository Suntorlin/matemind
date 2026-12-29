/**
 * What of a scheduled run goes to the user.
 *
 * A schedule reports or it does not (schedules.reports). It reports: the result is a card in the inbox, and a newer one takes
 * the place of the one nobody read. It does not: the result stays in its runs. When the user chose that themself it is quiet: on no
 * list of the home page, and the line is put away soon after (patrol.archive_stale_run). While the user chose nothing, all but the
 * inbox is as it was before there was a choice: its results are in 昨晚, and its line is put away in the usual time. Either way two things reach the user: a hand-in that begins with 「要用户处理：」, a card for each run,
 * because the next run may say nothing of it; and a run that failed or is late, which has the card of the monitor (monitor/runs.ts).
 */
import type { Database } from 'bun:sqlite'

export interface RunOf { scheduleId: string; name: string; reports: boolean; /** The user chose 不用汇报. */ quiet: boolean; at: number }

/** The schedule a line is a run of, also when the schedule was deleted since. Not when the user opened the run again: then it is an item of theirs. */
export function runOf(db: Database, lineId: string): RunOf | null {
    const r = db.query("SELECT s.id, s.name, s.reports, s.reports = 0 AND s.reports_by IS 'user' AS quiet, r.created_at AS at FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id JOIN work_lines w ON w.id = r.line_id WHERE r.line_id = ? AND w.upstream <> 'user' ORDER BY r.created_at DESC LIMIT 1").get(lineId) as { id: string; name: string; reports: number; quiet: number; at: number } | null
    return r && { scheduleId: r.id, name: r.name, reports: r.reports === 1, quiet: r.quiet === 1, at: r.at }
}

/** The user chose nothing for it: what is not said here stays as it was. */
export const asBefore = (run: RunOf | null): boolean => !run || (!run.reports && !run.quiet)

/** The prompts of the schedules ask for these words on the first line when the user has to do something. */
export const needsUser = (text: string): boolean => /^\s*(?:【系统代交】[^\n]*\s*)?[*#\s]*要用户处理[*\s]*[:：]/.test(text)

const base = (scheduleId: string) => `delivery:schedule:${scheduleId}`
/** The card of a hand-in; null = none. */
export function runCardKey(run: RunOf, lineId: string, text: string, status: string): string | null {
    if (status === 'failed') return null
    return needsUser(text) ? calls(run, lineId) : run.reports ? base(run.scheduleId) : null
}
const calls = (run: RunOf, lineId: string) => `${base(run.scheduleId)}:${lineId}`
/** This run called the user, and nobody read it yet. */
export const isCalling = (db: Database, run: RunOf, lineId: string): boolean =>
    db.query("SELECT 1 FROM inbox_items WHERE dedupe_key = ? AND status IN ('open','seen') LIMIT 1").get(calls(run, lineId)) !== null

/** A card about a hand-in of this line, or of one under it, waits to be read. ids: a json list. */
export const hasOpenCard = (db: Database, ids: string): boolean =>
    db.query("SELECT 1 FROM inbox_items WHERE kind = 'delivery' AND status IN ('open','seen') AND line_id IN (SELECT value FROM json_each(?)) LIMIT 1").get(ids) !== null
