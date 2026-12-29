/**
 * What an employee's removal means for its lines: open items go to another employee or close, schedules move or stop,
 * whoever waits for an answer hears about it, and the resident lines close. The identity context decides who leaves
 * and calls these in order; each step can run again after it broke off.
 */
import { LINE_KIND_REGISTRY, type Actor } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { getLinesRuntime } from './runtime'
import { tellSchedule } from './schedules'
import type { LineRow } from './store'

const USER: Actor = { kind: 'user' }
const SYSTEM: Actor = { kind: 'system', component: 'lines' }
const ACTIVE = `('opening','running','blocked','delivered')`

export class LineLeave {
    constructor(private readonly kernel: V2Kernel) {}

    private get s() {
        return getLinesRuntime(this.kernel).scheduler
    }

    /** The employee's main and key lines that are open. */
    private residents(employeeId: string): string[] {
        return this.kernel.db
            .query<{ id: string }, [string, string]>(`SELECT l.id FROM line_slots s JOIN work_lines l ON l.id = s.line_id WHERE s.namespace = ? AND s.employee_id = ? AND l.status IN ${ACTIVE}`)
            .all(this.kernel.namespace, employeeId)
            .map((r) => r.id)
    }

    /** Open items: the top lines of its work, each with everything under it. */
    items(employeeId: string): { id: string; title: string }[] {
        const homes = new Set(this.residents(employeeId))
        const own = this.kernel.db
            .query<LineRow, [string, string]>(`SELECT l.* FROM work_lines l JOIN line_specs s ON s.line_id = l.id WHERE l.namespace = ? AND s.employee_id = ? AND l.status IN ${ACTIVE} ORDER BY l.created_at`)
            .all(this.kernel.namespace, employeeId)
            .filter((l) => LINE_KIND_REGISTRY[l.kind].holdsSession && !homes.has(l.id) && l.kind !== 'main' && l.kind !== 'key')
        const ids = new Set(own.map((l) => l.id))
        return own
            .filter((l) => !this.s.store.ancestry(l.id).slice(1).some((a) => ids.has(a.id)))
            .map((l) => { const spec = this.s.store.spec(l.id); return { id: l.id, title: (spec?.title ?? spec?.brief ?? l.kind).slice(0, 200) } })
    }

    mainOf(employeeId: string): string | null {
        return this.s.store.slotLine(this.kernel.namespace, employeeId, 'main')
    }

    async ensureMain(employee: { id: string; createdAt: number }): Promise<void> {
        await this.s.ensureEmployeeMainLines([employee])
    }

    async hand(itemId: string, to: string, requestId: string): Promise<void> {
        await this.s.assignItem(USER, { requestId: `${requestId}:hand:${itemId}`, lineId: itemId, employeeId: to, mainLineId: this.mainOf(to), keepHolds: true })
    }

    async close(lineId: string, requestId: string): Promise<void> {
        await this.s.update(USER, { requestId: `${requestId}:close:${lineId}`, lineId, action: 'close', force: true, reason: 'employee removed' })
        // Finished, not paused: a hold left on it would read 「等你放开」 for ever. Only after the close, so nothing starts.
        for (const h of this.s.store.activeHoldsOn(this.s.store.subtree(lineId).filter((l) => l.status === 'closed' || l.status === 'failed').map((l) => l.id))) this.s.store.releaseHold(h.id, this.kernel.clock.now())
    }

    scheduleCount(employeeId: string): number {
        return this.schedules(employeeId).length
    }

    private schedules(employeeId: string): { id: string }[] {
        return this.kernel.db
            .query<{ id: string }, [string, string, string]>(
                `SELECT id FROM schedules WHERE namespace = ? AND (employee_id = ?
                 OR (employee_id IS NULL AND coalesce(target_line_id, owner_line_id) IN (SELECT line_id FROM line_slots WHERE employee_id = ?)))`,
            )
            .all(this.kernel.namespace, employeeId, employeeId)
    }

    /** Every schedule gets the new owner (null = nobody), so none points at a closed line. stop: it is also turned off. */
    moveSchedules(employeeId: string, to: string | null, stop: boolean): number {
        const main = to ? this.mainOf(to) : null, now = this.kernel.clock.now(), rows = this.schedules(employeeId)
        for (const { id } of rows) {
            this.kernel.db
                .query(`UPDATE schedules SET employee_id = ?, owner_line_id = ?, target_line_id = CASE WHEN mode = 'main' THEN ? ELSE target_line_id END,
                        enabled = CASE WHEN ? THEN 0 ELSE enabled END, next_run_at = CASE WHEN ? THEN NULL ELSE next_run_at END, updated_at = ? WHERE id = ?`)
                .run(to, main, main, stop ? 1 : 0, stop ? 1 : 0, now, id)
            tellSchedule(this.kernel, id)
        }
        return rows.length
    }

    /** Closes the main and key lines. Before that, everyone who asked this employee something hears that no answer comes. */
    async leave(employeeId: string, name: string, requestId: string): Promise<void> {
        const { db } = this.kernel, store = this.s.store
        for (const home of this.residents(employeeId)) {
            const inside = new Set(store.subtree(home).map((l) => l.id))
            const asked = db.query<LineRow, [string]>(`SELECT l.* FROM work_lines l JOIN line_specs s ON s.line_id = l.id WHERE s.assignee_line_id = ? AND l.status IN ${ACTIVE}`).all(home).filter((l) => !inside.has(l.id))
            for (const l of asked) {
                await this.close(l.id, requestId)
                const parent = l.parent_id ? store.line(l.parent_id) : null
                if (l.kind !== 'ask' || !parent || parent.status === 'closed' || parent.status === 'failed') continue
                const question = (store.spec(l.id)?.title ?? '').slice(0, 80)
                await this.s.post(SYSTEM, { requestId: `${requestId}:gone:${l.id}`, to: [parent.id], kind: 'notice', workLineId: parent.id, senderLabel: 'Matemind', text: `[Matemind] The user removed employee ${name}. Your ask ${l.id} (${question}) gets no answer. Ask another employee, or decide yourself.` })
            }
            // A closed line in a group would make every later message to the group fail.
            for (const m of db.query<{ line_id: string }, [string]>(`SELECT line_id FROM line_members WHERE member_line_id = ? AND left_at IS NULL`).all(home)) this.s.removeMember(m.line_id, home)
            // Work it sent out that the user gave to somebody else since goes on, under the one who does it.
            for (const l of store.subtree(home)) {
                const owner = l.parent_id === home && LINE_KIND_REGISTRY[l.kind].holdsSession ? store.spec(l.id)?.employee_id : null
                if (owner && owner !== employeeId && this.mainOf(owner)) await this.hand(l.id, owner, requestId)
            }
            await this.close(home, requestId)
        }
    }
}
