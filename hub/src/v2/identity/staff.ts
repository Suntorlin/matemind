/**
 * 新建和删除员工. The v1 employee service writes the files and the row; this adds what v2 needs
 * around it: a folder that belongs to the machine, the role, the settings, the main line. Removing keeps the row
 * (status retired, name with 「已删除」), so its reports, memories and finished work still say whose they were.
 */
import { posix } from 'node:path'
import type { Refusal, RefusalCode } from '@matemind/protocol/v2'
import { allowedWorkdirRoots, workdirRefusal } from '../kernel/workdirs'
import type { V2Kernel } from '../kernel/ports'
import { act } from '../inbox/store'
import { LineRefusal } from '../lines/errors'
import { LineLeave } from '../lines/leave'
import { isGone, setRoleLine, type IdentityFiles, type IdentityQueries } from './queries'
import { OVERSEER_NAME, OVERSEER_ROLE, positionOf, setPosition, SUPERVISOR_AGENTS, SUPERVISOR_NAME, SUPERVISOR_SOUL } from './roles'

/** The session layer (v1): machines, and the employee service that reaches the files on a machine. */
export interface StaffHost {
    machines(): { id: string; name: string; online: boolean; homeDir: string | null }[]
    /** Files on the machine, then the row. Throws when the machine did not do it; then there is no row. */
    create(input: { name: string; machineId: string; directory: string; homePath: string; model: string | null; soul: (text: string) => string }): Promise<{ id: string; createdAt: number }>
    identity(id: string): Promise<{ soul: string; agents: string }>
}

const hosts = new WeakMap<V2Kernel, StaffHost>()
/** Called once by the hub at boot. Without it (drills) nobody can be created; removing still works. */
export const connectStaffHost = (kernel: V2Kernel, host: StaffHost): void => { hosts.set(kernel, host) }

type Row = { id: string; name: string; status: string; created_at: number }
type Work = { to: 'close' } | { to: 'hand'; employeeId: string } | null
const no = (code: RefusalCode, message: string): Refusal => ({ ok: false, code, message })

/** A name as one folder: no separators, no leading dots. */
const segment = (name: string) => name.replace(/[/\\:*?"<>|\p{Cc}]/gu, '').replace(/^[.\s]+/, '').trim().slice(0, 60)

/**
 * Where the folders of new employees go on a machine. Machine and folder are a pair (LineScheduler.effectivePlacement):
 * the allowed root that lies in this machine's own home folder, never a root of another machine.
 */
export function rootOn(homeDir: string | null, roots: string[] | null, used: string[]): string | null {
    const inside = (dir: string, root: string) => dir === root || dir.startsWith(`${root}/`)
    // Where the employees on this machine are already, the most common first.
    const count = used.map((d) => posix.dirname(d)).reduce((m, d) => m.set(d, (m.get(d) ?? 0) + 1), new Map<string, number>())
    const common = [...count].sort((a, b) => b[1] - a[1]).map(([d]) => d).find((d) => !roots || roots.some((r) => inside(d, r)))
    if (!roots) return common ?? (homeDir ? posix.join(homeDir, 'Matemind') : null)
    return (homeDir ? roots.find((r) => inside(r, homeDir)) : undefined) ?? common ?? null
}

export class Staff {
    private readonly leaving: LineLeave
    /** Creates in flight or done, by request id: a click sent twice makes one employee. */
    private readonly created = new Map<string, Promise<unknown>>()

    constructor(private readonly kernel: V2Kernel, private readonly q: IdentityQueries, private readonly files: IdentityFiles) {
        this.leaving = new LineLeave(kernel)
    }

    private row(id: string): Row | null {
        return this.kernel.db.query('SELECT id, name, status, created_at FROM employees WHERE namespace = ? AND id = ?').get(this.kernel.namespace, id) as Row | null
    }

    private roots(): string[] | null {
        return allowedWorkdirRoots(process.env.MATEMIND_ALLOWED_WORKDIRS)
    }

    machines() {
        const list = hosts.get(this.kernel)?.machines() ?? [], roots = this.roots()
        const used = this.kernel.db.query('SELECT machine_id, directory FROM employees WHERE namespace = ? AND status = ?').all(this.kernel.namespace, 'active') as { machine_id: string; directory: string }[]
        const wanted = process.env.MATEMIND_V2_DEFAULT_MACHINE
        const first = list.find((m) => m.online && m.id === wanted) ?? list.find((m) => m.online)
        return {
            items: list
                .map((m) => ({ id: m.id, name: m.name, online: m.online, isDefault: m === first, folder: rootOn(m.homeDir, roots, used.filter((u) => u.machine_id === m.id && u.directory).map((u) => u.directory)) }))
                .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, 'zh')),
        }
    }

    create(input: { name: string; role: string; machineId: string; model: string | null; effort: string | null; requestId: string }) {
        const before = this.created.get(input.requestId) as ReturnType<Staff['createOnce']> | undefined
        if (before) return before
        const run = this.createOnce(input)
        this.created.set(input.requestId, run)
        // Only a success is kept: after a refusal the same request may try again.
        const forget = () => this.created.delete(input.requestId)
        run.then((r) => { if (!r.ok) forget(); else (setTimeout(forget, 30 * 60_000) as { unref?: () => void }).unref?.() }, forget)
        return run
    }

    private async createOnce(input: { name: string; role: string; machineId: string; model: string | null; effort: string | null }, soul?: string) {
        const host = hosts.get(this.kernel), { db, namespace } = this.kernel
        const name = input.name.trim().replace(/\s+/g, ' '), folder = segment(name)
        const machine = this.machines().items.find((m) => m.id === input.machineId)
        if (!host || !machine) return no('unavailable', '这台机器不在了，换一台')
        if (!folder) return no('invalid_input', '名字里要有字，换一个')
        if (db.query('SELECT 1 FROM employees WHERE namespace = ? AND lower(name) = lower(?)').get(namespace, name)) return no('conflict', `已经有一位叫「${name}」的员工，换个名字`)
        if (!machine.online) return no('unavailable', `「${machine.name}」没连上。员工的文件要放在那台机器上，等它连上，或者换一台`)
        if (!machine.folder) return no('unavailable', `「${machine.name}」上还没有给员工用的文件夹，换一台`)

        // A removed employee keeps its folders, so the same name gets new ones.
        const free = (taken: (path: string) => boolean, path: string) => { let p = path; for (let i = 2; taken(p); i++) p = `${path}-${i}`; return p }
        const directory = free((p) => !!db.query('SELECT 1 FROM employees WHERE machine_id = ? AND directory = ?').get(machine.id, p), posix.join(machine.folder, folder))
        const homePath = free((p) => !!db.query('SELECT 1 FROM employees WHERE namespace = ? AND home_path = ?').get(namespace, p), `Matemind/员工/${folder.replace(/\s+/g, '-')}`)
        if (workdirRefusal(directory, this.roots())) return no('invalid_input', '这个名字不能当文件夹名，换一个')

        let made: { id: string; createdAt: number }
        try {
            made = await host.create({ name, machineId: machine.id, directory, homePath, model: input.model, soul: (text) => soul ?? setRoleLine(text, input.role) })
        } catch (error) {
            console.warn(`[v2 identity] employee not created on ${machine.id}: ${error instanceof Error ? error.message : String(error)}`)
            return no('unavailable', `没能在「${machine.name}」上放好他的文件，什么都没有建`)
        }
        // From here on the employee exists: what fails below is repaired by a tick or a change in its settings.
        await this.mirror(host, made.id, homePath, input.role)
        if (input.effort || input.model) this.q.employeePatch(made.id, { ...(input.effort ? { effort: input.effort } : {}), ...(input.model ? { model: input.model } : {}) })
        // Now and not with the next tick: the page opens its dialogue at once. A frozen instance puts its trial hold on it.
        await this.leaving.ensureMain(made)
        return { ok: true as const, card: this.q.employeeGet(made.id)!.card }
    }

    private nextFill = 0
    /**
     * A new install has a 主管 and a 小哈. At boot it has no machine, so they are made
     * by the first tick that sees one online; before, the supervisor came only with a hub restart and 小哈 never.
     * Only an instance whose active employees are all 主管 or 小哈 (none at all, or one of the two made already) is filled:
     * an instance with employees of its own is never touched, nobody is made twice and no row is changed.
     */
    async ensureDefaults(now: number): Promise<void> {
        const { db, namespace } = this.kernel
        if (now < this.nextFill || !hosts.has(this.kernel)) return
        this.nextFill = now + 5_000
        const missing = (['supervisor', 'overseer'] as const).filter((p) => !db.query('SELECT 1 FROM employee_roles WHERE namespace = ? AND position = ?').get(namespace, p))
        const ownStaff = (db.query(`SELECT count(*) AS n FROM employees e WHERE e.namespace = ? AND e.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM employee_roles r WHERE r.namespace = e.namespace AND r.employee_id = e.id AND r.position IN ('supervisor','overseer'))`).get(namespace) as { n: number }).n
        if (!missing.length || ownStaff > 0) { this.nextFill = now + 60_000; return }
        const machine = this.machines().items.find((m) => m.online && m.folder)
        if (!machine) return
        for (const position of missing) {
            const boss = position === 'supervisor', name = boss ? SUPERVISOR_NAME : OVERSEER_NAME
            const made = await this.createOnce({ name, role: boss ? '' : OVERSEER_ROLE, machineId: machine.id, model: null, effort: null }, boss ? SUPERVISOR_SOUL : undefined)
            if (!made.ok) { this.nextFill = now + 60_000; console.warn(`[v2 identity] ${name} not created: ${made.message}`); return }
            const row = db.query("SELECT id, home_path FROM employees WHERE namespace = ? AND name = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(namespace, name) as { id: string; home_path: string } | null
            if (!row) return
            setPosition(db, namespace, row.id, position, now)
            if (boss) try { this.files.write?.(row.home_path, 'AGENTS.md', SUPERVISOR_AGENTS) } catch { /* the machine has a general one */ }
        }
    }

    /** The hub shows the role from its own copy of the identity files. On the machine of the hub it is the same file. */
    private async mirror(host: StaffHost, id: string, homePath: string, role: string): Promise<void> {
        try {
            const live = await host.identity(id).catch(() => null)
            this.files.write?.(homePath, 'SOUL.md', live?.soul || setRoleLine(this.files.read(homePath, 'SOUL.md'), role))
            if (live?.agents && this.files.read(homePath, 'AGENTS.md') === null) this.files.write?.(homePath, 'AGENTS.md', live.agents)
        } catch (error) {
            console.warn(`[v2 identity] no hub copy of the identity files of ${id}: ${error instanceof Error ? error.message : String(error)}`)
        }
    }

    /** asks: every open question with the line it came from (desk route askList). */
    preview(id: string, asks: { employeeId: string | null; lineId: string | null }[]) {
        const e = this.row(id)
        if (!e || isGone(e.status)) return no('not_found', '这位员工已经不在了')
        const items = this.leaving.items(id), store = this.kernel.db.query('WITH RECURSIVE up(id, parent) AS (SELECT id, parent_id FROM work_lines WHERE id = ? UNION ALL SELECT w.id, w.parent_id FROM work_lines w JOIN up ON w.id = up.parent) SELECT id FROM up')
        const ids = new Set(items.map((i) => i.id))
        const mine = asks.filter((a) => a.employeeId === id)
        const withItems = mine.filter((a) => a.lineId && (store.all(a.lineId) as { id: string }[]).some((l) => ids.has(l.id))).length
        return { removable: positionOf(this.kernel.db, this.kernel.namespace, id) === 'staff', items, schedules: this.leaving.scheduleCount(id), asks: { withItems, other: mine.length - withItems }, ...this.q.kept(id) }
    }

    async remove(id: string, input: { name: string; work: Work; requestId: string }) {
        const { db, namespace } = this.kernel, e = this.row(id)
        if (!e) return no('not_found', '这位员工已经不在了')
        const again = isGone(e.status), position = positionOf(db, namespace, id)
        if (position !== 'staff') return no('forbidden', position === 'overseer' ? '小哈不能删除' : '主管不能删除')
        if (!again && input.name.trim() !== e.name) return no('invalid_input', `名字对不上，要输入「${e.name}」`)

        const items = this.leaving.items(id), schedules = this.leaving.scheduleCount(id), { work } = input
        if (!work && (items.length || schedules)) return no('conflict', `${e.name}手上还有事，先选交给谁，或者一起关掉`)
        const to = work?.to === 'hand' ? this.row(work.employeeId) : null
        if (work?.to === 'hand') {
            if (!to || to.id === id || isGone(to.status) || to.status !== 'active') return no('conflict', '接手的员工不在了，换一位')
            if (positionOf(db, namespace, to.id) === 'overseer') return no('conflict', '小哈不接活，换一位员工')
            await this.leaving.ensureMain({ id: to.id, createdAt: to.created_at })
        }

        // 1. The work. Until all of it has moved the employee stays, so a refusal in the middle loses nothing.
        let done = 0
        for (const item of items) {
            try {
                if (to) await this.leaving.hand(item.id, to.id, input.requestId)
                else await this.leaving.close(item.id, input.requestId)
                done++
            } catch (error) {
                if (!(error instanceof LineRefusal)) throw error
                console.warn(`[v2 identity] ${id} not removed, item ${item.id}: ${error.message}`)
                return no('conflict', `「${item.title.slice(0, 30)}」没能交给${to?.name ?? '别人'}，${done ? `前面 ${done} 件交过去了，` : ''}${e.name}还在`)
            }
        }
        const supervisor = db.query("SELECT employee_id AS id FROM employee_roles WHERE namespace = ? AND position = 'supervisor'").get(namespace) as { id: string } | null
        this.leaving.moveSchedules(id, to?.id ?? supervisor?.id ?? null, !to)

        // 2. The employee, before its main line closes: a tick opens a new main line for everyone who is active.
        db.transaction(() => {
            if (!again) {
                const taken = db.query('SELECT 1 FROM employees WHERE namespace = ? AND name = ?')
                let name = `${e.name}（已删除）`
                for (let i = 2; taken.get(namespace, name); i++) name = `${e.name}（已删除 ${i}）`
                db.query("UPDATE employees SET status = 'retired', name = ?, webhook_slug = NULL, main_session_id = NULL, pinned = NULL, sort_order = NULL, updated_at = ? WHERE namespace = ? AND id = ?").run(name, this.kernel.clock.now(), namespace, id)
            }
            // 3. Questions and faults nobody is left to act on. What it delivered stays in the inbox until it is read.
            const open = db.query("SELECT id FROM inbox_items WHERE namespace = ? AND employee_id = ? AND status IN ('open','seen') AND kind IN ('decision','fault','violation')").all(namespace, id) as { id: string }[]
            for (const i of open) act(this.kernel, i.id, { action: 'dismiss' })
            db.query("UPDATE issues SET status = 'closed', closed_at = ?, updated_at = ? WHERE namespace = ? AND employee_id = ? AND status = 'open'").run(this.kernel.clock.now(), this.kernel.clock.now(), namespace, id)
        })()
        await this.leaving.leave(id, e.name, input.requestId)
        return { ok: true as const, handed: to ? done : 0, closed: to ? 0 : done, schedules }
    }
}
