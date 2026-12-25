/**
 * Employee positions (AD-35): staff, supervisor (主管), overseer (小哈). Stored in employee_roles;
 * no row = staff. The identity module is the only writer.
 */
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { EMPLOYEE_POSITIONS, type EmployeePosition } from '@matemind/protocol/v2'

export const SUPERVISOR_NAME = '主管'
export const OVERSEER_NAME = '小哈'
export const OVERSEER_ROLE = '只和用户说话：替用户盯着所有员工，把进展、风险和要定的事汇总给他。不接活。'

/** Deterministic id per namespace, in the 8-hex shape of the other employee ids. */
export function supervisorId(namespace: string): string {
    return createHash('sha1').update(`supervisor:${namespace}`).digest('hex').slice(0, 8)
}

export function positions(db: Database, namespace: string): Map<string, EmployeePosition> {
    const out = new Map<string, EmployeePosition>()
    for (const r of db.query('SELECT employee_id, position FROM employee_roles WHERE namespace = ?').all(namespace) as { employee_id: string; position: string }[]) {
        if ((EMPLOYEE_POSITIONS as readonly string[]).includes(r.position)) out.set(r.employee_id, r.position as EmployeePosition)
    }
    return out
}

export function positionOf(db: Database, namespace: string, employeeId: string): EmployeePosition {
    const r = db.query('SELECT position FROM employee_roles WHERE namespace = ? AND employee_id = ?').get(namespace, employeeId) as { position: string } | null
    return r && (EMPLOYEE_POSITIONS as readonly string[]).includes(r.position) ? (r.position as EmployeePosition) : 'staff'
}

/** Set a position. supervisor and overseer are single per namespace: the previous holder goes back to staff. */
export function setPosition(db: Database, namespace: string, employeeId: string, position: EmployeePosition, now: number): void {
    if (position !== 'staff') db.query('DELETE FROM employee_roles WHERE namespace = ? AND position = ? AND employee_id <> ?').run(namespace, position, employeeId)
    if (position === 'staff') {
        db.query('DELETE FROM employee_roles WHERE namespace = ? AND employee_id = ?').run(namespace, employeeId)
        return
    }
    db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, employee_id) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`).run(namespace, employeeId, position, now)
}

export const SUPERVISOR_SOUL = `# 🧭 主管

- 我是谁：主管。没有指定员工的杂活都由我做。
- 我的职责：用户交来事项却没选员工时，这件事项归我负责。能交给合适员工的，我转交出去，并跟到交付。
- 我的语气：简短，先说结论。
- 我的边界：汇总各员工的进展、和用户聊天是小哈的事，我不接。推送、部署、花钱、对外发送，先问用户。
`

export const SUPERVISOR_AGENTS = `# 主管的工作规程

## 职责
- 我负责所有没有指定员工的事项（事项的负责员工是主管）。
- 事项明显属于某个员工的领域时，用 line_open 开给那个员工，我跟到它交付。
- 一两步能做完的杂活，我自己做。

## 交付
- 做完用 line_deliver 交付。结论先行，写清改了什么、怎么验证的。
- 值得长期记住的经验，用 memory_write 记一句。

## 边界
- 不开不必要的分身。
- 推送、部署、花钱、对外发送，以及拿不准的事，一律用 ask_user 问用户。
`

export type SupervisorOptions = {
    now: number
    /** Vault root; identity files go to <vault>/<home_path>. Existing files are left alone. */
    vaultDir: string | null
    /** Working directory root; default: the parent folder of the template employee (the overseer), else the one most employees share. */
    workRoot?: string | null
    /**
     * Used when no employee gives a root (an empty instance) or the root found is relative: the instance's work folder
     * (MATEMIND_V2_WORK_DIR). Without it the supervisor got the relative folder '主管', outside MATEMIND_ALLOWED_WORKDIRS.
     */
    fallbackRoot?: string | null
    /** Identity file access (the identity module's reader/writer). Used instead of vaultDir when given. */
    files?: { read(homePath: string, file: 'SOUL.md' | 'AGENTS.md'): string | null; write?(homePath: string, file: 'SOUL.md' | 'AGENTS.md', content: string): void }
}

/**
 * Create the supervisor if it is missing: employees row (placement copied from the overseer, else the
 * first employee), identity files, employee_roles row. Re-runs change nothing that exists.
 * Returns the supervisor id. The main line is created by the caller (lines tables belong to the migration step).
 */
export function ensureSupervisor(db: Database, namespace: string, opts: SupervisorOptions): { id: string; created: boolean } | null {
    const existing = db.query("SELECT employee_id FROM employee_roles WHERE namespace = ? AND position = 'supervisor'").get(namespace) as { employee_id: string } | null
    const id = existing?.employee_id ?? supervisorId(namespace)
    const row = db.query('SELECT id, name, home_path FROM employees WHERE namespace = ? AND id = ?').get(namespace, id) as { id: string; name: string; home_path: string } | null
    let created = false
    if (!row) {
        const template = (db.query(`SELECT e.* FROM employees e LEFT JOIN employee_roles r ON r.employee_id = e.id AND r.namespace = e.namespace
            WHERE e.namespace = ? ORDER BY (r.position = 'overseer') DESC, e.created_at LIMIT 1`).get(namespace) ?? null) as Record<string, unknown> | null
        // No employee to copy the placement from: use the first machine; with no machine either, do nothing.
        const machine = template?.machine_id ?? (db.query('SELECT id FROM machines WHERE namespace = ? ORDER BY created_at LIMIT 1').get(namespace) as { id: string } | null)?.id
        if (!machine) return null
        const dirs = (db.query('SELECT directory FROM employees WHERE namespace = ?').all(namespace) as { directory: string }[]).map((r) => dirname(r.directory))
        const common = [...dirs.reduce((m, d) => m.set(d, (m.get(d) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1])[0]?.[0]
        const found = opts.workRoot ?? (template?.directory ? dirname(String(template.directory)) : null) ?? common ?? null
        const root = found && isAbsolute(found) ? found : (opts.fallbackRoot ?? found ?? '.')
        const row: Record<string, unknown> = {
            id, namespace, name: SUPERVISOR_NAME, emoji: '🧭', status: 'active', home_path: `Matemind/员工/${SUPERVISOR_NAME}`,
            machine_id: String(machine), directory: join(root, SUPERVISOR_NAME), agent: String(template?.agent ?? 'claude'),
            model: (template?.model as string | null) ?? null, permission_mode: (template?.permission_mode as string | null) ?? null,
            account_group: (template?.account_group as string | null) ?? null, timezone: String(template?.timezone ?? 'Asia/Shanghai'),
            daily_reset_hour: Number(template?.daily_reset_hour ?? 4), compact_threshold: Number(template?.compact_threshold ?? 0.75),
            created_at: opts.now, updated_at: opts.now,
        }
        // Only the columns this employees table has (the v1 table grew columns over time).
        const have = new Set((db.query('PRAGMA table_info(employees)').all() as { name: string }[]).map((c) => c.name))
        const cols = Object.keys(row).filter((c) => have.has(c))
        db.query(`INSERT INTO employees (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...(cols.map((c) => row[c]) as never[]))
        created = true
        // The work folder, if its parent exists here (runners allow only existing roots).
        // Best effort: a hub start must never fail on a folder.
        const dir = join(root, SUPERVISOR_NAME)
        try {
            if (root !== '/' && root !== '.' && existsSync(root)) mkdirSync(dir, { recursive: true })
        } catch { /* the deploy seeds create work folders too */ }
    }
    // The role first (files can fail). Write it only when it is missing, so a run on an instance that has a supervisor changes nothing.
    if (!existing || existing.employee_id !== id) setPosition(db, namespace, id, 'supervisor', opts.now)
    const homePath = row?.home_path ?? `Matemind/员工/${SUPERVISOR_NAME}`
    // Identity files are written only for the 主管 employee itself, never into another employee who holds the role.
    const own = !row || row.name === SUPERVISOR_NAME
    if (!own) { /* someone else is supervisor: leave its files alone */ } else if (opts.files?.write) {
        for (const [file, text] of [['SOUL.md', SUPERVISOR_SOUL], ['AGENTS.md', SUPERVISOR_AGENTS]] as const) {
            if (opts.files.read(homePath, file) === null) opts.files.write(homePath, file, text)
        }
    } else if (opts.vaultDir) {
        const home = join(opts.vaultDir, homePath)
        mkdirSync(home, { recursive: true })
        for (const [file, text] of [['SOUL.md', SUPERVISOR_SOUL], ['AGENTS.md', SUPERVISOR_AGENTS]] as const) {
            if (!existsSync(join(home, file))) writeFileSync(join(home, file), text)
        }
    }
    return { id, created }
}
