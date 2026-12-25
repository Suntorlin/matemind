/** Test fixtures for monitor and inbox tests: minimal rows in the line tables. */
import { Database } from 'bun:sqlite'
import { bootV2, type V2App } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { eventsModule } from '../events/module'
import { inboxModule } from '../inbox/module'
import { monitorModule } from './module'

export const T0 = Date.UTC(2026, 11, 21, 16, 0) // 2026-12-22 00:00 Asia/Shanghai
export const MIN = 60_000

export async function bootMonitor(): Promise<{ app: V2App; db: Database; clock: VirtualClock }> {
    const db = new Database(':memory:', { strict: true })
    const clock = new VirtualClock(T0)
    const app = await bootV2({ db, clock, modules: [eventsModule, inboxModule, monitorModule] })
    return { app, db, clock }
}

export function line(db: Database, id: string, opts: { kind?: string; parent?: string | null; root?: string; status?: string; at?: number; employee?: string } = {}): void {
    const at = opts.at ?? T0
    db.query('INSERT INTO work_lines (id, namespace, kind, parent_id, root_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        id,
        'default',
        opts.kind ?? 'clone',
        opts.parent ?? null,
        opts.root ?? opts.parent ?? id,
        opts.status ?? 'running',
        at,
        at,
    )
    if (opts.employee) db.query('INSERT INTO line_specs (line_id, namespace, employee_id) VALUES (?, ?, ?)').run(id, 'default', opts.employee)
}

let seq = 0
export function command(db: Database): string {
    const id = `cmd${++seq}`
    db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES (?, 'default', 'user', 'post', ?, 'h', ?)").run(id, id, T0)
    return id
}

export function queueItem(db: Database, id: string, lineId: string, status: string, at: number, roundId: string | null = null): void {
    db.query(
        `INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, scope, kind, text, status, round_id, created_at, updated_at)
         VALUES (?, 'default', ?, ?, ?, ?, 'chat:x', 'message', 't', ?, ?, ?, ?)`,
    ).run(id, command(db), lineId, lineId, lineId, status, roundId, at, at)
}

export function round(db: Database, id: string, lineId: string, status: string, at: number): void {
    db.query("INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at) VALUES (?, 'default', ?, ?, 1, 'chat:x', ?, ?)").run(
        id,
        lineId,
        `s-${id}`,
        status,
        at,
    )
}

export function pause(db: Database, lineId: string, at: number): void {
    db.query("INSERT INTO line_pause_holds (id, line_id, reason, by_actor, started_at) VALUES (?, ?, 'test', 'user', ?)").run(`h-${lineId}`, lineId, at)
}

export function count(db: Database, sql: string, ...args: (string | number)[]): number {
    return (db.query(sql).get(...args) as { n: number }).n
}
