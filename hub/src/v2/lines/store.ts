/**
 * Row access for the work line tables. Plain synchronous bun:sqlite calls; the scheduler
 * wraps them in transactions. No business rules here.
 */
import type { Database } from 'bun:sqlite'
import type {
    ExpectedDelivery,
    LineKind,
    LineStatus,
    LineUpstream,
    QueueKind,
    QueueStatus,
    RoundStatus,
    SpawnStatus,
} from '@matemind/protocol/v2'
import { QUEUE_STATE_MACHINE, SPAWN_STATE_MACHINE, canRoundTransition } from '@matemind/protocol/v2'

export interface LineRow {
    id: string
    namespace: string
    kind: LineKind
    parent_id: string | null
    root_id: string
    depth: number
    upstream: LineUpstream
    current_session_id: string | null
    status: LineStatus
    status_version: number
    expected_delivery: ExpectedDelivery
    created_at: number
    updated_at: number
    closed_at: number | null
}

export interface SpecRow {
    line_id: string
    namespace: string
    employee_id: string | null
    assignee_line_id: string | null
    linked_ask_line_id: string | null
    successor_line_id: string | null
    title: string | null
    brief: string | null
    goal: string | null
    acceptance: string | null
    lifetime: 'once' | 'resident'
    placement: string
    coordinates: string
    deadline_at: number | null
    timeout_notified_at: number | null
    revive_lease_until: number | null
    final_delivery_id: string | null
    group_id: string | null
    legacy_ref: string | null
}

export interface BindingRow {
    id: string
    line_id: string
    session_id: string
    version: number
    reason: string
    bound_at: number
    unbound_at: number | null
}

export interface HoldRow {
    id: string
    line_id: string
    reason: string
    by_actor: string
    force: number
    started_at: number
    until_at: number | null
    released_at: number | null
}

export interface CommandRow {
    id: string
    namespace: string
    actor_id: string
    operation: string
    request_id: string
    payload_hash: string
    result_json: string | null
    created_at: number
}

export interface SpawnRow {
    id: string
    line_id: string
    attempt: number
    machine_id: string
    status: SpawnStatus
    session_id: string | null
    lease_until: number
    created_at: number
    updated_at: number
    error: string | null
    /** Migration 19: 'rebind' = account.rebind (replaces a live session); null = an ordinary start. */
    intent?: 'rebind' | null
    /** Migration 25: 1 = it took the conversation of an earlier session up again. */
    resumed?: number
}

export interface RoundRow {
    id: string
    namespace: string
    destination_line_id: string
    session_id: string
    binding_version: number
    scope: string
    status: RoundStatus
    attempts: number
    last_attempt_id: string | null
    lease_until: number | null
    outcome: string | null
    turn_message_id: string | null
    created_at: number
    sent_at: number | null
    acked_at: number | null
    finished_at: number | null
}

export interface QueueRow {
    id: string
    namespace: string
    command_id: string
    work_line_id: string
    destination_line_id: string
    control_line_id: string
    sender_line_id: string | null
    scope: string
    reply_target: string | null
    thread: string | null
    kind: QueueKind
    text: string
    status: QueueStatus
    round_id: string | null
    created_at: number
    updated_at: number
    completed_at: number | null
    error: string | null
}

export interface DeliveryRow {
    id: string
    namespace: string
    command_id: string | null
    line_id: string
    to_line_id: string | null
    kind: string
    status: string
    verdict: string | null
    text: string
    report_id: string | null
    links: string
    memories: string
    from_session_id: string | null
    from_binding_version: number | null
    source_ref: string | null
    queue_id: string | null
    late: number
    acceptance: string
    created_at: number
    decided_at: number | null
}

const ACTIVE = `('opening','running','blocked','delivered')`

/** An op that was given up without an answer. A reason that comes later is put behind it. */
export const LEASE_EXPIRED = 'lease expired'
export const RUNNER_LOST = 'runner lost it'

export class LineStore { // public-safety: allow
    constructor(readonly db: Database) {}

    /* ------------------------------------------------------------ lines */

    line(id: string): LineRow | null {
        return this.db.query<LineRow, [string]>('SELECT * FROM work_lines WHERE id = ?').get(id) ?? null
    }

    spec(lineId: string): SpecRow | null {
        return this.db.query<SpecRow, [string]>('SELECT * FROM line_specs WHERE line_id = ?').get(lineId) ?? null
    }

    lineBySession(sessionId: string): LineRow | null {
        return this.db
            .query<LineRow, [string]>(`SELECT * FROM work_lines WHERE current_session_id = ? AND status IN ${ACTIVE}`)
            .get(sessionId) ?? null
    }

    children(lineId: string): LineRow[] {
        return this.db.query<LineRow, [string]>('SELECT * FROM work_lines WHERE parent_id = ? ORDER BY created_at').all(lineId)
    }

    activeChildren(lineId: string): LineRow[] {
        return this.db
            .query<LineRow, [string]>(`SELECT * FROM work_lines WHERE parent_id = ? AND status IN ${ACTIVE} ORDER BY created_at`)
            .all(lineId)
    }

    /** The line and every ancestor, nearest first. */
    ancestry(lineId: string): LineRow[] {
        const out: LineRow[] = []
        let cur = this.line(lineId)
        const seen = new Set<string>()
        while (cur && !seen.has(cur.id)) {
            out.push(cur)
            seen.add(cur.id)
            cur = cur.parent_id ? this.line(cur.parent_id) : null
        }
        return out
    }

    /** The line and all descendants (breadth first). */
    subtree(lineId: string): LineRow[] {
        const root = this.line(lineId)
        if (!root) return []
        const out: LineRow[] = [root]
        for (let i = 0; i < out.length; i++) out.push(...this.children(out[i]!.id))
        return out
    }

    insertLine(row: LineRow): void {
        this.db
            .query(
                `INSERT INTO work_lines (id, namespace, kind, parent_id, root_id, depth, upstream, current_session_id, status, status_version,
                 expected_delivery, created_at, updated_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
                row.id, row.namespace, row.kind, row.parent_id, row.root_id, row.depth, row.upstream, row.current_session_id, row.status,
                row.status_version, row.expected_delivery, row.created_at, row.updated_at, row.closed_at,
            )
    }

    insertSpec(row: SpecRow): void {
        this.db
            .query(
                `INSERT INTO line_specs (line_id, namespace, employee_id, assignee_line_id, linked_ask_line_id, successor_line_id,
                 title, brief, goal, acceptance, lifetime, placement, coordinates, deadline_at, timeout_notified_at,
                 revive_lease_until, final_delivery_id, group_id, legacy_ref) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
                row.line_id, row.namespace, row.employee_id, row.assignee_line_id, row.linked_ask_line_id, row.successor_line_id,
                row.title, row.brief, row.goal, row.acceptance, row.lifetime, row.placement, row.coordinates, row.deadline_at,
                row.timeout_notified_at, row.revive_lease_until, row.final_delivery_id, row.group_id, row.legacy_ref,
            )
    }

    /** CAS on status_version. Returns false when another writer won. */
    casStatus(id: string, fromVersion: number, to: LineStatus, now: number): boolean {
        const closed = to === 'closed' || to === 'failed' ? now : null
        const res = this.db
            .query(
                `UPDATE work_lines SET status = ?, status_version = status_version + 1, updated_at = ?, closed_at = COALESCE(?, closed_at)
                 WHERE id = ? AND status_version = ?`,
            )
            .run(to, now, closed, id, fromVersion)
        return res.changes === 1
    }

    /** closed → running. closed_at goes too, so that the next close has its own time; and the session, which was archived with
     *  the close: a line that still names it is never revived. */
    casReopen(id: string, fromVersion: number, to: LineStatus, now: number): boolean {
        return this.db.query("UPDATE work_lines SET status = ?, status_version = status_version + 1, updated_at = ?, closed_at = NULL, current_session_id = NULL WHERE id = ? AND status_version = ? AND status = 'closed'").run(to, now, id, fromVersion).changes === 1
    }

    setCurrentSession(id: string, sessionId: string | null, now: number): void {
        this.db.query('UPDATE work_lines SET current_session_id = ?, updated_at = ? WHERE id = ?').run(sessionId, now, id)
    }

    /* ----------------------------------------------------------- slots */

    slotLine(namespace: string, employeeId: string, slotKey: string): string | null {
        const row = this.db
            .query<{ line_id: string }, [string, string, string]>(
                'SELECT line_id FROM line_slots WHERE namespace = ? AND employee_id = ? AND slot_key = ?',
            )
            .get(namespace, employeeId, slotKey)
        return row?.line_id ?? null
    }

    claimSlot(namespace: string, employeeId: string, slotKey: string, lineId: string, now: number): void {
        this.db
            .query('INSERT INTO line_slots (namespace, employee_id, slot_key, line_id, claimed_at) VALUES (?,?,?,?,?)')
            .run(namespace, employeeId, slotKey, lineId, now)
    }

    releaseSlot(lineId: string): void {
        this.db.query('DELETE FROM line_slots WHERE line_id = ?').run(lineId)
    }

    /* --------------------------------------------------------- members */

    addMember(id: string, lineId: string, memberLineId: string, role: string, now: number): void {
        this.db
            .query(
                `INSERT INTO line_members (id, line_id, member_line_id, role, joined_at) VALUES (?,?,?,?,?)
                 ON CONFLICT DO NOTHING`,
            )
            .run(id, lineId, memberLineId, role, now)
    }

    removeMember(lineId: string, memberLineId: string, now: number): void {
        this.db
            .query('UPDATE line_members SET left_at = ? WHERE line_id = ? AND member_line_id = ? AND left_at IS NULL')
            .run(now, lineId, memberLineId)
    }

    members(lineId: string): { member_line_id: string; role: string }[] {
        return this.db
            .query<{ member_line_id: string; role: string }, [string]>(
                'SELECT member_line_id, role FROM line_members WHERE line_id = ? AND left_at IS NULL ORDER BY joined_at',
            )
            .all(lineId)
    }

    /* -------------------------------------------------------- bindings */

    activeBinding(lineId: string): BindingRow | null {
        return this.db
            .query<BindingRow, [string]>('SELECT * FROM line_bindings WHERE line_id = ? AND unbound_at IS NULL')
            .get(lineId) ?? null
    }

    maxBindingVersion(lineId: string): number {
        const row = this.db
            .query<{ v: number | null }, [string]>('SELECT MAX(version) AS v FROM line_bindings WHERE line_id = ?')
            .get(lineId)
        return row?.v ?? 0
    }

    unbind(lineId: string, now: number): void {
        this.db.query('UPDATE line_bindings SET unbound_at = ? WHERE line_id = ? AND unbound_at IS NULL').run(now, lineId)
    }

    insertBinding(row: BindingRow): void {
        this.db
            .query('INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at, unbound_at) VALUES (?,?,?,?,?,?,?)')
            .run(row.id, row.line_id, row.session_id, row.version, row.reason, row.bound_at, row.unbound_at)
    }

    /* ----------------------------------------------------------- holds */

    activeHoldsOn(lineIds: string[]): HoldRow[] {
        if (lineIds.length === 0) return []
        const marks = lineIds.map(() => '?').join(',')
        return this.db
            .query<HoldRow, string[]>(`SELECT * FROM line_pause_holds WHERE released_at IS NULL AND line_id IN (${marks})`)
            .all(...lineIds)
    }

    holdsOn(lineIds: string[]): HoldRow[] {
        if (lineIds.length === 0) return []
        const marks = lineIds.map(() => '?').join(',')
        return this.db
            .query<HoldRow, string[]>(`SELECT * FROM line_pause_holds WHERE line_id IN (${marks}) ORDER BY started_at`)
            .all(...lineIds)
    }

    hold(id: string): HoldRow | null {
        return this.db.query<HoldRow, [string]>('SELECT * FROM line_pause_holds WHERE id = ?').get(id) ?? null
    }

    insertHold(row: HoldRow): void {
        this.db
            .query(
                'INSERT INTO line_pause_holds (id, line_id, reason, by_actor, force, started_at, until_at, released_at) VALUES (?,?,?,?,?,?,?,?)',
            )
            .run(row.id, row.line_id, row.reason, row.by_actor, row.force, row.started_at, row.until_at, row.released_at)
    }

    releaseHold(id: string, now: number): boolean {
        return this.db.query('UPDATE line_pause_holds SET released_at = ? WHERE id = ? AND released_at IS NULL').run(now, id).changes === 1
    }

    expiredHolds(now: number): HoldRow[] {
        return this.db
            .query<HoldRow, [number]>('SELECT * FROM line_pause_holds WHERE released_at IS NULL AND until_at IS NOT NULL AND until_at <= ?')
            .all(now)
    }

    /* -------------------------------------------------------- commands */

    command(namespace: string, actorId: string, operation: string, requestId: string): CommandRow | null {
        return this.db
            .query<CommandRow, [string, string, string, string]>(
                'SELECT * FROM line_commands WHERE namespace = ? AND actor_id = ? AND operation = ? AND request_id = ?',
            )
            .get(namespace, actorId, operation, requestId) ?? null
    }

    insertCommand(row: CommandRow): void {
        this.db
            .query(
                'INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, result_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
            )
            .run(row.id, row.namespace, row.actor_id, row.operation, row.request_id, row.payload_hash, row.result_json, row.created_at)
    }

    setCommandResult(id: string, result: unknown): void {
        this.db.query('UPDATE line_commands SET result_json = ? WHERE id = ?').run(JSON.stringify(result), id)
    }

    /* ---------------------------------------------------------- spawns */

    spawn(id: string): SpawnRow | null {
        return this.db.query<SpawnRow, [string]>('SELECT * FROM spawn_operations WHERE id = ?').get(id) ?? null
    }

    activeSpawn(lineId: string): SpawnRow | null {
        return this.db
            .query<SpawnRow, [string]>(`SELECT * FROM spawn_operations WHERE line_id = ? AND status IN ('requested','started')`)
            .get(lineId) ?? null
    }

    spawnAttempts(lineId: string): number {
        const row = this.db.query<{ n: number | null }, [string]>('SELECT MAX(attempt) AS n FROM spawn_operations WHERE line_id = ?').get(lineId)
        return row?.n ?? 0
    }

    insertSpawn(row: SpawnRow): void {
        this.db
            .query(
                `INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, session_id, lease_until, created_at, updated_at, error, intent)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(row.id, row.line_id, row.attempt, row.machine_id, row.status, row.session_id, row.lease_until, row.created_at, row.updated_at, row.error, row.intent ?? null)
    }

    /**
     * The reason came after the op was given up (four account checks can take longer than its lease). Keep it on the op:
     * 「lease expired」 alone tells nobody what to repair.
     */
    lateSpawnError(id: string, reason: string): void {
        this.db
            .query(`UPDATE spawn_operations SET error = error || ': ' || ?2 WHERE id = ?1 AND status = 'abandoned' AND error IN ('${LEASE_EXPIRED}', '${RUNNER_LOST}')`)
            .run(id, reason)
    }

    /** Why the last starts failed: the newest error that says more than that the op was given up. */
    spawnFailureReason(lineId: string, attempts: number): string {
        const errors = this.db
            .query<{ error: string }, [string, number]>(`SELECT COALESCE(error, '') AS error FROM spawn_operations WHERE line_id = ? ORDER BY attempt DESC LIMIT ?`)
            .all(lineId, Math.max(1, attempts))
            .map((r) => r.error)
        return errors.find((e) => e && e !== LEASE_EXPIRED && e !== RUNNER_LOST) ?? errors[0] ?? ''
    }

    casSpawn(id: string, from: SpawnStatus[], to: SpawnStatus, now: number, patch: { sessionId?: string; error?: string } = {}): boolean {
        // T12: every spawn move is in the contract's SPAWN_STATE_MACHINE.
        for (const f of from) {
            if (f !== to && !SPAWN_STATE_MACHINE[f].includes(to)) throw new Error(`spawn transition ${f} → ${to} is not in SPAWN_STATE_MACHINE`)
        }
        const marks = from.map(() => '?').join(',')
        return (
            this.db
                .query(
                    `UPDATE spawn_operations SET status = ?, updated_at = ?, session_id = COALESCE(?, session_id), error = COALESCE(?, error)
                     WHERE id = ? AND status IN (${marks})`,
                )
                .run(to, now, patch.sessionId ?? null, patch.error ?? null, id, ...from).changes === 1
        )
    }

    /** A spawn held by a pause keeps its slot: push its lease out so the tick does not abandon it. */
    renewSpawnLease(id: string, leaseUntil: number, now: number): void {
        this.db.query(`UPDATE spawn_operations SET lease_until = ?, updated_at = ? WHERE id = ? AND status = 'requested'`).run(leaseUntil, now, id)
    }

    staleSpawns(now: number): SpawnRow[] {
        return this.db
            .query<SpawnRow, [number]>(`SELECT * FROM spawn_operations WHERE status IN ('requested','started') AND lease_until <= ?`)
            .all(now)
    }

    /* ---------------------------------------------------------- rounds */

    round(id: string): RoundRow | null {
        return this.db.query<RoundRow, [string]>('SELECT * FROM line_rounds WHERE id = ?').get(id) ?? null
    }

    activeRoundForSession(sessionId: string): RoundRow | null {
        return this.db
            .query<RoundRow, [string]>(`SELECT * FROM line_rounds WHERE session_id = ? AND status IN ('claimed','sent','running')`)
            .get(sessionId) ?? null
    }

    activeRoundForDest(lineId: string): RoundRow | null {
        return this.db
            .query<RoundRow, [string]>(`SELECT * FROM line_rounds WHERE destination_line_id = ? AND status IN ('claimed','sent','running')`)
            .get(lineId) ?? null
    }

    /** 0: none. +type: by the index of the line; by that of the type it reads every tool call of everybody. */
    lastToolCall(lineId: string): number {
        return this.db.query<{ t: number | null }, [string]>("SELECT MAX(at) AS t FROM line_events WHERE line_id = ? AND +type = 'tool_call'").get(lineId)?.t ?? 0
    }

    openRounds(): RoundRow[] {
        return this.db.query<RoundRow, []>(`SELECT * FROM line_rounds WHERE status IN ('claimed','sent','running') ORDER BY created_at`).all()
    }

    insertRound(row: RoundRow): void {
        this.db
            .query(
                `INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, attempts,
                 last_attempt_id, lease_until, outcome, turn_message_id, created_at, sent_at, acked_at, finished_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
                row.id, row.namespace, row.destination_line_id, row.session_id, row.binding_version, row.scope, row.status,
                row.attempts, row.last_attempt_id, row.lease_until, row.outcome, row.turn_message_id, row.created_at, row.sent_at,
                row.acked_at, row.finished_at,
            )
    }

    /** CAS on round status. */
    casRound(
        id: string,
        from: RoundStatus[],
        to: RoundStatus,
        patch: Partial<Pick<RoundRow, 'attempts' | 'last_attempt_id' | 'lease_until' | 'outcome' | 'turn_message_id' | 'sent_at' | 'acked_at' | 'finished_at' | 'session_id' | 'binding_version'>> = {},
    ): boolean {
        // Every move must be in the contract's ROUND_STATE_MACHINE; a same-status write only updates fields.
        for (const f of from) {
            if (f !== to && !canRoundTransition(f, to)) throw new Error(`round transition ${f} → ${to} is not in ROUND_STATE_MACHINE`)
        }
        const sets = ['status = ?']
        const params: (string | number | null)[] = [to]
        for (const [k, v] of Object.entries(patch)) {
            sets.push(`${k} = ?`)
            params.push(v as string | number | null)
        }
        const marks = from.map(() => '?').join(',')
        return this.db.query(`UPDATE line_rounds SET ${sets.join(', ')} WHERE id = ? AND status IN (${marks})`).run(...params, id, ...from).changes === 1
    }

    /* ----------------------------------------------------------- queue */

    queueItem(id: string): QueueRow | null {
        return this.db.query<QueueRow, [string]>('SELECT * FROM line_queue WHERE id = ?').get(id) ?? null
    }

    insertQueue(row: QueueRow): void {
        this.db
            .query(
                `INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id,
                 scope, reply_target, thread, kind, text, status, round_id, created_at, updated_at, completed_at, error)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
                row.id, row.namespace, row.command_id, row.work_line_id, row.destination_line_id, row.control_line_id, row.sender_line_id,
                row.scope, row.reply_target, row.thread, row.kind, row.text, row.status, row.round_id, row.created_at,
                row.updated_at, row.completed_at, row.error,
            )
    }

    pendingFor(destLineId: string, limit = 200): QueueRow[] {
        return this.db
            .query<QueueRow, [string, number]>(
                `SELECT * FROM line_queue WHERE destination_line_id = ? AND status = 'pending' ORDER BY created_at, rowid LIMIT ?`,
            )
            .all(destLineId, limit)
    }

    roundItems(roundId: string): QueueRow[] {
        return this.db.query<QueueRow, [string]>('SELECT * FROM line_queue WHERE round_id = ? ORDER BY created_at, rowid').all(roundId)
    }

    linesWithPending(): string[] {
        return this.db
            .query<{ d: string }, []>(`SELECT DISTINCT destination_line_id AS d FROM line_queue WHERE status = 'pending'`)
            .all()
            .map((r) => r.d)
    }

    setQueueStatus(ids: string[], to: QueueStatus, now: number, patch: { roundId?: string | null; error?: string | null } = {}): void {
        if (ids.length === 0) return
        const marks = ids.map(() => '?').join(',')
        // S10: every queue move is in the contract's QUEUE_STATE_MACHINE (a same-status write only updates fields).
        for (const r of this.db.query<{ id: string; status: QueueStatus }, string[]>(`SELECT id, status FROM line_queue WHERE id IN (${marks})`).all(...ids)) {
            if (r.status !== to && !QUEUE_STATE_MACHINE[r.status].includes(to)) throw new Error(`queue transition ${r.status} → ${to} is not in QUEUE_STATE_MACHINE (${r.id})`)
        }
        const done = to === 'completed' || to === 'failed' || to === 'canceled' || to === 'returned' ? now : null
        const sets = ['status = ?', 'updated_at = ?', 'completed_at = COALESCE(?, completed_at)']
        const params: (string | number | null)[] = [to, now, done]
        if (patch.roundId !== undefined) {
            sets.push('round_id = ?')
            params.push(patch.roundId)
        }
        if (patch.error !== undefined) {
            sets.push('error = ?')
            params.push(patch.error)
        }
        this.db.query(`UPDATE line_queue SET ${sets.join(', ')} WHERE id IN (${marks})`).run(...params, ...ids)
    }

    /** What the user wrote to these lines, or answered on a card, and is in one of these states. Not the words a thing was opened with. */
    userWords(lineIds: string[], status: QueueStatus[]): QueueRow[] {
        return this.db
            .query<QueueRow, [string, string]>(
                `SELECT q.* FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE (c.actor_id = 'user' OR (c.actor_id = 'system:lines' AND c.request_id LIKE 'answered:%')) AND q.sender_line_id IS NULL AND q.kind = 'message'
                 AND q.destination_line_id IN (SELECT value FROM json_each(?)) AND q.status IN (SELECT value FROM json_each(?))`,
            )
            .all(JSON.stringify(lineIds), JSON.stringify(status))
    }

    openQueueTouching(lineIds: string[]): QueueRow[] {
        if (lineIds.length === 0) return []
        const marks = lineIds.map(() => '?').join(',')
        return this.db
            .query<QueueRow, string[]>(
                `SELECT * FROM line_queue WHERE status IN ('pending','enqueued')
                 AND (control_line_id IN (${marks}) OR destination_line_id IN (${marks}))`,
            )
            .all(...lineIds, ...lineIds)
    }

    /* ------------------------------------------------------ deliveries */

    insertDelivery(row: DeliveryRow): void {
        this.db
            .query(
                `INSERT INTO deliveries (id, namespace, command_id, line_id, to_line_id, kind, status, verdict, text, report_id, links, memories,
                 from_session_id, from_binding_version, source_ref, queue_id, late, acceptance, created_at, decided_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
                row.id, row.namespace, row.command_id, row.line_id, row.to_line_id, row.kind, row.status, row.verdict, row.text,
                row.report_id, row.links, row.memories, row.from_session_id, row.from_binding_version, row.source_ref, row.queue_id,
                row.late, row.acceptance, row.created_at, row.decided_at,
            )
    }

    delivery(id: string): DeliveryRow | null {
        return this.db.query<DeliveryRow, [string]>('SELECT * FROM deliveries WHERE id = ?').get(id) ?? null
    }

    deliveriesOf(lineId: string): DeliveryRow[] {
        return this.db.query<DeliveryRow, [string]>('SELECT * FROM deliveries WHERE line_id = ? ORDER BY created_at').all(lineId)
    }

    setDeliveryAcceptance(id: string, acceptance: string, now: number): void {
        this.db.query('UPDATE deliveries SET acceptance = ?, decided_at = ? WHERE id = ?').run(acceptance, now, id)
    }

    /* ------------------------------------------------------- spec bits */

    setSpecField(lineId: string, field: 'timeout_notified_at' | 'revive_lease_until' | 'final_delivery_id' | 'deadline_at', value: string | number | null): void {
        this.db.query(`UPDATE line_specs SET ${field} = ? WHERE line_id = ?`).run(value, lineId)
    }

    overdueAsks(now: number): LineRow[] {
        return this.db
            .query<LineRow, [number]>(
                `SELECT l.* FROM work_lines l JOIN line_specs s ON s.line_id = l.id
                 WHERE l.status IN ${ACTIVE} AND s.deadline_at IS NOT NULL AND s.deadline_at <= ? AND s.timeout_notified_at IS NULL`,
            )
            .all(now)
    }

    openingLines(): LineRow[] {
        return this.db.query<LineRow, []>(`SELECT * FROM work_lines WHERE status = 'opening'`).all()
    }
}
