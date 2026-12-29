/**
 * Schedules are a use of lines: a due slot opens a run line (isolated) or a run_light trigger
 * on a target line (main). Claim and fire are idempotent per (schedule, slot): a crash between
 * them is repaired by the next tick (scenario 18).
 */
import { instantToLocalTime, isValidTimezone, nextTiming, parseTiming } from '@matemind/protocol/schedules'
import type { Actor } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { doneAt } from '../monitor/runs'
import { refuse } from './errors'
import type { LinesRuntime } from './runtime'

const USER: Actor = { kind: 'user' }

export interface ScheduleRow {
    id: string
    namespace: string
    name: string
    cron: string
    timezone: string
    enabled: number
    mode: 'isolated' | 'main'
    owner_line_id: string | null
    target_line_id: string | null
    employee_id: string | null
    prompt: string
    placement: string
    max_minutes: number | null
    next_run_at: number | null
    legacy_ref: string | null
    /** 1: its results go to the inbox of the user (runReports.ts). */
    reports: number
    /** Who chose that; null = nobody yet. */
    reports_by: 'user' | 'employee' | null
    created_at: number
    updated_at: number
}

interface RunRow {
    id: string
    schedule_id: string
    slot_at: number
    line_id: string | null
    status: string
    note: string | null
    created_at: number
    updated_at: number
}

/** A run with what came of it: schedule_runs only knows that a line was opened, the line knows how it ended. */
export interface RunView {
    id: string
    status: 'running' | 'done' | 'failed' | 'skipped'
    byHand: boolean
    plannedAt: number | null
    at: number
    endedAt: number | null
    lineId: string | null
    reportId: string | null
    note: string | null
    summary: string | null
    /** Done, but after its time was over: the card of the monitor counts it as a bad one. */
    late: boolean
}

export interface SchedulePatch {
    enabled?: boolean
    cron?: string
    prompt?: string
    name?: string
    timezone?: string
    /** null: nobody. The owner line follows; in mode 'main' the target line follows too. */
    employeeId?: string | null
    /** Mode 'main' only: a line of the employee other than its main line. */
    targetLineId?: string
    /** null: back to nobody chose it. */
    reports?: boolean | null
    /** Who asks; absent = the user. What the user chose for reports, an employee does not change. */
    by?: 'user' | 'employee'
    /** What the fields were when the edit began: two pages that change the same one do not write over each other. */
    was?: { name?: string; prompt?: string; cron?: string; timezone?: string; employeeId?: string | null }
}

const NOBODY = '还没指定谁来做，先选一位员工'
const MOVED = { name: '名字', prompt: '内容', cron: '时间', timezone: '时间', employeeId: '做的人' }

/** As the rule watch.run_watchdog has it. */
const DEFAULT_MAX_MINUTES = 120

/** A claimed run older than this was interrupted (hub crash) and is fired again. */
const RECLAIM_MS = 60_000

export function nextRun(cron: string, timezone: string, after: number): number | null {
    try {
        return nextTiming(cron, timezone, after)
    } catch {
        return null
    }
}

/** The time as it is stored: checked, and a one-time clock time turned into an instant. Refuses what never runs. */
function checkedTiming(cron: string, timezone: string, after: number): string {
    if (!isValidTimezone(timezone)) refuse('invalid_input', `Unknown timezone: ${timezone}.`, '时区要写成 Asia/Tokyo 这样')
    let timing
    try {
        timing = parseTiming(cron, timezone)
    } catch (error) {
        return refuse('invalid_input', `Bad cron: ${String(error)}`, '这个时间没看懂')
    }
    if (timing.kind === 'once') return `@once ${new Date(timing.at).toISOString()}`
    if (timing.kind === 'repeat' && nextRun(cron, timezone, after) === null) refuse('invalid_input', `The cron ${cron} never comes.`, '没有这样的日子')
    return cron.trim()
}

const isOnce = (cron: string) => cron.startsWith('@once')

/**
 * A deleted schedule moves to a namespace of its own. Every reader asks for its own namespace, so the row is out of all
 * of them (pages, find, the tick) without a new column, and its runs keep the row they point at.
 */
const deletedNs = (namespace: string) => `${namespace}#deleted`

/** The pages with this schedule read it again (events/stream.ts). */
export const tellSchedule = (kernel: V2Kernel, scheduleId: string): void => void kernel.events.append({ type: 'schedule_changed', lineId: null, data: { scheduleId }, actor: 'system:schedule' })

export class ScheduleRunner {
    constructor(
        private readonly kernel: V2Kernel,
        private readonly rt: LinesRuntime,
    ) {}

    private get db() {
        return this.kernel.db
    }

    /** One write about this schedule or a run of it, and its event, together. Nothing changed: nothing is said. */
    private write(id: string, sql: string, ...params: (string | number | null)[]): void {
        this.db.transaction(() => { if (this.db.query(sql).run(...params).changes) tellSchedule(this.kernel, id) })()
    }

    get(id: string): ScheduleRow | null {
        return this.db.query<ScheduleRow, [string, string]>('SELECT * FROM schedules WHERE id = ? AND namespace = ?').get(id, this.kernel.namespace) ?? null
    }

    list(): ScheduleRow[] {
        return this.db.query<ScheduleRow, [string]>('SELECT * FROM schedules WHERE namespace = ? ORDER BY name').all(this.kernel.namespace)
    }

    /** Also a deleted one: its history stays. */
    private any(id: string): ScheduleRow | null {
        return this.db.query<ScheduleRow, [string, string, string]>('SELECT * FROM schedules WHERE id = ? AND namespace IN (?, ?)').get(id, this.kernel.namespace, deletedNs(this.kernel.namespace)) ?? null
    }

    private must(id: string): ScheduleRow {
        return this.get(id) ?? refuse('not_found', `Schedule ${id} not found.`)
    }

    /** Newest first by when they started: slot_at of a run by hand is a negative key, not a time. */
    lastRun(id: string): RunRow | null {
        return this.db.query<RunRow, [string]>('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(id) ?? null
    }

    /** The newest runs with their results. Read only. Works for a deleted schedule too. */
    runs(id: string, limit = 20): RunView[] {
        if (!this.any(id)) refuse('not_found', `Schedule ${id} not found.`)
        return this.db
            .query<RunRow, [string, number]>('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
            .all(id, limit)
            .map((r) => this.runView(r))
    }

    runView(r: RunRow): RunView {
        const line = r.line_id ? this.rt.scheduler.line(r.line_id) : null
        // The user opened it again: how the run went stands, what came of it since is their item.
        const theirs = !!line && line.upstream === 'user' && ['done', 'failed', 'skipped'].includes(r.status)
        const given = (line ? this.rt.scheduler.store.deliveriesOf(line.id) : []).filter((d) => !theirs || d.created_at < this.openedAgainAt(r))
        const last = given.at(-1) ?? null
        const words = last?.text.split('\n').find((l) => l.trim())?.trim().slice(0, 200) ?? null
        const over = !!line && !theirs && ['delivered', 'closed', 'failed'].includes(line.status)
        let status: RunView['status'] = r.status === 'done' || r.status === 'failed' || r.status === 'skipped' ? r.status : 'running'
        let note = r.note
        if (status === 'running' && over) {
            const good = last ? last.status !== 'failed' : false
            status = line.status !== 'failed' && good ? 'done' : 'failed'
            // Closed before it handed anything in: that is not 「done」.
            if (status === 'failed') note = last?.status === 'failed' ? words : line.status === 'failed' ? 'line_failed' : 'closed'
        }
        return {
            id: r.id,
            status,
            byHand: r.slot_at < 0,
            plannedAt: r.slot_at < 0 ? null : r.slot_at,
            at: r.created_at,
            endedAt: status === 'running' ? null : over ? (last?.created_at ?? line.closed_at ?? line.updated_at) : r.updated_at,
            lineId: r.line_id,
            reportId: given.filter((d) => d.report_id).at(-1)?.report_id ?? null,
            note,
            summary: status === 'done' ? words : null,
            late: status === 'done' && doneAt(this.db, r) - r.created_at >= (this.any(r.schedule_id)?.max_minutes ?? DEFAULT_MAX_MINUTES) * 60_000,
        }
    }

    private openedAgainAt(r: RunRow): number {
        return (this.db.query("SELECT MIN(at) AS at FROM line_events WHERE line_id = ? AND type = 'line_status' AND json_extract(data, '$.transition') = 'reopen'").get(r.line_id!) as { at: number | null }).at ?? r.updated_at + 1
    }

    /** Change any part of a schedule. The next run is planned again only when its time or its switch changed. */
    patch(id: string, p: SchedulePatch): ScheduleRow {
        const cur = this.must(id)
        this.unmoved(cur, p)
        const now = this.kernel.clock.now()
        const timezone = p.timezone ?? cur.timezone
        const retimed = (p.cron !== undefined && p.cron !== cur.cron) || timezone !== cur.timezone
        // A one-time schedule keeps its clock time when only the timezone changes: 18:00 there, not the same instant.
        const wanted = p.cron ?? (isOnce(cur.cron) && timezone !== cur.timezone ? `@once ${instantToLocalTime(Date.parse(cur.cron.slice(6)), cur.timezone)}` : cur.cron)
        const cron = retimed ? checkedTiming(wanted, timezone, now) : cur.cron
        const enabled = p.enabled ?? cur.enabled === 1
        const turnedOn = enabled && cur.enabled !== 1
        const next = !enabled ? null : retimed || turnedOn || cur.next_run_at === null ? nextRun(cron, timezone, now) : cur.next_run_at
        if (enabled && (turnedOn || retimed) && next === null) {
            refuse('invalid_input', `Schedule ${id} has no next run: ${cron}.`, isOnce(cron) ? '这个时间已经过了，换一个时间' : '它没有时间，先给它定一个时间')
        }
        const who = this.assignee(cur, p)
        // Nobody to do it: it would run under whoever stands in. Both ways in are shut: switched on, and its employee taken off.
        if (enabled && !who.employee && (turnedOn || cur.employee_id)) refuse('invalid_input', `Schedule ${id} has no employee, so it cannot be on.`, NOBODY)
        const by = p.by ?? 'user', reports = p.reports === undefined ? cur.reports : p.reports ? 1 : 0
        if (by === 'employee' && cur.reports_by === 'user' && reports !== cur.reports) refuse('forbidden', `The user chose whether schedule ${id} reports.`, 'Leave report out. Only the user changes it, on the web page.')
        this.write(id, 'UPDATE schedules SET reports = ?, reports_by = ?, name = ?, enabled = ?, cron = ?, timezone = ?, prompt = ?, employee_id = ?, owner_line_id = ?, target_line_id = ?, next_run_at = ?, updated_at = ? WHERE id = ?',
            reports, p.reports === undefined || (by === 'employee' && cur.reports_by === 'user') ? cur.reports_by : p.reports === null ? null : by, p.name ?? cur.name, enabled ? 1 : 0, cron, timezone, p.prompt ?? cur.prompt, who.employee, who.owner, who.target, next, now, id)
        return this.get(id)!
    }

    /** Refuses an edit that began from something else than what is there now. The same change made twice is no conflict. */
    private unmoved(cur: ScheduleRow, p: SchedulePatch): void {
        const now = { name: cur.name, prompt: cur.prompt, cron: cur.cron, timezone: cur.timezone, employeeId: cur.employee_id }
        const keys = Object.keys(now) as (keyof typeof now)[], same = (k: keyof typeof now, v: string | null | undefined) => (v ?? '').trim() === (now[k] ?? '').trim()
        const moved = keys.find((k) => p.was?.[k] !== undefined && !same(k, p.was[k]))
        if (moved && !keys.every((k) => p[k] === undefined || same(k, p[k]))) refuse('conflict', `The ${moved} of schedule ${cur.id} changed since this edit began.`, `${MOVED[moved]}刚在别处改过`)
    }

    /** Does nothing run here now, whatever its switch says? The trial freeze leaves out some employees; the pause leaves out nobody. */
    held(employeeId: string | null): boolean {
        const s = this.rt.scheduler
        return this.kernel.flags.schedulesPaused || (s.instanceFrozen() && !(employeeId && s.frozenExceptIds().has(employeeId)))
    }

    /** Who does it, and on which lines, after a patch. */
    private assignee(cur: ScheduleRow, p: SchedulePatch): { employee: string | null; owner: string | null; target: string | null } {
        const employee = p.employeeId === undefined ? cur.employee_id : p.employeeId
        if (p.targetLineId !== undefined) {
            if (cur.mode !== 'main') refuse('invalid_input', 'Only a main-mode schedule has a target line.')
            if (!employee || this.rt.scheduler.store.spec(p.targetLineId)?.employee_id !== employee) refuse('invalid_input', `Line ${p.targetLineId} is not a line of this employee.`)
        }
        if (employee === cur.employee_id) return { employee, owner: cur.owner_line_id, target: p.targetLineId ?? cur.target_line_id }
        if (!employee) {
            if (cur.mode === 'main') refuse('invalid_input', 'A main-mode schedule needs an employee.', '它在员工的主对话里做，要有一位员工')
            return { employee: null, owner: null, target: null }
        }
        const main = this.rt.usages.resolve(USER, `employee/${employee}`)
        return { employee, owner: main, target: cur.mode === 'main' ? (p.targetLineId ?? main) : null }
    }

    /** Out of every list, and it fires no more. The row, its runs and what they made stay. A second call changes nothing. */
    remove(id: string): void {
        if (!this.any(id)) refuse('not_found', `Schedule ${id} not found.`)
        this.write(id, 'UPDATE schedules SET namespace = ?, updated_at = ? WHERE id = ? AND namespace = ?', deletedNs(this.kernel.namespace), this.kernel.clock.now(), id, this.kernel.namespace)
    }

    /** Takes a delete back. Times that went by meanwhile are not made up for; a one-time one that is over comes back switched off. */
    restore(id: string): ScheduleRow {
        const cur = this.any(id)
        if (!cur) refuse('not_found', `Schedule ${id} not found.`)
        if (cur.namespace === this.kernel.namespace) return cur
        const now = this.kernel.clock.now(), next = cur.enabled === 1 && cur.employee_id ? nextRun(cur.cron, cur.timezone, now) : null
        this.write(id, 'UPDATE schedules SET namespace = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?', this.kernel.namespace, next === null ? 0 : 1, next, now, id)
        return this.get(id)!
    }

    /** scheduleCreate: one row per request id (a retry returns the same schedule). New schedules start disabled by default. */
    create(i: {
        requestId: string
        employeeId: string
        name: string
        cron: string
        timezone: string
        prompt: string
        mode: 'isolated' | 'main'
        enabled: boolean
        ownerLineId: string | null
        targetLineId: string | null
        reports: boolean
        reportsBy: ScheduleRow['reports_by']
    }): ScheduleRow {
        const id = `sch_${hashToInt(`${this.kernel.namespace}:${i.requestId}`).toString(36).replace('-', 'n')}`
        const existing = this.any(id)
        if (existing?.namespace === this.kernel.namespace) return existing
        if (existing) refuse('conflict', `Schedule ${id} was made and deleted.`, '它建好后又删掉了')
        const now = this.kernel.clock.now()
        const cron = checkedTiming(i.cron, i.timezone, now), next = nextRun(cron, i.timezone, now)
        if (isOnce(cron) && next === null) refuse('invalid_input', `The time is over: ${cron}.`, '这个时间已经过了，换一个时间')
        const enabled = i.enabled && next !== null
        this.write(
            id,
            `INSERT INTO schedules (id, namespace, name, cron, timezone, enabled, mode, owner_line_id, target_line_id, employee_id, prompt, reports, reports_by, placement, next_run_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)`,
            id, this.kernel.namespace, i.name, cron, i.timezone, enabled ? 1 : 0, i.mode, i.ownerLineId, i.targetLineId, i.employeeId, i.prompt, i.reports ? 1 : 0, i.reportsBy, enabled ? next : null, now, now)
        return this.get(id)!
    }

    /** Claim one slot. Returns the run id, or null when the slot was already claimed. */
    private claim(s: ScheduleRow, slotAt: number, advance: boolean): string | null {
        const now = this.kernel.clock.now()
        return this.db.transaction(() => {
            const id = newId('run', now)
            const res = this.db
                .query(`INSERT OR IGNORE INTO schedule_runs (id, schedule_id, slot_at, status, created_at, updated_at) VALUES (?, ?, ?, 'claimed', ?, ?)`)
                .run(id, s.id, slotAt, now, now)
            if (advance) {
                // A one-time schedule has no next run: it switches itself off.
                const next = nextRun(s.cron, s.timezone, Math.max(now, slotAt))
                this.db.query('UPDATE schedules SET next_run_at = ?, enabled = ?, updated_at = ? WHERE id = ?').run(next, next === null ? 0 : 1, now, s.id)
            }
            if (res.changes || advance) tellSchedule(this.kernel, s.id)
            return res.changes === 1 ? id : null
        }).immediate()
    }

    /** Fire a claimed run. Idempotent: the line is opened with request id sched:<schedule>:<slot>. */
    private async fire(s: ScheduleRow, runId: string, slotAt: number, handedByUser = false): Promise<{ status: string; lineId: string | null }> {
        const now = () => this.kernel.clock.now()
        try {
            const res = await this.rt.usages.fireSchedule({
                scheduleId: s.id,
                slotAt,
                mode: s.mode,
                prompt: s.prompt,
                ownerLineId: s.owner_line_id,
                targetLineId: s.target_line_id,
                placement: JSON.parse(s.placement || '{}'),
                title: s.name,
                handedByUser,
                employeeId: s.employee_id,
            })
            if (res.skipped) {
                this.write(s.id, `UPDATE schedule_runs SET status = 'skipped', note = ?, updated_at = ? WHERE id = ?`, res.reason, now(), runId)
                return { status: 'skipped', lineId: null }
            }
            this.write(s.id, `UPDATE schedule_runs SET status = 'started', line_id = ?, updated_at = ? WHERE id = ?`, res.lineId, now(), runId)
            return { status: 'started', lineId: res.lineId }
        } catch (error) {
            this.write(s.id, `UPDATE schedule_runs SET status = 'failed', note = ?, updated_at = ? WHERE id = ?`, String(error).slice(0, 500), now(), runId)
            return { status: 'failed', lineId: null }
        }
    }

    async runNow(id: string, requestId: string): Promise<{ lineId: string | null; status: string }> {
        if (this.kernel.flags.schedulesPaused) return { lineId: null, status: 'paused' } // safety gate, see tick()
        const s = this.must(id)
        // Safety gate of the trial instance (contract .11): no schedule fires, not even by hand.
        if (this.kernel.flags.schedulesPaused) refuse('paused', 'Schedules are paused on this instance (MATEMIND_SCHEDULES_PAUSED).')
        // A manual run is a slot of its own, keyed by the request id so a retry runs once.
        const slotAt = -Math.abs(hashToInt(requestId))
        const runId = this.claim(s, slotAt, false)
        if (!runId) {
            const run = this.db.query<RunRow, [string, number]>('SELECT * FROM schedule_runs WHERE schedule_id = ? AND slot_at = ?').get(id, slotAt)!
            return { lineId: run.line_id, status: run.status }
        }
        return this.fire(s, runId, slotAt, true) // a run the user started by hand
    }

    /** While schedules are paused, a time that comes is passed over: when the pause ends each goes on with its next time, not all at once with what it missed. */
    private passOver(now: number): void {
        for (const s of this.db.query<ScheduleRow, [string, number]>('SELECT * FROM schedules WHERE namespace = ? AND enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?').all(this.kernel.namespace, now)) {
            const next = nextRun(s.cron, s.timezone, now)
            this.write(s.id, 'UPDATE schedules SET next_run_at = ?, enabled = ?, updated_at = ? WHERE id = ?', next, next === null ? 0 : 1, now, s.id)
        }
    }

    /**
     * Writes down that a started run is over, as runView reads it from its line. Nobody did:
     * each run stayed 'started', so a finished one was called late, was asked every hour why it stood still and answered again, and its
     * line and session were never put away. updated_at = when it ended, so the rules count from there. Also right before the user opens a
     * thing again (routes.ts): one that ended since the last tick would count as running once more.
     */
    settle(): void {
        for (const r of this.db.query<RunRow, []>(`SELECT r.* FROM schedule_runs r JOIN work_lines w ON w.id = r.line_id WHERE r.status = 'started' AND w.status IN ('delivered','closed','failed')`).all()) {
            const seen = this.runView(r)
            if (seen.status !== 'running') this.write(r.schedule_id, `UPDATE schedule_runs SET status = ?, note = ?, updated_at = ? WHERE id = ? AND status = 'started'`, seen.status, seen.note, seen.endedAt ?? this.kernel.clock.now(), r.id)
        }
    }

    /** One tick: fire due enabled schedules, then re-fire runs a crash left in 'claimed'. */
    async tick(now = this.kernel.clock.now()): Promise<number> {
        this.settle()
        // Safety gate (MATEMIND_SCHEDULES_PAUSED, kernel.flags): nothing fires on a trial instance.
        if (this.kernel.flags.schedulesPaused) { this.passOver(now); return 0 }
        let fired = 0
        const due = this.db
            .query<ScheduleRow, [string, number]>('SELECT * FROM schedules WHERE namespace = ? AND enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?')
            .all(this.kernel.namespace, now)
        for (const { id, next_run_at } of due) {
            // Read again: the runs before this one took time, and the user may have changed, stopped or deleted it.
            const s = this.get(id), slotAt = next_run_at!
            if (!s || s.enabled !== 1 || s.next_run_at !== slotAt) continue
            const runId = this.claim(s, slotAt, true)
            if (!runId) continue
            await this.fire(s, runId, slotAt)
            fired++
        }
        const stale = this.db
            .query<RunRow & { sid: string }, [number]>(`SELECT r.*, r.schedule_id AS sid FROM schedule_runs r WHERE r.status = 'claimed' AND r.updated_at <= ?`)
            .all(now - RECLAIM_MS)
        for (const r of stale) {
            const s = this.get(r.schedule_id)
            if (s) await this.fire(s, r.id, r.slot_at)
            else this.write(r.schedule_id, `UPDATE schedule_runs SET status = 'skipped', note = 'deleted', updated_at = ? WHERE id = ?`, now, r.id)
        }
        return fired
    }
}

function hashToInt(s: string): number {
    let h = 0
    for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
    return h === 0 ? 1 : h
}
