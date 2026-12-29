/**
 * MCP tools schedule_create and schedule_update: an employee's line manages the schedules of its own
 * employee. The owner is the employee of the calling line; another employee's schedule answers not_found.
 * New schedules start disabled (as the web form). MATEMIND_SCHEDULES_PAUSED and the trial freeze do not stop a create or
 * an update: they stop the firing (ScheduleRunner.tick and runNow), as for schedules made on the web page.
 */
import { parseCron } from '@matemind/protocol/schedules'
import type { Actor } from '@matemind/protocol/v2'
import type { McpRouter } from '../api/mcp'
import type { V2Kernel } from '../kernel/ports'
import { refuse } from './errors'
import type { LinesRuntime } from './runtime'
import type { ScheduleRow, ScheduleRunner } from './schedules'
import { refusing } from './tools'

const USER: Actor = { kind: 'user' }

/** The employee's own timezone (employees.timezone); null when unset or there is no employees table. */
export function employeeTimezone(kernel: V2Kernel, employeeId: string): string | null {
    try {
        return (kernel.db.query('SELECT timezone AS tz FROM employees WHERE namespace = ? AND id = ?').get(kernel.namespace, employeeId) as { tz: string | null } | null)?.tz || null
    } catch {
        return null
    }
}

function validTimezone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz })
        return true
    } catch {
        return false
    }
}

/** A cron the runner cannot parse is refused with its own text in the message. */
function checkCron(cron: string): void {
    try {
        parseCron(cron)
    } catch (error) {
        refuse('invalid_input', `Bad cron "${cron.slice(0, 100)}": ${error instanceof Error ? error.message : String(error)}`, 'Use 5 fields: minute hour day month weekday, for example "0 9 * * 1-5".')
    }
}

const view = (r: ScheduleRow) => ({ ok: true as const, schedule_id: r.id, enabled: r.enabled === 1, timezone: r.timezone, next_run_at: r.next_run_at })

export function registerScheduleTools(kernel: V2Kernel, rt: LinesRuntime, schedules: ScheduleRunner, mcp: McpRouter): void {
    /** The employee behind the calling line. A line without an employee has no schedules of its own. */
    const callerEmployee = (caller: Actor): { lineId: string; employeeId: string } => {
        if (caller.kind !== 'line') refuse('forbidden', 'This tool is for sessions that hold a line.')
        const employeeId = rt.scheduler.store.spec(caller.lineId)?.employee_id
        if (!employeeId) refuse('forbidden', 'Your line belongs to no employee, so it has no schedules.', 'Ask the main session of an employee, or the user on the web page.')
        return { lineId: caller.lineId, employeeId }
    }

    mcp.handle('schedule_create', async (caller, i) =>
        refusing(async () => {
            const { lineId, employeeId } = callerEmployee(caller)
            checkCron(i.cron)
            const timezone = i.timezone ?? employeeTimezone(kernel, employeeId) ?? 'Asia/Shanghai'
            if (!validTimezone(timezone)) refuse('invalid_input', `Unknown timezone ${timezone}.`, 'Use an IANA name such as Asia/Shanghai, or leave it out.')
            const main = rt.usages.resolve(USER, `employee/${employeeId}`)
            const row = schedules.create({
                // Scoped by the calling line: two lines with the same request id make two schedules.
                requestId: `mcp:${lineId}:${i.request_id}`,
                employeeId,
                name: i.name ?? i.prompt.slice(0, 40),
                cron: i.cron,
                timezone,
                prompt: i.prompt,
                mode: i.mode,
                enabled: i.enabled,
                ownerLineId: main,
                targetLineId: i.mode === 'main' ? main : null,
                reports: i.report ?? true,
                reportsBy: i.report === undefined ? null : 'employee',
            })
            return view(row)
        }),
    )

    mcp.handle('schedule_update', async (caller, i) =>
        refusing(async () => {
            const { employeeId } = callerEmployee(caller)
            if (i.enabled === undefined && i.cron === undefined && i.prompt === undefined && i.report === undefined) refuse('invalid_input', 'Nothing to change.', 'Give enabled, cron, prompt or report.')
            if (i.cron !== undefined) checkCron(i.cron)
            const cur = schedules.get(i.schedule_id)
            // Another employee's schedule looks the same as a missing one.
            if (!cur || cur.employee_id !== employeeId) refuse('not_found', `Your employee has no schedule ${i.schedule_id}.`, 'find kind=schedule lists the schedules.')
            return view(schedules.patch(cur.id, { enabled: i.enabled, cron: i.cron, prompt: i.prompt, reports: i.report, by: 'employee' }))
        }),
    )
}
