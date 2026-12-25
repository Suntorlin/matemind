/**
 * What the drill needs from the lines context, and read-only views of the v2 tables.
 * The lines module provides the scheduler on the kernel;
 * until then resolveLines() names what is missing instead of failing somewhere deep.
 */
import type { Database } from 'bun:sqlite'
import type { Actor, SchedulerPort } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'

/**
 * What the drill calls: kernel.scheduler only (SchedulerPort, shared/src/v2/drill.ts), plus the
 * three extras lines puts on it for drills (open, drain, isPaused). Session presence reaches the
 * scheduler through kernel.liveness, which the drill module overrides.
 * Groups have no public join/post path yet, so `usages` comes from the lines runtime (groups only).
 */
export type DrillLines = SchedulerPort & {
    open(actor: Actor, input: Record<string, unknown>): Promise<{ lineId: string } & Record<string, unknown>>
    drain(): Promise<void>
    isPaused(lineId: string): boolean
    usages?: UsagesLike
}

export interface UsagesLike {
    ensureChat(groupId: string, title?: string): Promise<string>
    joinChat(chatLineId: string, memberLineId: string): void
    chatPost(i: { groupId: string; messageId: string; text: string; mentions: string[] | 'all'; senderLabel?: string; from?: Actor }): Promise<{ queueIds: string[] }>
    onGroupSay(fn: (e: { groupId: string; chatLineId: string; fromLineId: string; text: string; requestId: string }) => void): void
}

async function groupUsages(kernel: V2Kernel): Promise<UsagesLike | undefined> {
    try {
        const spec = new URL('../lines/runtime.ts', import.meta.url).href
        const mod = (await import(spec)) as { getLinesRuntime?: (k: V2Kernel) => { usages?: UsagesLike } }
        return mod.getLinesRuntime?.(kernel).usages
    } catch {
        return undefined
    }
}

export async function resolveLines(kernel: V2Kernel): Promise<DrillLines> {
    const p = kernel.scheduler as unknown as Partial<DrillLines> | undefined
    let provided = false
    try {
        provided = !!p && 'onReady' in p && 'tick' in p && 'open' in p
    } catch {}
    if (!provided) throw new Error("drill: kernel.scheduler is not provided (the lines module must wiring.provide('scheduler', …))")
    const port = p as DrillLines
    return Object.assign(Object.create(port) as DrillLines, { usages: await groupUsages(kernel) })
}

type Row = Record<string, unknown>
const q = (db: Database, sql: string, ...a: unknown[]) => db.query(sql).all(...(a as never[])) as Row[]

function ancestorsOf(db: Database, lineId: string): string[] {
    const out: string[] = []
    let cur: string | null = lineId
    while (cur && out.length < 10) {
        out.push(cur)
        cur = (db.query('SELECT parent_id FROM work_lines WHERE id=?').get(cur) as { parent_id: string | null } | null)?.parent_id ?? null
    }
    return out
}
function pausedBySql(db: Database, lineId: string): boolean {
    const chain = ancestorsOf(db, lineId)
    return !!db.query(`SELECT 1 FROM line_pause_holds WHERE released_at IS NULL AND line_id IN (${chain.map(() => '?').join(',')})`).get(...chain)
}

/** Snapshot for the consistency invariant. Same shape as the reference hub's. */
export function snapshot(db: Database, kernel: V2Kernel, lines?: DrillLines | null) {
    const isPaused: (id: string) => boolean = lines ? (id) => lines.isPaused(id) : (id) => pausedBySql(db, id)
    return {
        now: kernel.clock.now(),
        lines: q(db, 'SELECT id, kind, parent_id, status, current_session_id FROM work_lines'),
        bindings: q(db, 'SELECT * FROM line_bindings WHERE unbound_at IS NULL'),
        activeRounds: q(db, `SELECT * FROM line_rounds WHERE status IN ('claimed','sent','running')`),
        uncertainRounds: q(db, `SELECT * FROM line_rounds WHERE status='uncertain'`),
        openQueue: q(db, `SELECT id, destination_line_id, control_line_id, kind, status, scope, reply_target, round_id, text FROM line_queue WHERE status IN ('pending','enqueued','running')`).map((r) => ({
            ...r,
            paused: isPaused(String(r.control_line_id)) || isPaused(String(r.destination_line_id)),
        })),
        activeHolds: q(db, 'SELECT * FROM line_pause_holds WHERE released_at IS NULL'),
        openSpawns: q(db, `SELECT * FROM spawn_operations WHERE status IN ('requested','started')`),
        deliveries: q(db, 'SELECT id, line_id, to_line_id, kind, late FROM deliveries'),
        /** L10 (AD-35): each line's owner and its root's owner. */
        owners: (() => {
            try {
                return q(db, `SELECT w.id, w.kind, w.parent_id, w.root_id, s.employee_id, rs.employee_id AS root_employee_id
                              FROM work_lines w LEFT JOIN line_specs s ON s.line_id = w.id LEFT JOIN line_specs rs ON rs.line_id = w.root_id`)
            } catch {
                return null
            }
        })(),
        /** Every queue row that joined a round: batching checks (one scope and one reply target per round). */
        roundItems: q(db, `SELECT q.round_id, r.status AS round_status, r.scope AS round_scope, q.id AS queue_id, q.scope, q.reply_target, q.destination_line_id, q.status, substr(q.text, 1, 80) AS text
                           FROM line_queue q JOIN line_rounds r ON r.id = q.round_id ORDER BY r.created_at, q.created_at`),
    }
}

/** Cheap change detector for the settle loop: row counts per status across the line tables. */
export function fingerprint(db: Database): string {
    const parts = [
        q(db, 'SELECT status, count(*) n FROM line_rounds GROUP BY status'),
        q(db, 'SELECT status, count(*) n FROM line_queue GROUP BY status'),
        q(db, 'SELECT status, count(*) n FROM spawn_operations GROUP BY status'),
        q(db, 'SELECT status, count(*) n FROM work_lines GROUP BY status'),
        q(db, 'SELECT count(*) n FROM deliveries'),
        q(db, 'SELECT count(*) n FROM line_bindings'),
        q(db, 'SELECT max(attempts) a, sum(attempts) s FROM line_rounds'),
    ]
    return JSON.stringify(parts)
}
