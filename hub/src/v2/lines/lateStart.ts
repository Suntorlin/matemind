/**
 * A session that came up after its start was given up.
 *
 * The runner waits 15 s for a new session to report itself. Then it answers 「Session webhook timeout for PID n」, but the process
 * goes on, and its session comes online later. Nobody had asked for it any more, so it would become an item of the user, called
 * 「session」. Its process id is in the error of the start: that tells whose it is.
 */
import type { Database } from 'bun:sqlite'
import type { LineScheduler } from './scheduler'

const TIMED_OUT = 'Session webhook timeout for PID '
/** A process id is used again some day: only a session that came up within this time after its start was last heard of. */
export const LATE_START_MS = 10 * 60_000

/** The process of a start the runner did not wait for; null for any other error. */
export function pidOfTimedOutStart(error: string | null): number | null {
    const pid = new RegExp(`${TIMED_OUT}(\\d+)`).exec(error ?? '')?.[1]
    return pid ? Number(pid) : null
}

/** The process id first: the scheduler keeps only the start of an error, and several accounts may have been tried before. */
export function withPidFirst(message: string): string {
    const pid = pidOfTimedOutStart(message)
    return pid === null || message.startsWith(TIMED_OUT) ? message : `${TIMED_OUT}${pid}; ${message}`
}

/** What the session layer knows about how a session began. */
export interface SessionStart {
    machineId: string | null
    pid: number | null
    byRunner: boolean
    createdAt: number
    /** Sure that nobody said a word in it and it did nothing. */
    empty: boolean
}

export interface TimedOutStart {
    id: string
    line_id: string
    attempt: number
    status: string
    machine_id: string
    error: string | null
}

/** The start this session comes from, when the runner had given it up. machineIds: its machine, and 'default' when that is the default one. */
export function timedOutStartOf(db: Database, session: SessionStart, machineIds: string[]): TimedOutStart | null {
    if (!session.byRunner || session.pid === null || machineIds.length === 0) return null
    return db
        .query<TimedOutStart, (string | number)[]>(
            `SELECT id, line_id, attempt, status, machine_id, error FROM spawn_operations
             WHERE created_at <= ? AND updated_at >= ? AND machine_id IN (${machineIds.map(() => '?').join(',')}) AND instr(error, ?) > 0
             ORDER BY created_at DESC`,
        )
        .all(session.createdAt, session.createdAt - LATE_START_MS, ...machineIds, `${TIMED_OUT}${session.pid}`)
        .find((op) => pidOfTimedOutStart(op.error) === session.pid) ?? null
}

export const isOpen = (s: LineScheduler, lineId: string): boolean => ['opening', 'running', 'blocked', 'delivered'].includes(s.line(lineId)?.status ?? '')
/** An open line without a session that may take one. A pause takes none. */
export const freeForSession = (s: LineScheduler, lineId: string): boolean => isOpen(s, lineId) && !s.line(lineId)!.current_session_id && !s.isPaused(lineId)

/** Does the line of this start still wait for a session? Not while it is paused, and not when a later start gave it one. */
export function stillWaits(s: LineScheduler, op: TimedOutStart): boolean {
    if (!freeForSession(s, op.line_id)) return false
    return !s.store.db.query(`SELECT 1 FROM spawn_operations WHERE line_id = ? AND attempt > ? AND status = 'bound'`).get(op.line_id, op.attempt)
}

export interface LateStartPort {
    /** Give the session the start context its spawn could not send. */
    begin(operationId: string, sessionId: string): Promise<void>
    /** End a session, with the retries of the outbox. */
    end(sessionId: string, agent: string): void
}

/**
 * Its line has no session yet: it gets this one. Else it is one too many: ended when it is empty, left alone when that is not sure.
 * In no case does it become an item.
 */
export async function settleLateStart(s: LineScheduler, op: TimedOutStart, sessionId: string, empty: boolean, port: LateStartPort): Promise<'given' | 'ended' | 'left'> {
    if (stillWaits(s, op)) {
        await port.begin(op.id, sessionId)
        // Looked at again: the start context took a moment, and the next start may have come first.
        if (stillWaits(s, op)) {
            const open = (op.status === 'started' || op.status === 'requested') && s.store.activeSpawn(op.line_id)?.id === op.id
            // An open start is bound the way a runner that comes back reports it. snapshotAt 0: this says nothing about other sessions.
            if (open) await s.onRunnerReconnect(op.machine_id, [{ sessionId, operationId: op.id }], { snapshotAt: 0 })
            // Given up already. A later start that is still on its way finds the line taken and is stopped.
            else await s.attachSession(op.line_id, sessionId, 'wake')
            if (s.store.lineBySession(sessionId)) return 'given'
        }
    }
    if (!empty || s.isEnding(sessionId)) return 'left'
    port.end(sessionId, s.effectivePlacement(op.line_id).agent)
    return 'ended'
}
