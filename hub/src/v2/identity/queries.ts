/**
 * Identity context read models: employee cards and details, reports, me.
 * Read-only SQL over the shared database: the
 * employee card aggregates line, memory and issue state into one view, so it reads those
 * tables but never writes them.
 */
import { blobsOf } from '../../blobs/blobStore'
import { restorePage } from '../../blobs/pageMedia'
import { dutyText } from '../plan/duty'
import { areaRows, readAreas, telling, withMoved, type Person } from '../plan/areas'
import { isAsleep } from '../lines/sleep'
import { changesOf } from '../kernel/changes'
import { putOff, untilBack } from '../inbox/store'
import { allowedWorkdirRoots, workdirRefusal } from '../kernel/workdirs'
import type { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Delivery, Line, MemoryEntry } from '@matemind/protocol/v2'
import { agentOfModel } from '@matemind/protocol/v2'
import { REPORT_KIND_SQL, type ReportKind } from './reportKind'
import { positionOf } from './roles'

/** Reads an employee's SOUL.md / AGENTS.md. Default: a local vault directory. */
export interface IdentityFiles {
    read(homePath: string, file: 'SOUL.md' | 'AGENTS.md'): string | null
    write?(homePath: string, file: 'SOUL.md' | 'AGENTS.md', content: string): void
}

export function vaultFiles(root: string | null): IdentityFiles {
    return {
        read(homePath, file) {
            const base = isAbsolute(homePath) ? homePath : root ? join(root, homePath) : null
            if (!base) return null
            const p = join(base, file)
            return existsSync(p) ? readFileSync(p, 'utf8') : null
        },
        write(homePath, file, content) {
            const base = isAbsolute(homePath) ? homePath : root ? join(root, homePath) : null
            if (!base) throw new Error('MATEMIND_VAULT_DIR is not set')
            mkdirSync(base, { recursive: true })
            writeFileSync(join(base, file), content)
        },
    }
}

const ACTIVE = "('opening','running','blocked','delivered')"

/** employees.status of an employee the user removed (v1 word: retired). The row stays: old work and reports keep the name. */
export const GONE = ['retired', 'archived'] as const
const GONE_SQL = "('retired','archived')"
export const isGone = (status: string): boolean => (GONE as readonly string[]).includes(status)

type EmployeeRow = { id: string; name: string; emoji: string | null; status: string; home_path: string; machine_id: string; sort_order: number | null; pinned: number | null; created_at: number }

/** Set the role line of SOUL.md: replace the "我是谁" bullet, or add one under the title. */
export function setRoleLine(soul: string | null, role: string): string {
    const line = `- 我是谁：${role.replace(/\s+/g, ' ').trim()}`
    if (!soul) return `${line}\n`
    const lines = soul.split('\n')
    const i = lines.findIndex((l) => /^\s*-?\s*我是谁[:：]/.test(l))
    if (i >= 0) { lines[i] = line; return lines.join('\n') }
    const h = lines.findIndex((l) => l.startsWith('# '))
    lines.splice(h >= 0 ? h + 1 : 0, 0, ...(h >= 0 ? ['', line] : [line]))
    return lines.join('\n')
}

/** One line from SOUL.md: the "我是谁" bullet, else the first bullet or sentence. */
export function roleLine(soul: string | null): string | null {
    if (!soul) return null
    const lines = soul.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('（') && !l.startsWith('<!--'))
    const who = lines.find((l) => /我是谁[:：]/.test(l)) ?? lines.find((l) => l.startsWith('- ')) ?? lines[0]
    if (!who) return null
    const text = who.replace(/^-\s*/, '').replace(/^我是谁[:：]\s*/, '').replace(/[（(]我猜[^）)]*[）)]/g, '').trim()
    return text.length > 80 ? `${text.slice(0, 79)}…` : text || null
}

export function rowToLine(r: Record<string, unknown>): Line {
    return {
        id: r.id as Line['id'], namespace: r.namespace as string, kind: r.kind as Line['kind'], parentId: (r.parent_id as Line['parentId']) ?? null,
        rootId: r.root_id as Line['rootId'], upstream: r.upstream as Line['upstream'], status: r.status as Line['status'],
        statusVersion: Number(r.status_version), expectedDelivery: r.expected_delivery as Line['expectedDelivery'],
        currentSessionId: (r.current_session_id as Line['currentSessionId']) ?? null, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
        closedAt: r.closed_at == null ? null : Number(r.closed_at),
    }
}

function rowToDelivery(r: Record<string, unknown>): Delivery {
    const arr = (v: unknown) => { try { const x = JSON.parse(String(v ?? '[]')); return Array.isArray(x) ? x.map(String) : [] } catch { return [] } }
    return {
        id: r.id as Delivery['id'], namespace: r.namespace as string, commandId: (r.command_id as string | null) ?? null, lineId: r.line_id as Delivery['lineId'],
        toLineId: (r.to_line_id as Delivery['toLineId']) ?? null, kind: r.kind as Delivery['kind'], status: r.status as Delivery['status'],
        verdict: (r.verdict as Delivery['verdict']) ?? null, text: String(r.text), reportId: (r.report_id as string | null) ?? null, links: arr(r.links), memories: arr(r.memories),
        fromSessionId: (r.from_session_id as Delivery['fromSessionId']) ?? null, fromBindingVersion: r.from_binding_version == null ? null : Number(r.from_binding_version),
        sourceRef: (r.source_ref as string | null) ?? null, queueId: (r.queue_id as string | null) ?? null, late: Number(r.late) === 1,
        acceptance: r.acceptance as Delivery['acceptance'], createdAt: Number(r.created_at), decidedAt: r.decided_at == null ? null : Number(r.decided_at),
    }
}

export function rowToMemory(r: Record<string, unknown>): MemoryEntry {
    const json = <T>(v: unknown, d: T): T => { try { return JSON.parse(String(v)) as T } catch { return d } }
    return {
        id: r.id as MemoryEntry['id'], namespace: r.namespace as string, text: String(r.text), coordinates: json(r.coordinates, {}), facets: json(r.facets, {}),
        maturity: r.maturity as MemoryEntry['maturity'], origin: r.origin as MemoryEntry['origin'], sourceRefs: json(r.source_refs, []),
        version: Number(r.version), validFrom: Number(r.valid_from), validTo: r.valid_to == null ? null : Number(r.valid_to), status: r.status as MemoryEntry['status'],
        tier: r.tier as MemoryEntry['tier'], pinned: Number(r.pinned) === 1, support: Number(r.support), recallCount: Number(r.recall_count), usedCount: Number(r.used_count),
        createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
    }
}

/** A page with a picture missing is looked at again after this. */
const GAP_MS = 5_000

/** A machine with no machine_state event yet counts as online if its row was touched this recently. */
export const MACHINE_FRESH_MS = 2 * 60_000

export class IdentityQueries {
    constructor(private readonly db: Database, private readonly ns: string, private readonly files: IdentityFiles, private readonly now: () => number = () => Date.now()) {}

    /** For the cards of a whole list. An instance without the machines table has none. */
    private isThere(machineId: string | null): boolean {
        if (!machineId) return false
        try { return changesOf(this.db).cached('machinesOnline', this.now(), () => this.machineOnline()).get(machineId) === true } catch { return false }
    }

    /**
     * Online state per machine. machines.active is never reset to 0 by v1 (the hub keeps presence in
     * memory), so the source is the newest machine_state event, which the socket layer writes on every
     * connect and disconnect (the same source as the 运行情况 page). A machine with no event yet falls
     * back to active=1 with active_at within MACHINE_FRESH_MS.
     */
    machineOnline(): Map<string, boolean> {
        const out = new Map<string, boolean>()
        const now = this.now()
        for (const m of this.db.query('SELECT id, active, active_at FROM machines WHERE namespace = ?').all(this.ns) as { id: string; active: number | null; active_at: number | null }[]) {
            const fresh = m.active === 1 && m.active_at != null && now - m.active_at <= MACHINE_FRESH_MS
            if (fresh) changesOf(this.db).until(m.active_at! + MACHINE_FRESH_MS + 1)
            out.set(m.id, fresh)
        }
        const events = this.db.query(`SELECT json_extract(e.data, '$.machineId') AS machine_id, json_extract(e.data, '$.online') AS online
            FROM line_events e JOIN (SELECT json_extract(data, '$.machineId') AS mid, MAX(id) AS last FROM line_events WHERE namespace = ? AND type = 'machine_state' GROUP BY mid) t ON e.id = t.last`)
            .all(this.ns) as { machine_id: string; online: number | boolean | null }[]
        for (const e of events) out.set(String(e.machine_id), e.online === 1 || e.online === true)
        return out
    }

    /** The user's order of the staff: pinned first, then as dragged, then the ones never dragged, oldest first. */
    private employees(): EmployeeRow[] {
        return this.db.query(`SELECT id, name, emoji, status, home_path, machine_id, sort_order, pinned, created_at FROM employees
            WHERE namespace = ? AND status NOT IN ${GONE_SQL} ORDER BY coalesce(pinned, 0) DESC, coalesce(sort_order, 1e9), created_at`).all(this.ns) as EmployeeRow[]
    }

    private employee(id: string): EmployeeRow | null {
        return (this.db.query('SELECT id, name, emoji, status, home_path, machine_id, sort_order, pinned, created_at FROM employees WHERE namespace = ? AND id = ?').get(this.ns, id) as EmployeeRow | null) ?? null
    }

    card(e: EmployeeRow) {
        const main = this.db.query(`SELECT w.id, w.current_session_id FROM line_slots s JOIN work_lines w ON w.id = s.line_id
            WHERE s.namespace = ? AND s.employee_id = ? AND s.slot_key = 'main'`).get(this.ns, e.id) as { id: string; current_session_id: string | null } | null
        // The main line's active hold (the newest one when there are several, as the lines context does): its reason is shown as pauseReason.
        const hold = main ? (this.db.query('SELECT reason FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 1').get(main.id) as { reason: string } | null) : null
        const paused = !!hold
        const working = !!this.db.query(`SELECT 1 FROM line_rounds r JOIN line_specs s ON s.line_id = r.destination_line_id
            WHERE s.employee_id = ? AND r.status IN ('claimed','sent','running') LIMIT 1`).get(e.id)
        const now = this.now()
        untilBack(this.db, this.ns, now)
        const waiting = !!this.db.query(`SELECT 1 FROM inbox_items i WHERE i.namespace = ? AND i.employee_id = ? AND i.kind = 'decision' AND i.status IN ('open','seen') AND NOT ${putOff('i', '?')} LIMIT 1`).get(this.ns, e.id, now)
        // No session is no reason to say 离线: the first word starts one. Only a machine that is not there is.
        const state = paused ? 'paused' : working ? 'working' : waiting ? 'waiting_user' : main?.current_session_id || this.isThere(e.machine_id) ? 'idle' : 'offline'
        // Domains: from the employee's active memories and lines, most used first.
        const domains = (this.db.query(`SELECT v, sum(n) AS n FROM (
                SELECT d.value AS v, count(*) AS n FROM memory_entry_tags e JOIN memory_entry_tags d ON d.memory_id = e.memory_id AND d.kind = 'coord' AND d.key = 'domain'
                JOIN memory_entries m ON m.id = e.memory_id AND m.status = 'active'
                WHERE e.kind = 'coord' AND e.key = 'employee' AND e.value = ? GROUP BY d.value
                UNION ALL
                SELECT json_extract(s.coordinates, '$.domain') AS v, count(*) AS n FROM line_specs s JOIN work_lines w ON w.id = s.line_id
                WHERE s.employee_id = ? AND w.status IN ${ACTIVE} AND json_extract(s.coordinates, '$.domain') IS NOT NULL GROUP BY v
            ) GROUP BY v ORDER BY n DESC, v LIMIT 5`).all(e.id, e.id) as { v: string }[]).map((r) => r.v)
        const resident = this.db.query(`SELECT count(*) AS n FROM memory_entries m JOIN memory_entry_tags t ON t.memory_id = m.id AND t.kind = 'coord' AND t.key = 'employee' AND t.value = ?
            WHERE m.status = 'active' AND m.tier = 'resident'`).get(e.id) as { n: number }
        const limit = (this.db.query("SELECT inject_limit AS n FROM address_layers WHERE key = 'employee'").get() as { n: number } | null)?.n ?? 20
        const latest = this.db.query(`SELECT m.text FROM memory_entries m JOIN memory_entry_tags t ON t.memory_id = m.id AND t.kind = 'coord' AND t.key = 'employee' AND t.value = ?
            WHERE m.status = 'active' ORDER BY m.updated_at DESC, m.id LIMIT 1`).get(e.id) as { text: string } | null
        const open = this.db.query(`SELECT count(*) AS n FROM work_lines w JOIN line_specs s ON s.line_id = w.id
            WHERE s.employee_id = ? AND w.kind NOT IN ('main','key') AND w.status IN ${ACTIVE} AND NOT (w.status = 'delivered' AND w.upstream = 'line')`).get(e.id) as { n: number }
        return {
            id: e.id, name: e.name, avatar: e.emoji, role: roleLine(this.files.read(e.home_path, 'SOUL.md')), machineId: e.machine_id, mainLineId: main?.id ?? null,
            state: state as 'idle' | 'working' | 'waiting_user' | 'offline' | 'paused', domains, residentUsed: resident.n, residentLimit: limit,
            latestMemory: latest?.text ?? null, openItems: open.n,
            position: positionOf(this.db, this.ns, e.id),
            pauseReason: state === 'paused' ? (hold?.reason ?? null) : null,
            settings: this.settings(e.id),
            pinned: e.pinned === 1,
            sortOrder: e.sort_order,
            createdAt: e.created_at,
            ...(main && isAsleep(this.db, main.id) ? { asleep: true } : {}),
            ...(isGone(e.status) ? { gone: true } : {}),
        }
    }

    employeeList() {
        const gone = this.db.query(`SELECT id, name FROM employees WHERE namespace = ? AND status IN ${GONE_SQL} ORDER BY created_at`).all(this.ns) as { id: string; name: string }[]
        return { items: this.employees().map((e) => this.card(e)), ...(gone.length ? { gone } : {}) }
    }

    /** How much of an employee stays when it is removed: its reports and its active memories. */
    kept(id: string): { reports: number; memories: number } {
        const n = (sql: string, ...args: string[]) => (this.db.query(sql).get(...args) as { n: number }).n
        return {
            reports: n(`SELECT count(*) AS n FROM (${IdentityQueries.REPORT_SELECT} WHERE r.namespace = ? AND (s.employee_id = ? OR json_extract(CASE WHEN json_valid(r.metadata) THEN r.metadata END, '$.v1.employeeId') = ?))`, this.ns, id, id),
            memories: n(`SELECT count(*) AS n FROM memory_entries m JOIN memory_entry_tags t ON t.memory_id = m.id AND t.kind = 'coord' AND t.key = 'employee' AND t.value = ? WHERE m.namespace = ? AND m.status = 'active'`, id, this.ns),
        }
    }

    employeeGet(id: string) {
        const e = this.employee(id)
        if (!e) return null
        const items = (this.db.query(`SELECT w.*, s.title, s.legacy_ref AS spec_legacy_ref FROM work_lines w JOIN line_specs s ON s.line_id = w.id
            WHERE s.employee_id = ? AND w.kind NOT IN ('main','key') AND (w.parent_id IS NULL OR w.parent_id IN (SELECT line_id FROM line_slots WHERE employee_id = ?))
            AND w.status IN ${ACTIVE} ORDER BY w.updated_at DESC LIMIT 50`).all(id, id) as Record<string, unknown>[]).map((r) => this.itemSummary(r, e.id, e.name))
        const recent = (this.db.query(`SELECT m.* FROM memory_entries m JOIN memory_entry_tags t ON t.memory_id = m.id AND t.kind = 'coord' AND t.key = 'employee' AND t.value = ?
            WHERE m.status IN ('active','candidate') ORDER BY m.updated_at DESC, m.id LIMIT 20`).all(id) as Record<string, unknown>[]).map(rowToMemory)
        const issues = (this.db.query(`SELECT id, text, count, updated_at FROM issues WHERE namespace = ? AND employee_id = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 10`)
            .all(this.ns, id) as { id: string; text: string; count: number; updated_at: number }[]).map((r) => ({ id: r.id, text: r.text, count: r.count, updatedAt: r.updated_at }))
        return {
            card: this.card(e),
            identity: { soul: this.files.read(e.home_path, 'SOUL.md') ?? '', agents: this.files.read(e.home_path, 'AGENTS.md') ?? '' },
            items, recentMemories: recent, issues,
        }
    }

    /** Everybody with what they answer for, for the one table (plan/areas.ts). */
    people(): Person[] {
        return this.employees().map((e) => ({
            id: e.id, name: e.name, position: positionOf(this.db, this.ns, e.id),
            duty: dutyText(this.files.read(e.home_path, 'SOUL.md') ?? ''), areas: readAreas(this.files.read(e.home_path, 'AGENTS.md') ?? ''),
        }))
    }

    /**
     * The user gave a thing with these words to somebody else: what it is about goes to the one who has it now, and away from the one
     * who had it. In the file of the employee, so it can be read and deleted there. Only for a move the user made.
     */
    moved(words: string, from: string | null, to: string): void {
        if (!this.files.write || from === to) return
        const people = this.people(), said = (p: Person) => `${p.name} ${p.areas.list.map((a) => [a.area, a.example, ...a.words].join(' ')).join(' ')}`.toLowerCase()
        if (people.find((p) => p.id === to)?.position !== 'staff') return
        // A word that others are given things with, or that names what somebody answers for, tells nobody apart.
        const given = this.db.query(`SELECT count(DISTINCT coalesce(s.employee_id, p.final_employee_id)) AS n FROM plan_parts p LEFT JOIN line_specs s ON s.line_id = p.final_line_id
            WHERE p.namespace = ? AND p.run_at IS NOT NULL AND instr(lower(p.words), lower(?)) > 0 AND coalesce(s.employee_id, p.final_employee_id) NOT IN (?, ?)`)
        const add = telling(words, (w) => people.some((p) => said(p).includes(w.toLowerCase())) || (given.get(this.ns, w, to, from ?? '') as { n: number }).n >= 2)
        if (!add.length) return
        for (const [id, change] of [[to, { add }], [from, { drop: add }]] as const) {
            const home = this.employees().find((e) => e.id === id)?.home_path
            const agents = home ? this.files.read(home, 'AGENTS.md') : null
            const next = home && agents !== null ? withMoved(agents, change) : null
            if (home && next !== null) this.files.write(home, 'AGENTS.md', next)
        }
    }

    /** Name and identity files of one employee, for the start of its sessions. */
    whoIs(id: string): { id: string; name: string; soul: string; agents: string } | null {
        const e = this.employee(id)
        return e ? { id: e.id, name: e.name, soul: this.files.read(e.home_path, 'SOUL.md') ?? '', agents: this.files.read(e.home_path, 'AGENTS.md') ?? '' } : null
    }

    /**
     * .26.17: the role line, and the session settings. model, directory and timezone live in the employees table
     * (the lines context reads them when it starts a session); effort lives in employee_settings. null clears one.
     * A directory outside MATEMIND_ALLOWED_WORKDIRS is refused before anything is written.
     */
    employeePatch(id: string, patch: { role?: string; model?: string | null; directory?: string | null; timezone?: string | null; effort?: string | null }) {
        const e = this.employee(id)
        if (!e) return null
        if (patch.directory) {
            const refusal = workdirRefusal(patch.directory, allowedWorkdirRoots(process.env.MATEMIND_ALLOWED_WORKDIRS))
            if (refusal) return { ok: false as const, code: 'invalid_input' as const, message: refusal, next: 'Pick a folder under MATEMIND_ALLOWED_WORKDIRS.' }
        }
        if (patch.role !== undefined) {
            if (!this.files.write) throw new Error('identity files are read-only here')
            this.files.write(e.home_path, 'SOUL.md', setRoleLine(this.files.read(e.home_path, 'SOUL.md'), patch.role))
        }
        const now = Date.now()
        this.db.transaction(() => {
            for (const col of ['model', 'directory', 'timezone'] as const) {
                // directory and timezone are NOT NULL in the v1 table: cleared means '' (the lines context reads '' as unset).
                const v = patch[col] === null && col !== 'model' ? '' : patch[col]
                if (v !== undefined) this.db.query(`UPDATE employees SET ${col} = ?, updated_at = ? WHERE namespace = ? AND id = ?`).run(v, now, this.ns, id)
            }
            // The model says who runs it; the column follows, so an old way of starting takes the same program.
            if (patch.model !== undefined) {
                try { this.db.query('UPDATE employees SET agent = ? WHERE namespace = ? AND id = ?').run(agentOfModel(patch.model) ?? 'claude', this.ns, id) } catch { /* an old fixture table */ }
            }
            if (patch.effort !== undefined) {
                this.db.query(`INSERT INTO employee_settings (namespace, employee_id, think_effort, updated_at) VALUES (?, ?, ?, ?)
                    ON CONFLICT(namespace, employee_id) DO UPDATE SET think_effort = excluded.think_effort, updated_at = excluded.updated_at`).run(this.ns, id, patch.effort, now)
            }
        })()
        return { ok: true as const, card: this.card(e) }
    }

    private settings(id: string) {
        // Read defensively: test fixtures and older databases may lack a column or the v2 table.
        const one = <T>(sql: string, ...args: string[]): T | null => {
            try {
                return (this.db.query(sql).get(...args) as T | null) ?? null
            } catch {
                return null
            }
        }
        const row = one<{ model: string | null; directory: string | null; timezone: string | null }>('SELECT model, directory, timezone FROM employees WHERE namespace = ? AND id = ?', this.ns, id)
        const effort = one<{ e: string | null }>('SELECT think_effort AS e FROM employee_settings WHERE namespace = ? AND employee_id = ?', this.ns, id)?.e ?? null
        return { model: row?.model || null, directory: row?.directory || null, timezone: row?.timezone || null, effort: effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null }
    }

    find(kind: 'line' | 'employee' | 'machine' | 'report' | 'schedule', query: string | undefined, limit: number) {
        const like = `%${query ?? ''}%`
        type Row = { id: string; title: string | null; state: string | null }
        let rows: Row[]
        switch (kind) {
            case 'line':
                rows = this.db.query(`SELECT w.id, coalesce(s.title, w.kind) AS title, w.status AS state FROM work_lines w LEFT JOIN line_specs s ON s.line_id = w.id
                    WHERE w.namespace = ? AND coalesce(s.title, '') LIKE ? ORDER BY w.status IN ${ACTIVE} DESC, w.updated_at DESC LIMIT ?`).all(this.ns, like, limit) as Row[]
                break
            case 'employee':
                rows = areaRows(this.people(), query).slice(0, limit).map(({ id, row }) => ({ id, title: row, state: this.card(this.employee(id)!).state }))
                break
            case 'machine': {
                const online = this.machineOnline()
                rows = (this.db.query(`SELECT id, coalesce(json_extract(metadata, '$.displayName'), json_extract(metadata, '$.host'), id) AS title
                    FROM machines WHERE namespace = ? AND title LIKE ? ORDER BY updated_at DESC`).all(this.ns, like) as { id: string; title: string }[])
                    .map((m) => ({ id: m.id, title: m.title, state: online.get(m.id) ? 'online' : 'offline' }))
                    .sort((a, b) => Number(b.state === 'online') - Number(a.state === 'online'))
                    .slice(0, limit)
                break
            }
            case 'report':
                rows = this.db.query(`SELECT id, title, status AS state FROM reports WHERE namespace = ? AND title LIKE ? ORDER BY updated_at DESC LIMIT ?`).all(this.ns, like, limit) as Row[]
                break
            case 'schedule':
                rows = this.db.query(`SELECT id, name AS title, CASE WHEN enabled = 1 THEN 'enabled' ELSE 'paused' END AS state FROM schedules WHERE namespace = ? AND name LIKE ? ORDER BY name LIMIT ?`).all(this.ns, like, limit) as Row[]
                break
        }
        return { items: rows.map((r) => ({ ref: `${kind}/${r.id}`, title: r.title ?? '', state: r.state })) }
    }

    get(ref: string): { ref: string; detail: Record<string, unknown> } | null {
        const m = /^(line|employee|machine|report|schedule)\/(.+)$/.exec(ref.trim())
        if (!m) return null
        const [, kind, id] = m as unknown as [string, string, string]
        const json = (v: unknown) => { try { return JSON.parse(String(v)) } catch { return v } }
        switch (kind) {
            case 'employee': {
                const d = this.employeeGet(id)
                return d ? { ref, detail: { card: d.card, items: d.items.map((i) => ({ ref: `line/${i.line.id}`, title: i.title, status: i.line.status, paused: i.paused })), issues: d.issues } } : null
            }
            case 'line': {
                const r = this.db.query('SELECT w.*, s.employee_id, s.title, s.brief, s.goal, s.acceptance, s.coordinates, s.placement FROM work_lines w LEFT JOIN line_specs s ON s.line_id = w.id WHERE w.namespace = ? AND w.id = ?').get(this.ns, id) as Record<string, unknown> | null
                if (!r) return null
                const holds = this.db.query('SELECT id, reason, started_at FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL').all(id)
                const children = this.db.query('SELECT id, kind, status FROM work_lines WHERE parent_id = ? ORDER BY created_at').all(id)
                return { ref, detail: { line: rowToLine(r), employeeId: r.employee_id ?? null, title: r.title ?? null, brief: r.brief ?? null, goal: r.goal ?? null, acceptance: r.acceptance ?? null, coordinates: json(r.coordinates), placement: json(r.placement), holds, children } }
            }
            case 'machine': {
                const r = this.db.query('SELECT id, metadata, active, active_at, updated_at FROM machines WHERE namespace = ? AND id = ?').get(this.ns, id) as Record<string, unknown> | null
                if (!r) return null
                const md = (json(r.metadata) ?? {}) as Record<string, unknown>
                return { ref, detail: { id: r.id, displayName: md.displayName ?? null, host: md.host ?? null, platform: md.platform ?? null, online: this.machineOnline().get(String(r.id)) ?? false, activeAt: r.active_at ?? null } }
            }
            case 'report': {
                const d = this.reportGet(id)
                return d ? { ref, detail: { ...d.summary, markdown: d.markdown.length > 8000 ? `${d.markdown.slice(0, 8000)}\n…（截断）` : d.markdown } } : null
            }
            case 'schedule': {
                const r = this.db.query('SELECT * FROM schedules WHERE namespace = ? AND id = ?').get(this.ns, id) as Record<string, unknown> | null
                return r ? { ref, detail: { ...r, enabled: r.enabled === 1, placement: json(r.placement) } } : null
            }
        }
        return null
    }

    private itemSummary(r: Record<string, unknown>, employeeId: string, employeeName: string) {
        const id = r.id as string
        const paused = !!this.db.query(`WITH RECURSIVE up(id, parent) AS (SELECT id, parent_id FROM work_lines WHERE id = ?
            UNION ALL SELECT w.id, w.parent_id FROM work_lines w JOIN up ON w.id = up.parent)
            SELECT 1 FROM line_pause_holds h JOIN up ON h.line_id = up.id WHERE h.released_at IS NULL LIMIT 1`).get(id)
        const kids = this.db.query(`SELECT count(*) AS n, sum(status IN ('opening','running','blocked')) AS a FROM work_lines WHERE parent_id = ?`).get(id) as { n: number; a: number | null }
        const last = this.db.query('SELECT * FROM deliveries WHERE line_id = ? ORDER BY created_at DESC LIMIT 1').get(id) as Record<string, unknown> | null
        return {
            line: rowToLine(r), title: (r.title as string | null) ?? '', employeeId, employeeName, paused,
            childCount: kids.n, activeChildCount: kids.a ?? 0, lastDelivery: last ? rowToDelivery(last) : null,
            lastActivityAt: Math.max(Number(r.updated_at), last ? Number(last.created_at) : 0),
            legacyRef: (r.spec_legacy_ref as string | null | undefined) ?? null,
        }
    }

    /** Employee of a report: the line bound to its session, else metadata.v1.employeeId (migrated reports). */
    private reportSummary(r: { id: string; title: string; status: string | null; updated_at: number; session_id: string | null; metadata: string | null; line_id: string | null; line_employee: string | null; token: string | null; kind: ReportKind; created_at: number; bound: string | null }) {
        let v1Emp: string | null = null
        try { v1Emp = (JSON.parse(r.metadata ?? 'null') as { v1?: { employeeId?: string } } | null)?.v1?.employeeId ?? null } catch {}
        return { id: r.id, title: r.title, kind: r.kind, lineId: r.line_id, employeeId: r.line_employee ?? v1Emp, shareToken: r.token, status: r.status, updatedAt: r.updated_at, ...(r.bound ? { writtenAt: r.created_at } : {}) }
    }

    // The line of a report: the delivery that carries it (migrated v1 reports have no session), else the line bound to its session.
    private static readonly REPORT_SELECT = `SELECT r.id, r.title, r.status, r.created_at, r.updated_at, r.session_id, r.metadata, b.line_id AS bound,
            coalesce(d.line_id, b.line_id) AS line_id, s.employee_id AS line_employee, ${REPORT_KIND_SQL} AS kind,
            (SELECT token FROM report_shares sh WHERE sh.report_id = r.id AND sh.revoked_at IS NULL ORDER BY sh.created_at DESC LIMIT 1) AS token
        FROM reports r
        LEFT JOIN deliveries d ON d.id = (SELECT d2.id FROM deliveries d2 WHERE d2.report_id = r.id ORDER BY d2.created_at LIMIT 1)
        LEFT JOIN line_bindings b ON b.session_id = r.session_id AND b.id = (SELECT b2.id FROM line_bindings b2 WHERE b2.session_id = r.session_id ORDER BY b2.bound_at DESC LIMIT 1)
        LEFT JOIN line_specs s ON s.line_id = coalesce(d.line_id, b.line_id)`

    reportList(q: { cursor?: string; limit: number; q?: string; employeeId?: string; lineId?: string; kind?: 'delivery' | 'material' | 'all'; refs?: string }) {
        if (q.refs !== undefined) return { items: this.reportsAt(q.refs.split(',').filter(Boolean).slice(0, 200)), nextCursor: null }
        // +: for one line its few reports are looked up, not every report in the order of the list.
        const where: string[] = [q.lineId ? '+r.namespace = ?' : 'r.namespace = ?']
        const args: (string | number)[] = [this.ns]
        // q: a title fragment, or exactly a share token (revoked ones too) of the report.
        if (q.q) { where.push('(r.title LIKE ? OR r.id IN (SELECT report_id FROM report_shares WHERE token = ?))'); args.push(`%${q.q}%`, q.q) }
        if (q.kind && q.kind !== 'all') { where.push(`(${REPORT_KIND_SQL}) = ?`); args.push(q.kind) }
        if (q.employeeId) { where.push("(s.employee_id = ? OR json_extract(CASE WHEN json_valid(r.metadata) THEN r.metadata END, '$.v1.employeeId') = ?)"); args.push(q.employeeId, q.employeeId) }
        if (q.lineId) {
            // The line and its whole subtree: a report delivered on any of them, or written by a session bound to one.
            const tree = 'WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT w.id FROM work_lines w JOIN tree ON w.parent_id = tree.id)'
            // First the few reports this can be about, through indexes: the rule itself looks at every report there is.
            where.push(`r.id IN (${tree} SELECT d3.report_id FROM deliveries d3 WHERE d3.line_id IN (SELECT id FROM tree) AND d3.report_id IS NOT NULL
                UNION SELECT r3.id FROM reports r3 WHERE r3.session_id IN (SELECT b3.session_id FROM line_bindings b3 WHERE b3.line_id IN (SELECT id FROM tree)))`)
            args.push(q.lineId)
            where.push(`(r.id IN (${tree} SELECT d3.report_id FROM deliveries d3 WHERE d3.line_id IN (SELECT id FROM tree) AND d3.report_id IS NOT NULL)
                OR b.line_id IN (${tree} SELECT id FROM tree))`)
            args.push(q.lineId, q.lineId)
        }
        if (q.cursor) {
            const [t, id] = decodeCursor(q.cursor)
            where.push('(r.updated_at < ? OR (r.updated_at = ? AND r.id < ?))'); args.push(t, t, id)
        }
        const rows = this.db.query(`${IdentityQueries.REPORT_SELECT} WHERE ${where.join(' AND ')} ORDER BY r.updated_at DESC, r.id DESC LIMIT ?`).all(...args, q.limit + 1) as Parameters<IdentityQueries['reportSummary']>[0][]
        const more = rows.length > q.limit
        const page = rows.slice(0, q.limit)
        const tail = page[page.length - 1]
        return { items: page.map((r) => this.reportSummary(r)), nextCursor: more && tail ? encodeCursor(tail.updated_at, tail.id) : null }
    }

    /** The reports these refs mean (ids or share tokens, revoked ones too), newest first. What is not here is left out. */
    private reportsAt(refs: string[]) {
        const asked = new Map<string, string[]>()
        for (const ref of new Set(refs)) {
            const id = (this.db.query('SELECT id FROM reports WHERE namespace = ? AND id = ?').get(this.ns, ref) as { id: string } | null)?.id
                ?? (this.db.query('SELECT report_id AS id FROM report_shares WHERE token = ? ORDER BY created_at DESC LIMIT 1').get(ref) as { id: string } | null)?.id
            if (id) asked.set(id, [...(asked.get(id) ?? []), ref])
        }
        if (!asked.size) return []
        const rows = this.db.query(`${IdentityQueries.REPORT_SELECT} WHERE r.namespace = ? AND r.id IN (${[...asked].map(() => '?').join(',')}) ORDER BY r.updated_at DESC, r.id DESC`).all(this.ns, ...asked.keys()) as Parameters<IdentityQueries['reportSummary']>[0][]
        return rows.map((r) => ({ ...this.reportSummary(r), refs: asked.get(r.id)! }))
    }

    /** :id is a report id or one of its share tokens (revoked ones too: the route needs a login). */
    reportGet(idOrToken: string) {
        const sel = `${IdentityQueries.REPORT_SELECT} WHERE r.namespace = ? AND r.id = ?`
        let r = this.db.query(sel).get(this.ns, idOrToken) as Parameters<IdentityQueries['reportSummary']>[0] | null
        if (!r) {
            const sh = this.db.query('SELECT report_id FROM report_shares WHERE token = ? ORDER BY created_at DESC LIMIT 1').get(idOrToken) as { report_id: string } | null
            if (sh) r = this.db.query(sel).get(this.ns, sh.report_id) as typeof r
        }
        if (!r) return null
        const id = r.id
        const md = this.db.query('SELECT markdown FROM reports WHERE id = ?').get(id) as { markdown: string }
        const page = this.db.query('SELECT html FROM report_pages WHERE report_id = ?').get(id) as { html: string } | null
        const html = page ? restorePage(page.html, blobsOf(this.db)) : null
        // The file of a picture is not there. It may come back (a backup, the trash), and no table says so.
        if (html?.includes(';matemind-blob,sha256:')) changesOf(this.db).until(this.now() + GAP_MS)
        return { summary: this.reportSummary(r), markdown: md.markdown, html }
    }
}

export function encodeCursor(t: number, id: string): string {
    return Buffer.from(JSON.stringify([t, id])).toString('base64url')
}

export function decodeCursor(c: string): [number, string] {
    try {
        const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as [number, string]
        if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'string') return v
    } catch {}
    return [Number.MAX_SAFE_INTEGER, '￿']
}
