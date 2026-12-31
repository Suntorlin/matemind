/**
 * LineScheduler: the only writer of the work line tables.
 *
 * It does mechanical work only: open, bind, enqueue, claim a round, inject, settle, rebind, pause, close.
 * Mention parsing, task phases and monitor conditions stay in their own services.
 *
 * Every write entry follows one order (工作线方案 §3):
 *   1. look up line_commands at the start of the transaction; a hit returns the stored result;
 *   2. check the caller's binding (session + version) and its right to act;
 *   3. CAS the state;
 *   4. emit events (inside the same transaction);
 *   5. only after commit, run RPCs (spawn, inject, abort, archive) as "effects".
 */
import { StartUpdates } from './startUpdates'
import { askedByClosed, isCloseNotice, SETTLE_MS, titleOf, withClosed, withoutClosed } from './closeNotice'
import { STUCK_GROUP, nameOfLine } from '../monitor/stuck'
import { allowedWorkdirRoots, workdirRefusal } from '../kernel/workdirs'
import type { Database } from 'bun:sqlite'
import { type LinePluginsMeta,
    actorKey,
    type Actor,
    type ExecutorPort,
    type MatemindEvent,
    LINE_KIND_REGISTRY,
    MAX_LINE_DEPTH,
    PlacementSchema,
    THINK_EFFORTS,
    initialLineStatus,
    type LineId,
    resolveLineTransition,
    type ExpectedDelivery,
    type InjectRound,
    type LineKind,
    type LineStatus,
    type LineTransition,
    type LineUpstream,
    type Placement,
    type QueueKind,
    type RoundItem,
    type RoundLedgerState,
    type SessionId,
    type SpawnResult,
    type DrillHookName,
    agentOfModel,
    defaultModelOf,
    AGENT_LABEL,
    BACKGROUND_MARK,
    resolveModel,
} from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { claimOutboxRow, OUTBOX_BACKOFF_MS, outboxBackoffAfter, releaseExpiredLeases, settleOutboxRow, type OutboxOutcome } from '../kernel/outboxClaim'
import { newId, payloadHash } from '../kernel/ids'
import { LineRefusal, refuse, spawnOutcomeUnknown } from './errors'
import { checkFollowUp, checkTalk } from './talk'
import { changesOf } from '../kernel/changes'
import { answerOf, safeLine } from './conclusion'
import { behindNote } from './behind'
import { brokenByOf, brokenMark, brokenNote, openSteps, stopsBehind, stopsWaiting, type Stop } from './breakOff'
import { readByOf } from './readBy'
import { AGAIN_NOTE, clockOf, lastAfterRefusal, quotaMark, quotaWaitOf, quotaWaitUntil } from './quotaWait'
import { asBefore, isCalling, needsUser, runCardKey, runOf, type RunOf } from './runReports'
import { LINE_OUTBOX_TOPICS, type LineOutboxPayload } from './ports'
import { createHash } from 'node:crypto'
import { tellInbox } from '../kernel/sqlPorts'
import { mark } from '../desk/marks'
import { buildHandoff, HANDED_LIMITS, HANDED_MARK, handedAt, userNamed } from './handoff'
import { sleepNote } from './sleep'
import { newsOf } from './waits'
import { NO_PUBLIC_SHARES_NOTE, PUBLIC_SHARES_NOTE } from '../kernel/flags'
import { LEASE_EXPIRED, LineStore, RUNNER_LOST, type HoldRow, type LineRow, type QueueRow, type RoundRow, type SpawnRow } from './store'

const randomUUID = (): string => crypto.randomUUID()

/* ------------------------------------------------------------------ config */

export interface SchedulerOptions {
    /** No roundAck after this long → resend with the same roundId. */
    ackTimeoutMs: number
    /** Resends before the scheduler asks the CLI ledger. */
    maxSendAttempts: number
    /** At most this many items join one round. */
    maxBatch: number
    /** A spawn that has not reported back after this long is abandoned. */
    spawnLeaseMs: number
    /** Spawn attempts before the line fails. */
    maxSpawnAttempts: number
    /** Single-flight window for reviving a line's session. */
    reviveLeaseMs: number
    /** Default deadline of an ask when the caller gives none. */
    defaultAskMs: number
    /** Outbox retry backoff for lines.* topics. */
    outboxBackoffMs: readonly number[]
    /**
     * Dispatch right after a write (enqueue, ready, bind). Off with MATEMIND_DRILL_DISPATCH=tick: claims then happen
     * only in tick, so kill points armed after a post still fire. The production ticker runs every second.
     */
    eagerDispatch: boolean
    /** Wait after 1, 2, 3, … spawns that failed in a row; the last value repeats (cap 10 min). */
    spawnBackoffMs: readonly number[]
    /** A resident line whose spawns failed this many times in a row is held (pause 'spawn_failed') with a fault. */
    maxSpawnFailuresBeforeHold: number
    /** A session-end waits this long before the line treats the session as gone (a replacement may follow). */
    sessionEndGraceMs: number
    /** A session that ends this soon after its bind, with no round acked, counts as a failed spawn. */
    earlyDeathMs: number
    /**
     * MATEMIND_ALLOWED_WORKDIRS (':'-separated roots, same rule as the runner's guard). A session folder outside them is
     * refused, never replaced by the global one. Null = no restriction.
     */
    allowedWorkdirs: string[] | null
    /**
     * How long the CLI ledger keeps a settled round (cli ROUND_LEDGER_TTL_MS, 7 days). A round
     * sent before and older than this proves nothing by an "unknown": it is uncertain, never resent.
     */
    ledgerRetentionMs: number
    /** A session that says busy for this long, with no round on it and no tool called, gets the waiting words anyway. */
    falseBusyMs: number
}

export const DEFAULT_SCHEDULER_OPTIONS: SchedulerOptions = {
    ackTimeoutMs: 25_000,
    maxSendAttempts: 3,
    maxBatch: 20,
    spawnLeaseMs: 120_000,
    maxSpawnAttempts: 3,
    spawnBackoffMs: [60_000, 5 * 60_000, 10 * 60_000],
    maxSpawnFailuresBeforeHold: 5,
    sessionEndGraceMs: 30_000,
    earlyDeathMs: 2 * 60_000,
    ledgerRetentionMs: 7 * 24 * 3600 * 1000,
    // The same time as patrol.stuck: a turn Claude began by itself (a background task ended) is left alone until then.
    falseBusyMs: 35 * 60_000,
    allowedWorkdirs: allowedWorkdirRoots(process.env.MATEMIND_ALLOWED_WORKDIRS),
    reviveLeaseMs: 60_000,
    defaultAskMs: 30 * 60_000,
    // One table with the monitor's dispatcher (round 2 S8): 4 waits, the 5th failure is final.
    outboxBackoffMs: OUTBOX_BACKOFF_MS,
    eagerDispatch: true,
}

export { allowedWorkdirRoots, workdirRefusal } from '../kernel/workdirs'

/**
 * C: clones an excepted employee may keep alive at once while the instance is frozen (MATEMIND_TRIAL_FROZEN_EXCEPT).
 * 4: the trial instance may share its account quota with another one.
 */
/**
 * An item of the user that 小哈 answers at once. It holds no session while it waits: an ask to
 * 小哈's main line carries the one question. The answer is handed in on the item; the user's next words in it release the hold,
 * and its owner takes it on from there. 小哈 never sees more of the item than that question.
 */
export const QUICK_HOLD = 'quick'
/** The mark of such an answer. source_ref is unique in the table: with one fixed word only the first answer ever was written. */
export const QUICK_REF = 'quick:overseer:'
export const FROZEN_EXCEPT_MAX_CLONES = 4
/** Clones that one employee sent out and that are at work at the same time. */
export const MAX_LIVE_CLONES = 10

/** The error of the queue rows that wait in an item 小哈 answered: the question and the answer. No session is to read them now; the employee who goes on gets both (takeOverInTx). */
export const QUICK_ANSWERED = 'answered by the overseer'
/** The error of the queue item the user took back (messageTakeBack). */
export const TAKEN_BACK = 'taken back by the user'

/** The error of a requested spawn that waits for its machine to come online (followed by the machine id). */
export const MACHINE_WAIT = 'waiting for machine '

/** T12: the error of a bound spawn whose session died at once (stopped, counted as a failed start). */
export const EARLY_DEATH = 'the session ended right after it started'

/* ------------------------------------------------------------------ inputs */

export interface OpenLineInput {
    kind: LineKind
    requestId: string
    /** Defaults to the caller's line. null = a root line (user, schedule and system callers only). */
    parentId?: string | null
    upstream?: LineUpstream
    employeeId?: string | null
    /** 'main' or 'key:<name>' for resident employee lines. */
    slotKey?: string | null
    /** Light lines: the line whose session does the work. */
    assigneeLineId?: string | null
    linkedAskLineId?: string | null
    title?: string | null
    brief?: string | null
    goal?: string | null
    acceptance?: string | null
    placement?: Partial<Placement>
    coordinates?: Record<string, string>
    deadlineAt?: number | null
    expectedDelivery?: ExpectedDelivery
    groupId?: string | null
    /** Adopt a session that already runs (a user-opened session, a main session at boot). No spawn. */
    sessionId?: string | null
    /**
     * Open the line under a pause hold with this reason (AD-17: an item is a task line with a 'draft' hold).
     * A paused line starts no session; the session starts when the hold is released.
     */
    pauseReason?: string | null
    /** First message. Goes through the queue after the session is bound; spawn never carries it. */
    message?: { text: string; kind?: QueueKind; senderLabel?: string | null; scope?: string; replyTarget?: string | null } | null
    /**
     * The user handed this work over by hand (web: compose, itemAssign, scheduleRunNow). Under
     * MATEMIND_LINES_AUTOSPAWN_DISABLED only such work starts a session; the first message counts as the user's.
     */
    handedByUser?: boolean
}

export interface OpenLineResult {
    lineId: string
    status: LineStatus
    spawnOperationId: string | null
    queueIds: string[]
    /** true when the request id hit a stored command. */
    replayed?: boolean
}

export interface PostInput {
    requestId: string
    /** Destination lines (each must hold a session). One queue row per destination. */
    to: string[]
    kind: QueueKind
    text: string
    /** Which work the message belongs to. Defaults to the caller's line. */
    workLineId?: string
    /** Whose pause and close govern the message. Defaults to the work line. */
    controlLineId?: string
    thread?: string | null
    /** Batch scope. Defaults to private:<work line>. */
    scope?: string
    replyTarget?: string | null
    senderLabel?: string | null
}

export interface DeliverInput {
    requestId: string
    /** Defaults to the caller's line. Required when the caller's round carried more than one work line. */
    lineId?: string
    kind?: 'result' | 'report' | 'answer' | 'draft' | 'plan' | 'review' | 'integrated'
    status?: 'ok' | 'failed' | 'partial'
    text: string
    reportId?: string | null
    links?: string[]
    /** Answers: the ask line being answered (send kind=result). */
    answerTo?: string | null
    /** Review lines only. */
    verdict?: 'pass' | 'rework' | null
    /** A note to the user (send to=user): goes to the inbox, does not change the line. */
    informOnly?: boolean
}

/** How long after its last round a line that somebody waits for may still hand in by itself. */
export const UNSAID_QUIET_MS = 20_000
/** What a line sent out counts as over this long after its result: until then a question about it may still set it to work. */
export const HANDED_IN_MS = 60 * 60_000
/** First line of what Matemind hands in for a line that only said it: who reads it knows it is no delivery the line made. */
export const UNSAID_MARK = '【系统代交】它在对话里答了，没有自己交付。下面是它最后说的话，按草稿看，要正式结果就再问它一次。'

export type UpdateAction = 'pause' | 'resume' | 'close' | 'reopen' | 'fail' | 'accept' | 'rework' | 'block' | 'unblock' | 'set'

export interface UpdateInput {
    requestId: string
    lineId: string
    action: UpdateAction
    reason?: string
    force?: boolean
    until?: number | null
    holdId?: string
    /** resume from itemAssign: the user hands the work over now, so its session may start (autospawn switch). */
    handedByUser?: boolean
    /** rework: what to change; block: what the line waits on. */
    text?: string
    /** set: spec fields to change. */
    /** model, effort: null = as the employee is set. */
    set?: { title?: string; goal?: string; acceptance?: string; deadlineAt?: number | null; model?: string | null; effort?: Placement['effort'] | null; /** The Claude account the next session starts on; null = the usual one. The session it has now keeps its own. */ account?: string | null }
    /** accept / rework: the delivery decided on. Must be the line's latest delivery when given. */
    deliveryId?: string
}

export interface TickReport {
    resumedHolds: number
    resent: number
    uncertain: number
    spawnsRetried: number
    linesFailed: number
    asksNotified: number
    revived: number
    dispatched: number
}

/* ----------------------------------------------------------------- effects */

/**
 * Post-commit work. dispatch and send live in memory (tick repairs them after a crash);
 * spawn, abort and archive are durable outbox rows written inside the transaction.
 */
type Effect =
    | { type: 'dispatch'; lineId: string }
    | { type: 'send'; roundId: string }
    | { type: 'outbox'; id: string; topic: string }
    | { type: 'bound'; lineId: string; sessionId: string; version: number; previous: string | null }

class Tx {
    readonly effects: Effect[] = []
    /** Drill hook points this transaction passed (called before and after commit). */
    readonly hooks = new Set<DrillHookName>()
    constructor(private readonly kernel: V2Kernel) {}
    add(e: Effect): void {
        this.effects.push(e)
    }
    hook(name: DrillHookName): void {
        this.hooks.add(name)
    }
    /** Durable side effect: written in this transaction, run after commit. */
    outbox(m: LineOutboxPayload, delayMs = 0): void {
        const id = this.kernel.outbox.enqueue(m.topic, m.payload, { delayMs })
        // One for later: the tick runs it when it is due (drainOutbox).
        if (!delayMs) this.effects.push({ type: 'outbox', id, topic: m.topic })
    }
}

/** line_queue.error of what the user broke off (停下). */
const STOPPED = 'stopped by the user'
/** A stop is done in 2 to 3 seconds. After this long it has not reached the session. */
const STOP_SLOW_MS = 15_000
/** Something runs in the background of a session that is to stop: its CLI is asked again after this. */
const STOP_LOOK_MS = 5_000
/** An employee hands its item over from inside its own round: so long its session has to hear that it is done, and to say its last words. */
const LAST_WORDS_MS = 30_000
/** After 放开它, no new session starts before the old process is gone; at the latest after this long. */
const RELEASE_HOLD_MS = 10 * 60_000

/** Look this often for waits that are over. */
const WAITS_LOOK_MS = 5_000

const ACTIVE_STATUSES = new Set<LineStatus>(['opening', 'running', 'blocked', 'delivered'])
const isActive = (l: LineRow | null): l is LineRow => !!l && ACTIVE_STATUSES.has(l.status)

/* --------------------------------------------------------------- scheduler */

export class LineScheduler {
    readonly store: LineStore // public-safety: allow
    readonly db: Database
    private readonly opts: SchedulerOptions
    /** In-process single-flight for dispatch per destination line. The DB unique index is the real gate. */
    private readonly dispatching = new Set<string>()
    private readonly inflight = new Set<Promise<unknown>>()
    /** Actor of the write in progress, recorded on events. */
    private eventActor = 'system:lines'
    /** Called after a binding commits (the v1 glue writes the line identity into session metadata). */
    private readonly boundListeners: ((e: { lineId: string; sessionId: string; bindingVersion: number; previousSessionId: string | null }) => void | Promise<void>)[] = []

    onBound(fn: (e: { lineId: string; sessionId: string; bindingVersion: number; previousSessionId: string | null }) => void | Promise<void>): void {
        this.boundListeners.push(fn)
    }

    constructor(
        private readonly kernel: V2Kernel,
        options: Partial<SchedulerOptions> = {},
    ) {
        this.db = kernel.db
        this.store = new LineStore(kernel.db) // public-safety: allow
        this.opts = { ...DEFAULT_SCHEDULER_OPTIONS, ...options }
        this.updates = new StartUpdates(kernel.db, {
            render: (lineId, preview) => this.startSystemPrompt(lineId, preview),
            news: async (lineId, had, since) => (await kernel.startPrompt?.news?.(lineId, had, since)) ?? { added: [], gone: [] },
        }, () => this.now())
    }

    private now(): number {
        return this.kernel.clock.now()
    }

    private executorFor(agent: string): ExecutorPort {
        // S3: a drill line runs on the drill executor only — never on the default (real) one.
        if (agent === 'drill') {
            const drill = this.kernel.executors.find('drill')
            if (!drill) throw new Error('no drill executor: a drill line never falls back to a real executor')
            return drill
        }
        const ex = this.kernel.executors.find(agent) ?? this.kernel.executors.find('default')
        if (!ex) throw new Error(`no executor for agent ${agent}`)
        return ex
    }

    private agentOf(lineId: string): string {
        const spec = this.store.spec(lineId)
        try {
            return (JSON.parse(spec?.placement ?? '{}') as { agent?: string }).agent ?? 'claude'
        } catch {
            return 'claude'
        }
    }

    /** Read at call time: the drill module installs after lines and replaces kernel.liveness. */
    private presence(sessionId: string) {
        return this.kernel.liveness.presence(sessionId as SessionId)
    }

    /* ======================================================== transactions */

    /** Run fn in one write transaction, then run its effects. */
    private async write<T>(fn: (tx: Tx) => T): Promise<T> {
        const tx = new Tx(this.kernel)
        const result = this.db
            .transaction(() => {
                // S10: every transaction starts as the system; command() sets the caller for its own transaction
                // only. A background write never inherits the last caller (a proxied delivery is not the user's).
                this.eventActor = 'system:lines'
                const out = fn(tx)
                for (const h of tx.hooks) this.kernel.drillHook(h, 'before_commit')
                return out
            })
            .immediate()
        for (const h of tx.hooks) this.kernel.drillHook(h, 'after_commit')
        await this.runEffects(tx.effects)
        return result
    }

    /** Idempotent command: hit → stored result; miss → run fn and store its result. Same transaction. */
    private command<T>(tx: Tx, actor: Actor, operation: string, requestId: string, payload: unknown, fn: (commandId: string) => T): T & { replayed?: boolean } {
        const ns = this.kernel.namespace
        this.eventActor = actorKey(actor)
        // R8: who is calling comes before the idempotency lookup. A line caller must hold the line's binding
        // (or have held it, when the line has closed since); a replaced session never replays a result.
        this.assertCaller(actor)
        // The key names the caller exactly: for a line, its session too — another session on the same line
        // reusing a request_id does not get this session's result.
        const actorId = actor.kind === 'line' ? `${actorKey(actor)}@${actor.sessionId}` : actorKey(actor)
        const hash = payloadHash(payload)
        const hit = this.store.command(ns, actorId, operation, requestId)
        if (hit) {
            if (hit.payload_hash !== hash) refuse('idempotency_conflict', `request_id ${requestId} was used for a different ${operation}`, 'Use a new request_id.')
            const stored = hit.result_json ? (JSON.parse(hit.result_json) as T) : ({} as T)
            return { ...stored, replayed: true }
        }
        const id = newId('cmd', this.now())
        this.store.insertCommand({ id, namespace: ns, actor_id: actorId, operation, request_id: requestId, payload_hash: hash, result_json: null, created_at: this.now() })
        const result = fn(id)
        this.store.setCommandResult(id, result)
        void tx
        return result as T & { replayed?: boolean }
    }

    /** Write one event in the current transaction (E1). */
    private ev(e: MatemindEvent, dedupeKey?: string): void {
        this.kernel.events.append({ ...e, actor: this.eventActor, dedupeKey: dedupeKey ?? null, at: this.now() })
    }

    /* ============================================================ effects */

    private async runEffects(effects: Effect[]): Promise<void> {
        // Outbox rows first (aborts, archives, spawns), then sends, then dispatches. Dedupe by key.
        const order = { bound: 0, outbox: 1, send: 2, dispatch: 3 } as const
        const seen = new Set<string>()
        for (const e of [...effects].sort((a, b) => order[a.type] - order[b.type])) {
            const key = e.type === 'dispatch' ? `d:${e.lineId}` : e.type === 'send' ? `s:${e.roundId}` : e.type === 'bound' ? `b:${e.lineId}:${e.version}` : `o:${e.id}`
            if (seen.has(key)) continue
            seen.add(key)
            // Drills: claims and outbox rows run in tick only (the monitor's dispatcher runs the outbox there).
            if ((e.type === 'dispatch' || e.type === 'outbox') && !this.opts.eagerDispatch) continue
            // A spawn can take long (a runner starting a CLI); it runs in the background so the caller
            // gets its line id at once. Everything else finishes before the call returns.
            if (e.type === 'outbox' && e.topic === LINE_OUTBOX_TOPICS.spawn) void this.track(this.runEffect(e))
            else await this.track(this.runEffect(e))
        }
    }

    private track<T>(p: Promise<T>): Promise<T> {
        this.inflight.add(p)
        return p.finally(() => this.inflight.delete(p))
    }

    private async runEffect(e: Effect): Promise<void> {
        try {
            switch (e.type) {
                case 'dispatch':
                    return await this.dispatch(e.lineId)
                case 'send':
                    return await this.sendRound(e.roundId)
                case 'outbox':
                    return await this.runOutboxRow(e.id)
                case 'bound':
                    for (const fn of this.boundListeners) await fn({ lineId: e.lineId, sessionId: e.sessionId, bindingVersion: e.version, previousSessionId: e.previous })
                    return
            }
        } catch (error) {
            // Effects never throw into callers: the state is already committed and tick repairs it.
            if (!(error instanceof LineRefusal)) console.warn('[lines] effect failed', e.type, error)
        }
    }

    /** Wait until all effects started so far have finished. Tests and shutdown use it. */
    async drain(): Promise<void> {
        while (this.inflight.size > 0) await Promise.allSettled([...this.inflight])
    }

    /* ============================================================= outbox */

    /** Handler for the lines-internal outbox topics (lines.spawn, lines.abort, lines.archive). */
    async handleOutbox(topic: string, payload: unknown): Promise<void> {
        switch (topic) {
            case LINE_OUTBOX_TOPICS.spawn:
                return this.runSpawn((payload as { operationId: string }).operationId)
            case LINE_OUTBOX_TOPICS.abort: {
                const p = payload as { agent: string; sessionId: string; roundId: string; bindingVersion: number }
                return this.executorFor(p.agent).abortRound(p.sessionId as SessionId, p.roundId as never, p.bindingVersion)
            }
            case LINE_OUTBOX_TOPICS.archive: {
                const p = payload as { agent: string; sessionId: string }
                return this.executorFor(p.agent).archive(p.sessionId as SessionId)
            }
        }
        const handler = this.kernel.outboxHandlers.find(topic)
        if (!handler) throw new Error(`no outbox handler for ${topic}`)
        await handler(payload, { id: 'inline', attempt: 1 })
    }

    /**
     * Run one outbox row right after commit. It is claimed with the same atomic lease as the monitor's dispatcher
     * (kernel/outboxClaim.ts): whichever claims first runs it, the other skips it.
     */
    private async runOutboxRow(id: string): Promise<void> {
        const row = claimOutboxRow(this.db, id, this.now())
        if (!row) return
        let outcome: OutboxOutcome
        try {
            await this.handleOutbox(row.topic, JSON.parse(row.payload))
            outcome = { ok: true }
        } catch (error) {
            outcome = { ok: false, error: String(error), backoffMs: outboxBackoffAfter(row.attempts + 1, this.opts.outboxBackoffMs) }
        }
        settleOutboxRow(this.kernel, row, outcome)
    }

    /** Its process is to be ended, and that is not done yet. */
    isEnding(sessionId: string): boolean {
        return !!this.db.query(`SELECT 1 FROM outbox WHERE topic = 'lines.archive' AND status IN ('pending','leased') AND json_extract(payload, '$.sessionId') = ?`).get(sessionId)
    }

    /** Due lines.* outbox rows (after a crash, or after a backoff). Claimed like every other path. */
    async drainOutbox(now = this.now()): Promise<number> {
        releaseExpiredLeases(this.db, now)
        const rows = this.db
            .query<{ id: string }, [number]>(
                `SELECT id FROM outbox WHERE status = 'pending' AND topic LIKE 'lines.%' AND next_at <= ? ORDER BY next_at LIMIT 100`,
            )
            .all(now)
        for (const r of rows) await this.track(this.runOutboxRow(r.id))
        return rows.length
    }

    /* ============================================================= caller */

    /** Resolve a session id to its line actor. Null when the session holds no active line. */
    actorForSession(sessionId: string): Actor | null {
        const line = this.store.lineBySession(sessionId)
        if (!line) return null
        const binding = this.store.activeBinding(line.id)
        if (!binding || binding.session_id !== sessionId) return null
        return { kind: 'line', lineId: line.id as never, sessionId: sessionId as never, bindingVersion: binding.version }
    }

    /** Binding check (G-R10): a line caller must hold the line's current binding. */
    /** R8: a line caller holds the binding it claims; after the line closed, it must have been its last holder. */
    private assertCaller(actor: Actor): void {
        if (actor.kind !== 'line') return
        const line = this.store.line(actor.lineId)
        if (!line) refuse('not_found', 'Your line does not exist.')
        if (isActive(line)) {
            const binding = this.store.activeBinding(line.id)
            if (!binding || binding.session_id !== actor.sessionId || binding.version !== actor.bindingVersion) {
                refuse('stale_binding', 'This session no longer holds the line (it was replaced).', 'Stop; the new session continues the work.')
            }
            return
        }
        const held = this.db
            .query<{ session_id: string; version: number }, [string]>('SELECT session_id, version FROM line_bindings WHERE line_id = ? ORDER BY version DESC LIMIT 1')
            .get(actor.lineId)
        if (!held || held.session_id !== actor.sessionId || held.version !== actor.bindingVersion) refuse('stale_binding', 'Your line is closed.', 'Stop working on it.')
    }

    private callerLine(actor: Actor): LineRow | null {
        if (actor.kind !== 'line') return null
        const line = this.store.line(actor.lineId)
        if (!isActive(line)) refuse('stale_binding', 'Your line is closed.', 'Stop working on it.')
        const binding = this.store.activeBinding(line.id)
        if (!binding || binding.session_id !== actor.sessionId || binding.version !== actor.bindingVersion) {
            refuse('stale_binding', 'This session no longer holds the line (it was replaced).', 'Stop; the new session continues the work.')
        }
        return line
    }

    private callerCategory(actor: Actor, line: LineRow | null): LineKind | 'user' | 'schedule' | 'system' {
        switch (actor.kind) {
            case 'user':
                return 'user'
            case 'rule':
                return 'system'
            case 'system':
                return actor.component === 'schedule' ? 'schedule' : 'system'
            case 'line':
                return line!.kind
        }
    }

    private isAncestor(ancestorId: string, lineId: string): boolean {
        return this.store.ancestry(lineId).some((l) => l.id === ancestorId)
    }

    /** May the caller control (pause, close) this line? The line itself, an ancestor, the user or the system. */
    private canControl(actor: Actor, callerLine: LineRow | null, target: LineRow): boolean {
        if (actor.kind !== 'line') return true
        if (!callerLine) return false
        if (callerLine.namespace !== target.namespace) return false
        if (callerLine.id === target.id) return true
        if (this.isAncestor(callerLine.id, target.id)) return true
        // A light line is controlled by the line that does its work too.
        const spec = this.store.spec(target.id)
        return spec?.assignee_line_id === callerLine.id
    }

    /* ============================================================== pause */

    /** Is the line, or any ancestor, held by an active pause? */
    /**
     * Why a line is paused: the reason of the active hold that governs it — its own, else the nearest
     * ancestor's; the newest hold on that line wins. Null when not paused. (trial, user, draft, spawn_failed, …)
     */
    pauseReason(lineId: string, now = this.now()): string | null {
        for (const l of this.store.ancestry(lineId)) {
            const holds = this.store.activeHoldsOn([l.id]).filter((h) => (h.until_at === null || h.until_at > now) && (h.reason !== QUICK_HOLD || l.id === lineId))
            if (holds.length) return holds.sort((a, b) => b.started_at - a.started_at)[0]!.reason
        }
        return null
    }

    isPaused(lineId: string, now = this.now()): boolean {
        const chain = this.store.ancestry(lineId).map((l) => l.id)
        // QUICK_HOLD is of the item alone: its ask to 小哈 stands under it, and has to get through.
        return this.store.activeHoldsOn(chain).some((h) => (h.until_at === null || h.until_at > now) && (h.reason !== QUICK_HOLD || h.line_id === lineId))
    }

    /* =============================================================== open */

    /** The limits between employees (talk.ts). Throws the refusal; nothing is written before. */
    mayTalk(actor: Actor, to: string[], text: string, requestId: string, ask = false): void {
        if (actor.kind !== 'line') return
        this.assertCaller(actor)
        // One message to several (@ several, @all): each one counts, the ones before it in this message too.
        to.forEach((id, i) => checkTalk(this.kernel, actor, { to: id, text, requestId, ask, already: i }))
    }

    async open(actor: Actor, input: OpenLineInput): Promise<OpenLineResult> {
        // send kind=ask / tell comes in here, not through post (seven follow-ups to a clone all went through).
        if ((input.kind === 'ask' || input.kind === 'tell') && input.assigneeLineId) checkFollowUp(this.kernel, actor, { to: input.assigneeLineId, text: input.message?.text ?? input.brief ?? '', requestId: input.requestId })
        if ((input.kind === 'ask' || input.kind === 'tell') && input.assigneeLineId) this.mayTalk(actor, [input.assigneeLineId], input.message?.text ?? input.brief ?? '', input.requestId, input.kind === 'ask')
        return this.write((tx) =>
            this.command(tx, actor, 'line_open', input.requestId, input, () => this.openInTx(tx, actor, input)),
        )
    }

    private openInTx(tx: Tx, actor: Actor, input: OpenLineInput): OpenLineResult {
        const now = this.now()
        const callerLine = this.callerLine(actor)
        const spec = LINE_KIND_REGISTRY[input.kind]
        if (!spec) refuse('invalid_input', `Unknown line kind ${String(input.kind)}`)
        const category = this.callerCategory(actor, callerLine)
        if (spec.openableBy && !spec.openableBy.includes(category)) {
            refuse('forbidden', `A ${category} caller cannot open a ${input.kind} line.`, input.kind === 'subtask' || input.kind === 'review' ? 'Only a task lead opens subtask and review lines.' : undefined)
        }

        // Parent: default to the caller's line. A line caller may only open under its own subtree.
        let parent: LineRow | null = null
        const parentId = input.parentId === undefined ? callerLine?.id ?? null : input.parentId
        if (parentId) {
            parent = this.store.line(parentId)
            if (!isActive(parent)) refuse('not_found', `Parent line ${parentId} is not active.`)
            if (callerLine && parent.id !== callerLine.id && !this.isAncestor(callerLine.id, parent.id)) {
                refuse('forbidden', 'You can only open lines under your own line.')
            }
            if (parent.namespace !== this.kernel.namespace) refuse('forbidden', 'Parent is in another namespace.')
        } else if (actor.kind === 'line') {
            refuse('forbidden', 'A line cannot open a root line.')
        }
        if (parent && !spec.light) {
            const depth = parent.depth + 1
            if (depth > MAX_LINE_DEPTH) refuse('depth_exceeded', `Line trees are at most ${MAX_LINE_DEPTH} levels deep.`, 'Do the work in your own session, or deliver and let your parent split it.')
        }

        // Light lines run on an assignee's session.
        let assignee: LineRow | null = null
        if (spec.light && input.kind !== 'chat') {
            if (!input.assigneeLineId) refuse('invalid_input', `A ${input.kind} line needs an assignee line.`)
            assignee = this.store.line(input.assigneeLineId)
            if (!isActive(assignee)) refuse('not_found', `Assignee line ${input.assigneeLineId} is not active.`)
            if (!LINE_KIND_REGISTRY[assignee.kind].holdsSession) refuse('invalid_input', 'The assignee must be a line with a session.')
            if (assignee.namespace !== this.kernel.namespace) refuse('forbidden', 'Assignee is in another namespace.')
        }

        const id = randomUUID()
        const status = initialLineStatus(input.kind)
        const upstream: LineUpstream = input.upstream ?? (parent ? 'line' : category === 'schedule' ? 'schedule' : category === 'user' ? 'user' : 'system')
        const placement = PlacementSchema.parse({ ...(parent ? this.parentPlacement(parent.id) : {}), ...(input.placement ?? {}) })
        const row: LineRow = {
            id,
            namespace: this.kernel.namespace,
            kind: input.kind,
            parent_id: parent?.id ?? null,
            root_id: parent?.root_id ?? id,
            // Light lines (ask, tell, run_light) are messages: they take their parent's depth, so a
            // deep line can still ask another employee. Work lines add one level (L3).
            depth: parent ? (spec.light ? parent.depth : parent.depth + 1) : 0,
            upstream,
            current_session_id: null,
            status,
            status_version: 0,
            expected_delivery: input.expectedDelivery ?? spec.defaultExpected,
            created_at: now,
            updated_at: now,
            closed_at: null,
        }
        this.store.insertLine(row)
        const deadline = input.deadlineAt ?? (input.kind === 'ask' ? now + this.opts.defaultAskMs : null)
        this.store.insertSpec({
            line_id: id,
            namespace: row.namespace,
            employee_id: this.resolveOwner(input, parent),
            assignee_line_id: assignee?.id ?? null,
            linked_ask_line_id: input.linkedAskLineId ?? null,
            successor_line_id: null,
            title: input.title ?? null,
            brief: input.brief ?? null,
            goal: input.goal ?? null,
            acceptance: input.acceptance ?? null,
            lifetime: spec.resident ? 'resident' : 'once',
            placement: JSON.stringify(placement),
            coordinates: JSON.stringify(input.coordinates ?? {}),
            deadline_at: deadline,
            timeout_notified_at: null,
            revive_lease_until: null,
            final_delivery_id: null,
            group_id: input.groupId ?? null,
            legacy_ref: null,
        })
        // The owner's folder must be allowed before a line that will hold a session is opened (no global fallback).
        if (spec.holdsSession && actor.kind !== 'system') this.assertWorkdirAllowed(id)
        // C: while frozen, an excepted employee keeps at most FROZEN_EXCEPT_MAX_CLONES clones alive at once.
        if (input.kind === 'clone' && this.instanceFrozen() && this.frozenExempt(id)) {
            const owner = this.store.spec(id)!.employee_id
            const alive = this.clonesAtWork(owner ?? '', id)
            if (alive >= FROZEN_EXCEPT_MAX_CLONES) {
                refuse('rate_limited', `Employee ${owner} already has ${alive} things at work; during the trial it may keep ${FROZEN_EXCEPT_MAX_CLONES} at once.`, 'Close or finish a clone first.')
            }
        }

        // An employee's own clones: 10 at work at once, as in the first version. One that handed in and rests takes no place, nor does an item of the user.
        if (input.kind === 'clone' && actor.kind === 'line' && row.upstream !== 'user') {
            const owner = this.store.spec(id)!.employee_id
            const alive = owner ? this.clonesAtWork(owner, id, true) : 0
            if (alive >= MAX_LIVE_CLONES) refuse('rate_limited', `${alive} clones of employee ${owner} are at work; ${MAX_LIVE_CLONES} is the limit.`, 'Wait until one hands in, then send the next. Close the ones that are done: line_update op=close.')
        }

        if (spec.slot) {
            const employeeId = input.employeeId
            if (!employeeId) refuse('invalid_input', `A ${input.kind} line needs an employee.`)
            const slotKey = spec.slot === 'main' ? 'main' : input.slotKey
            if (!slotKey || (spec.slot === 'key' && !slotKey.startsWith('key:'))) refuse('invalid_input', 'A key line needs slotKey "key:<name>".')
            const holder = this.store.slotLine(row.namespace, employeeId, slotKey)
            if (holder) refuse('conflict', `Employee ${employeeId} already has a ${slotKey} line.`, `Use line ${holder}.`)
            this.store.claimSlot(row.namespace, employeeId, slotKey, id, now)
        }
        if (parent) this.store.addMember(randomUUID(), parent.id, id, 'worker', now)
        this.ev({ type: 'line_opened', lineId: id as never, data: { kind: row.kind, parentId: row.parent_id, by: actorKey(actor) } })
        tx.hook('line.open')

        // S3: a main or key line opened while the instance is frozen gets the trial hold like the others.
        if (input.kind === 'main' || input.kind === 'key') this.holdIfFrozenInTx(tx, id, now)
        if (input.pauseReason) {
            const holdId = randomUUID()
            this.store.insertHold({ id: holdId, line_id: id, reason: input.pauseReason, by_actor: actorKey(actor), force: 0, started_at: now, until_at: null, released_at: null })
            this.ev({ type: 'line_paused', lineId: id as never, data: { holdId, reason: input.pauseReason, force: false } })
            tx.hook('pause.hold')
        }

        let spawnOperationId: string | null = null
        if (spec.holdsSession) {
            if (input.sessionId) {
                this.bindInTx(tx, row, input.sessionId, 'open')
            } else if (!this.isPaused(id, now) && this.autoSpawnAllowed(row, actor, input.handedByUser)) {
                spawnOperationId = this.requestSpawnInTx(tx, row, placement, 1)
            }
        }

        const queueIds: string[] = []
        if (input.message) {
            const dest = assignee ?? row
            // The user's own first message (or work the user handed over) counts as the user's (autospawn switch).
            // A draft (opened under a hold) is not handed over yet: itemAssign does that.
            const byUser = (actor.kind === 'user' && !input.pauseReason) || !!input.handedByUser
            const commandId = byUser ? this.userCommand('post', `open:${id}`) : this.systemCommand('post', `open:${id}`)
            queueIds.push(
                this.enqueueInTx(tx, {
                    commandId,
                    work: row,
                    destination: dest,
                    control: row,
                    sender: callerLine,
                    // The brief of a line that owes a delivery is its job: a trigger. Plain sessions get a message.
                    kind:
                        input.message.kind ??
                        (input.kind === 'ask' ? 'ask' : input.kind === 'tell' ? 'tell' : row.expected_delivery !== 'none' ? 'trigger' : 'message'),
                    text: input.message.text,
                    thread: spec.light ? id : null,
                    scope: input.message.scope ?? (input.kind === 'run_light' ? `run:${id}` : `private:${id}`),
                    replyTarget: input.message.replyTarget ?? null,
                    senderLabel: input.message.senderLabel ?? null,
                }),
            )
        }
        return { lineId: id, status: this.store.line(id)!.status, spawnOperationId, queueIds }
    }

    private parentPlacement(parentId: string): Partial<Placement> {
        const s = this.store.spec(parentId)
        if (!s) return {}
        try {
            const p = JSON.parse(s.placement) as Partial<Placement>
            // A child inherits the machine and directory, never the worktree flag.
            return { machineId: p.machineId, directory: p.directory, agent: p.agent }
        } catch {
            return {}
        }
    }

    /** A command row for scheduler-made messages (notices, open messages, results). */
    /** A command the user's hand stands behind (first message of a line the user opened or handed over). */
    private userCommand(operation: 'post', requestId: string): string {
        const ns = this.kernel.namespace
        const existing = this.store.command(ns, 'user', operation, requestId)
        if (existing) return existing.id
        const id = randomUUID()
        this.store.insertCommand({ id, namespace: ns, actor_id: 'user', operation, request_id: requestId, payload_hash: '-', result_json: null, created_at: this.now() })
        return id
    }

    private systemCommand(operation: 'post' | 'deliver', requestId: string): string {
        const ns = this.kernel.namespace
        const existing = this.store.command(ns, 'system:lines', operation, requestId)
        if (existing) return existing.id
        const id = randomUUID()
        this.store.insertCommand({ id, namespace: ns, actor_id: 'system:lines', operation, request_id: requestId, payload_hash: '-', result_json: null, created_at: this.now() })
        return id
    }

    /* ============================================================== spawn */

    /**
     * The employee's own session settings (employees table): folder, model, timezone. Empty fields and a missing
     * table or row give null for that field. Read-only.
     */
    employeeSettings(employeeId: string | null): { machineId: string | null; directory: string | null; model: string | null; timezone: string | null; agent: string | null } {
        const none = { machineId: null, directory: null, model: null, timezone: null, agent: null }
        if (!employeeId) return none
        const v = (x: string | null | undefined) => (x && x.trim() ? x.trim() : null)
        try {
            const r = this.db
                .query<{ directory: string | null; model: string | null; timezone: string | null }, [string]>('SELECT directory, model, timezone FROM employees WHERE id = ?')
                .get(employeeId)
            if (!r) return none
            // machine_id is read on its own: an old fixture table without the column still gives folder and model.
            let machineId: string | null = null
            try {
                machineId = v(this.db.query<{ m: string | null }, [string]>('SELECT machine_id AS m FROM employees WHERE id = ?').get(employeeId)?.m)
            } catch {
                machineId = null
            }
            let agent: string | null = null
            try { agent = v(this.db.query<{ a: string | null }, [string]>('SELECT agent AS a FROM employees WHERE id = ?').get(employeeId)?.a) } catch { /* an old fixture table */ }
            return { machineId, directory: v(r.directory), model: v(r.model), timezone: v(r.timezone), agent }
        } catch {
            return none // no employees table (tests, drills)
        }
    }

    /**
     * Session layer probe: is this machine online? Null = unknown (no probe wired). A start on an offline machine
     * waits for it (the op stays requested); it never moves to another machine.
     */
    machineOnlineProbe: ((machineId: string) => boolean) | null = null

    /** The machine a spawn recorded as 'default' (no machine named) ran on: the executor's default machine. */
    defaultMachineProbe: (() => string | null) | null = null

    /** the employee's thinking level (v2 table employee_settings, migration 16). */
    employeeEffort(employeeId: string | null): Placement['effort'] | null {
        if (!employeeId) return null
        try {
            const v = this.db
                .query<{ e: string | null }, [string, string]>('SELECT think_effort AS e FROM employee_settings WHERE namespace = ? AND employee_id = ?')
                .get(this.kernel.namespace, employeeId)?.e
            return (THINK_EFFORTS as readonly string[]).includes(v ?? '') ? (v as Placement['effort']) : null
        } catch {
            return null
        }
    }

    /**
     * The placement a session of this line starts with: what the line itself (or its parent, inherited at open)
     * names first; then its owner employee's folder and model; the executor's global default last. Used at every
     * start (new main line, line_open, itemAssign, revive, handoff), so a changed employee setting counts next time.
     */
    effectivePlacement(lineId: string): Placement {
        const spec = this.store.spec(lineId)
        const own = PlacementSchema.parse(JSON.parse(spec?.placement || '{}'))
        const emp = this.employeeSettings(spec?.employee_id ?? null)
        // Machine and folder come as a pair (a folder only exists on its machine):
        // - the line names a machine: that machine; its folder is the line's, else the employee's when it is the
        //   employee's machine, else none (the executor's folder for that machine);
        // - the line names only a folder: a folder of its owner's work, on the employee's machine;
        // - the line names neither: the employee's machine and folder together; only without both the global default.
        let machineId = own.machineId as string | undefined
        let directory = own.directory
        if (machineId !== undefined) directory = directory ?? (emp.machineId === machineId ? emp.directory ?? undefined : undefined)
        else if (directory !== undefined) machineId = emp.machineId ?? undefined
        else {
            machineId = emp.machineId ?? undefined
            directory = emp.directory ?? undefined
        }
        // The model says who runs it: Claude Code, Codex or Gemini. Without a model, who the line or the employee was made with.
        const model = resolveModel(own.model ?? emp.model), agent = own.agent === 'drill' ? own.agent : agentOfModel(model) ?? (own.agent !== 'claude' ? own.agent : emp.agent ?? own.agent)
        return PlacementSchema.parse({
            ...own,
            machineId,
            directory,
            agent,
            // By its name, also when nobody chose: the CLI has its own idea of the newest.
            model: model ?? defaultModelOf(agent),
            effort: own.effort ?? this.employeeEffort(spec?.employee_id ?? null) ?? undefined,
        })
    }

    /** User-facing opens and hand-overs: refuse at once when the owner's folder is outside MATEMIND_ALLOWED_WORKDIRS. */
    private assertWorkdirAllowed(lineId: string): void {
        const p = this.effectivePlacement(lineId), dir = p.directory
        const refusal = dir ? workdirRefusal(dir, this.opts.allowedWorkdirs) : null
        if (refusal) refuse('invalid_input', refusal, 'Pick a folder under MATEMIND_ALLOWED_WORKDIRS in the employee settings.')
        this.assertAgentThere(p)
    }

    /** What a machine can run besides Claude, as its runner says. null = it does not say (an older runner): then the start finds out. */
    machineAgentsProbe: (() => readonly { id: string; name: string; active?: boolean; agents: readonly string[] | null }[]) | null = null
    /** Said at once and in words, not after three starts that fail. */
    private assertAgentThere(p: Placement): void {
        if (p.agent !== 'codex' && p.agent !== 'gemini') return
        const id = p.machineId ?? this.defaultMachineProbe?.() ?? null, m = id ? this.machineAgentsProbe?.().find((x) => x.id === id) : null
        if (m?.agents?.includes(`${p.agent}:paid`)) refuse('invalid_input', `${m.name} 的 ${AGENT_LABEL[p.agent]} 是按量付费登录（API key），试用期不开放，换一个模型`, 'Pick a Claude model, or a machine where it is signed in with a subscription.')
        if (m?.agents && !m.agents.includes(p.agent)) refuse('invalid_input', `${m.name} 上没装 ${AGENT_LABEL[p.agent]}，或者还没登录，换一个模型`, 'Pick a Claude model, or a machine that has it.')
    }

    /**
     * R5: the one place a session is asked for. While the instance is frozen (trial) only resident lines
     * (main, key — their own trial holds keep them idle) and the drill executor get a session; any other
     * line stays without one and starts after the unfreeze (tick picks up opening lines with work waiting).
     */
    spawnFrozen(line: LineRow, placement: Placement): boolean {
        // S3: the drill exemption needs the drill executor itself (no fallback to a real one).
        if (this.drillPlacement(placement)) return false
        // C: MATEMIND_TRIAL_FROZEN_EXCEPT — lines owned by an excepted employee start while the instance stays frozen.
        if (this.frozenExempt(line.id)) return false
        // T4: the instance switch MATEMIND_TRIAL_FROZEN=1 stops every session start, resident lines too.
        if (this.kernel.flags.trialFrozen) return true
        if (LINE_KIND_REGISTRY[line.kind].resident) return false
        return this.instanceFrozen()
    }

    /**
     * MATEMIND_TRIAL_FROZEN_EXCEPT=<employee id>[,…] (kernel.flags.trialFrozenExcept; the environment until the flag is
     * there). The instance stays frozen; only the start and resume checks let these employees' own lines pass.
     */
    frozenExceptIds(): Set<string> {
        const fromFlags = (this.kernel.flags as { trialFrozenExcept?: readonly string[] }).trialFrozenExcept
        const raw = fromFlags ?? (process.env.MATEMIND_TRIAL_FROZEN_EXCEPT ?? '').split(',')
        return new Set(raw.map((x) => x.trim()).filter(Boolean))
    }

    /**
     * A line passes the freeze when its owner (the line's, else its root's) is an excepted employee: its main line,
     * the clones it opens, its items. Work moved from v1 (a non-resident line in the chain with legacy_ref, or a
     * 'migrated' hold) stays frozen, as do all other employees' lines.
     */
    frozenExempt(lineId: string): boolean {
        const ids = this.frozenExceptIds()
        if (ids.size === 0) return false
        const line = this.store.line(lineId)
        if (!line) return false
        const chain = this.store.ancestry(lineId)
        for (const l of chain) {
            if (!LINE_KIND_REGISTRY[l.kind].resident && this.store.spec(l.id)?.legacy_ref) return false
        }
        if (this.db.query(`SELECT 1 FROM line_pause_holds WHERE line_id = ? AND reason = 'migrated' AND released_at IS NULL`).get(lineId)) return false
        const owner = this.store.spec(lineId)?.employee_id ?? this.store.spec(line.root_id)?.employee_id
        return !!owner && ids.has(owner)
    }

    private drillPlacement(placement: { agent?: string }): boolean {
        return placement.agent === 'drill' && !!this.kernel.executors.find('drill')
    }

    private requestSpawnInTx(tx: Tx, line: LineRow, placement: Placement, attempt: number, intent: 'rebind' | null = null): string | null {
        if (this.spawnFrozen(line, placement)) return null
        const now = this.now()
        const id = newId('sp', now)
        const machine = this.effectivePlacement(line.id).machineId ?? placement.machineId ?? 'default'
        this.store.insertSpawn({
            id,
            line_id: line.id,
            attempt,
            machine_id: machine,
            status: 'requested',
            session_id: null,
            lease_until: now + this.opts.spawnLeaseMs,
            created_at: now,
            updated_at: now,
            error: null,
            intent,
        })
        this.ev({ type: 'spawn', lineId: line.id as never, data: { operationId: id, status: 'requested', machineId: machine } })
        tx.outbox({ topic: 'lines.spawn', payload: { topic: 'lines.spawn', operationId: id } })
        return id
    }

    private async runSpawn(operationId: string): Promise<void> {
        const op = this.store.spawn(operationId)
        // T4: a 'started' op whose RPC outcome was unknown is retried by the outbox with the same operationId
        // while its spawn lease runs (the runner answers a repeat with the same session, X1).
        if (!op || (op.status !== 'requested' && !(op.status === 'started' && (op.lease_until ?? 0) > this.now()))) return
        const line = this.store.line(op.line_id)
        const spec = this.store.spec(op.line_id)
        if (!line || !spec) return
        // A pause that landed after line_open: the op waits (requested) and resume sends it again (scenario 16a).
        if (this.isPaused(line.id)) return
        // S3: a spawn asked for before the freeze does not start now. The op is abandoned (not a failure);
        // after the unfreeze tick asks again.
        if (this.spawnFrozen(line, PlacementSchema.parse(JSON.parse(spec.placement)))) {
            await this.write(() => {
                if (this.store.casSpawn(operationId, ['requested', 'started'], 'abandoned', this.now(), { error: 'frozen' })) {
                    this.ev({ type: 'spawn', lineId: line.id as never, data: { operationId, status: 'abandoned', machineId: op.machine_id } })
                }
            })
            return
        }
        let sessionId: string
        // The employee's own folder and model fill what the line's placement leaves open (global defaults last).
        const placement = this.effectivePlacement(line.id)
        const refusal = placement.directory ? workdirRefusal(placement.directory, this.opts.allowedWorkdirs) : null
        if (refusal) {
            // Not silently moved to the global folder: the start fails with the reason (backoff, hold or fail follow).
            await this.write((tx) => {
                if (this.store.casSpawn(operationId, ['requested', 'started'], 'failed', this.now(), { error: refusal })) {
                    this.ev({ type: 'spawn', lineId: line.id as never, data: { operationId, status: 'failed', machineId: op.machine_id } })
                    this.failOrHoldAfterSpawnFailuresInTx(tx, this.store.line(line.id)!)
                }
            })
            return
        }
        // The machine is offline: wait for it. The op stays requested (no failure, no other machine); tick
        // renews its lease and asks again once the machine is back.
        if (placement.machineId && this.machineOnlineProbe && !this.machineOnlineProbe(placement.machineId)) {
            await this.write(() => {
                this.db
                    .query(`UPDATE spawn_operations SET lease_until = ?, updated_at = ?, error = ? WHERE id = ? AND status = 'requested'`)
                    .run(this.now() + this.opts.spawnLeaseMs, this.now(), `${MACHINE_WAIT}${placement.machineId}`, operationId)
            })
            return
        }
        let statusPack = ''
        try {
            statusPack = await this.kernel.statusPack.render(line.id)
        } catch {
            statusPack = '' // memory not wired (tests, drills): the brief still arrives as the first queued message
        }
        // A line that had a session before: the new one gets the handoff (brief, last delivery, last turns, open asks).
        // Who the session is and the rules it works by. Without it the session still starts, as nobody.
        const systemPrompt = await this.startSystemPrompt(line.id)
        // It takes its own conversation up again when it can; the handoff is for when it cannot.
        const handoff = buildHandoff(this.db, line.id, handedAt(this.db, line.id) !== null ? HANDED_LIMITS : {}), resumeFrom = this.resumeFrom(op)
        if (handoff) this.handoffs.set(operationId, handoff)
        let start: SpawnResult
        try {
            const res = await this.executorFor(placement.agent).spawn({ operationId, lineId: line.id as never, attempt: op.attempt, placement, statusPack, ...(systemPrompt ? { systemPrompt } : {}), ...(handoff ? { handoff: handoff.text } : {}), ...(resumeFrom.length ? { resumeFrom: resumeFrom as SessionId[] } : {}) })
            start = res
            sessionId = res.sessionId
            if (!res.resumed) this.updates.began(res.sessionId, this.pluginsOf(line.id)?.key ?? '', systemPrompt, placement.agent) // a resumed one gets its identity with its first round
        } catch (error) {
            // S5: a timeout says nothing about the outcome — the runner may have built the session. Keep the
            // operationId (started, lease running): a runner reconnect listing it is adopted; only when the lease
            // runs out without it is a new attempt asked for. A definite error fails the op as before.
            // T4: a broken link is as unknown as a timeout. The op stays started and the error goes back to the
            // outbox, which retries this same operationId within the spawn lease; never a new id for it.
            const unknown = spawnOutcomeUnknown(error)
            await this.write(() => {
                this.store.lateSpawnError(operationId, String(error).slice(0, 1000))
                if (unknown) {
                    this.store.casSpawn(operationId, ['requested'], 'started', this.now(), { error: `outcome unknown: ${String(error).slice(0, 200)}` })
                    return
                }
                if (this.store.casSpawn(operationId, ['requested', 'started'], 'failed', this.now(), { error: String(error) })) {
                    this.ev({ type: 'spawn', lineId: line.id as never, data: { operationId, status: 'failed', machineId: op.machine_id } })
                }
            })
            if (unknown && (this.store.spawn(operationId)?.lease_until ?? 0) > this.now()) throw error
            return
        }
        await this.adoptSpawned(operationId, sessionId, start)
    }

    /**
     * The sessions whose conversation a new start may take up again, newest first. None for account.rebind (the account
     * is spent), and none after two starts in a row that took it up and died at once: the next one starts empty, or it would
     * fail for ever. One such end says nothing yet: the user closed it, or the machine went down, before its first round.
     */
    private resumeFrom(op: SpawnRow): string[] {
        if (op.intent === 'rebind') return []
        const last = this.db.query<{ resumed: number; error: string | null }, [string, number]>(`SELECT resumed, error FROM spawn_operations WHERE line_id = ? AND attempt < ? AND status IN ('bound','stopped') ORDER BY attempt DESC LIMIT 2`).all(op.line_id, op.attempt)
        if (last.length === 2 && last.every((o) => o.resumed && o.error === EARLY_DEATH)) return []
        // Not the conversation of the employee who had the item before: another folder, another identity. Far enough back: a
        // session closed within seconds knows neither account nor conversation, and there may be several in a row.
        return this.db.query<{ session_id: string }, [string, number]>('SELECT session_id FROM line_bindings WHERE line_id = ? AND bound_at >= ? ORDER BY version DESC LIMIT 20').all(op.line_id, handedAt(this.db, op.line_id) ?? 0).map((r) => r.session_id)
    }

    /** A spawn reported its session: bind it, or stop it when the line no longer wants it. */
    private async adoptSpawned(operationId: string, sessionId: string, start?: SpawnResult): Promise<void> {
        // T7: a round the line left on its old session is settled by the one rule before the new session binds.
        const op0 = this.store.spawn(operationId)
        const seen = op0 ? await this.leftRoundEvidence(op0.line_id, sessionId) : null
        await this.write((tx) => {
            const now = this.now()
            const op = this.store.spawn(operationId)
            if (!op) return
            const line = this.store.line(op.line_id)
            if (op.status === 'bound' && op.session_id === sessionId) return
            // Wanted: the op is still active, the line is active, and this is the line's latest attempt.
            // A paused line (or one under a paused ancestor) takes no session: pause cascades (AD-17, s16).
            // A spawn that comes back during the pause is stopped; resume starts a new one.
            // S5: a late spawn never replaces a healthy binding — the line must have no session, or an offline
            // one, unless the session is this very one. The late session is the only one archived.
            const holder = line?.current_session_id ?? null
            // T11: an account.rebind spawn is meant to replace the live session.
            const healthyOther = !!holder && holder !== sessionId && this.presence(holder) !== 'offline' && op.intent !== 'rebind'
            const wanted =
                (op.status === 'requested' || op.status === 'started') &&
                isActive(line) &&
                this.store.spawnAttempts(op.line_id) === op.attempt &&
                !this.isPaused(op.line_id, now) &&
                !healthyOther
            if (!wanted) {
                // Orphan: the op was abandoned, another attempt already bound the line, or the line is paused. Stop it.
                if (op.status === 'requested' || op.status === 'started') {
                    // T12: requested → stopped is not in SPAWN_STATE_MACHINE; it did start (a session came back).
                    this.store.casSpawn(operationId, ['requested'], 'started', now, { sessionId })
                    this.store.casSpawn(operationId, ['started'], 'stopped', now, { sessionId })
                }
                tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(op.line_id), sessionId } })
                this.ev({ type: 'spawn', lineId: op.line_id as never, data: { operationId, status: 'stopped', machineId: op.machine_id } })
                return
            }
            this.store.casSpawn(operationId, ['requested'], 'started', now, { sessionId })
            this.store.casSpawn(operationId, ['started'], 'bound', now, { sessionId })
            if (start?.resumed) this.db.query('UPDATE spawn_operations SET resumed = 1 WHERE id = ?').run(operationId)
            this.ev({ type: 'spawn', lineId: op.line_id as never, data: { operationId, status: 'bound', machineId: op.machine_id } })
            tx.hook('spawn.bind')
            const previous = line.current_session_id
            this.settleLeftInTx(tx, line.id, sessionId, seen, 'the line moved to a new session')
            const reason = this.store.maxBindingVersion(line.id) > 0 ? 'wake' : op.attempt > 1 ? 'retry' : 'open'
            // The handoff the new session got goes into the rebound event (to check later what it knew).
            const handoff = start?.resumed ? undefined : this.handoffs.get(operationId)
            this.handoffs.delete(operationId)
            const wake = start?.resumed !== undefined ? { how: start.resumed ? 'resumed' as const : 'handoff' as const, ...(start.notResumed ? { why: start.notResumed.slice(0, 50) } : {}) } : undefined
            // Event data is capped (512 bytes): the event keeps a digest; the full text is the new session's
            // first message (status-pack) in its transcript, and sha256 ties the two together.
            this.bindInTx(
                tx, line, sessionId, reason,
                { ...(wake ? { wake } : {}), ...(handoff ? { handoff: { previousSessionId: handoff.previousSessionId, turns: handoff.turns, truncated: handoff.truncated, chars: handoff.text.length, sha256: createHash('sha256').update(handoff.text).digest('hex').slice(0, 16) } } : {}) },
            )
            // It slept: how long the words that woke it waited, and what it came back with.
            this.db.query(`UPDATE line_sleeps SET woke_at = ?1, wake_how = ?2, wake_ms = ?1 - (SELECT min(created_at) FROM line_queue WHERE destination_line_id = ?3 AND status = 'pending')
                WHERE line_id = ?3 AND mode = 'on' AND woke_at IS NULL`).run(now, wake?.how ?? 'handoff', line.id)
            // A revived line drops the dead session; that session is stopped if it ever returns.
            if (previous && previous !== sessionId) tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(line.id), sessionId: previous } })
        })
    }

    /* ============================================================ binding */

    private bindInTx(
        tx: Tx,
        line: LineRow,
        sessionId: string,
        reason: 'open' | 'account' | 'compact' | 'resume' | 'wake' | 'retry',
        extra?: { wake?: { how: 'resumed' | 'handoff'; why?: string }; handoff?: { previousSessionId: string; turns: number; truncated: boolean; chars: number; sha256: string } },
    ): number {
        const now = this.now()
        const previous = line.current_session_id
        const other = this.store.lineBySession(sessionId)
        if (other && other.id !== line.id) refuse('conflict', `Session ${sessionId} already holds line ${other.id}.`)
        this.store.unbind(line.id, now)
        const version = this.store.maxBindingVersion(line.id) + 1
        this.store.insertBinding({ id: randomUUID(), line_id: line.id, session_id: sessionId, version, reason, bound_at: now, unbound_at: null })
        this.store.setCurrentSession(line.id, sessionId, now)
        // Another process, perhaps on an account the user picked: what waits for quota is tried once more.
        if (previous !== sessionId && reason !== 'compact') this.endQuotaWaitInTx(line.id)
        const fresh = this.store.line(line.id)!
        this.transitionInTx(fresh, 'bound')
        this.ev({ type: 'rebound', lineId: line.id as never, data: { from: previous, to: sessionId, reason, version, ...(extra ?? {}) } })
        tx.hook('binding.rebind')
        tx.add({ type: 'bound', lineId: line.id, sessionId, version, previous })
        tx.add({ type: 'dispatch', lineId: line.id })
        return version
    }

    /* ========================================================= transitions */

    private transitionInTx(line: LineRow, t: LineTransition): LineStatus {
        const to = resolveLineTransition(line.kind, line.status, t)
        if (!to) refuse('invalid_transition', `A ${line.kind} line in ${line.status} cannot ${t}.`)
        if (to === line.status) return to
        if (!this.store.casStatus(line.id, line.status_version, to, this.now())) {
            refuse('conflict', `Line ${line.id} changed while you acted.`, 'Read it again and retry.')
        }
        this.ev({ type: 'line_status', lineId: line.id as never, data: { from: line.status, to, transition: t } })
        return to
    }

    /* ============================================================ enqueue */

    private enqueueInTx(
        tx: Tx,
        i: {
            commandId: string
            work: LineRow
            destination: LineRow
            control: LineRow
            sender: LineRow | null
            kind: QueueKind
            text: string
            thread: string | null
            scope: string
            replyTarget: string | null
            senderLabel?: string | null
        },
    ): string {
        const now = this.now()
        if (!LINE_KIND_REGISTRY[i.destination.kind].holdsSession) refuse('invalid_input', `Line ${i.destination.id} has no session to receive messages.`)
        if (!ACTIVE_STATUSES.has(i.destination.status)) refuse('not_found', `Line ${i.destination.id} is closed.`)
        for (const l of [i.work, i.control, i.destination]) {
            if (l.namespace !== this.kernel.namespace) refuse('forbidden', 'Cross-namespace message.')
        }
        const id = randomUUID()
        this.store.insertQueue({
            id,
            namespace: this.kernel.namespace,
            command_id: i.commandId,
            work_line_id: i.work.id,
            destination_line_id: i.destination.id,
            control_line_id: i.control.id,
            sender_line_id: i.sender?.id ?? null,
            scope: i.scope,
            reply_target: i.replyTarget,
            thread: i.thread,
            kind: i.kind,
            // A label without a sender line (a user in a group, a schedule) is kept in the text.
            text: !i.sender && i.senderLabel ? `[${i.senderLabel}] ${i.text}` : i.text,
            status: 'pending',
            round_id: null,
            created_at: now,
            updated_at: now,
            completed_at: null,
            error: null,
        })
        this.ev({ type: 'enqueued', lineId: i.destination.id as never, data: { queueId: id, kind: i.kind, from: i.sender?.id ?? null } })
        tx.hook('line_queue.enqueue')
        if (this.eventActor === 'user' && !i.sender && i.kind !== 'notice') {
            // A message the user wrote: the memory context distils the user's own words from it.
            // memory.ingest is the memory context's only entry (it reads the line_queue row, AD-21);
            // the user_message event is for the monitor and the ops page.
            this.ev({ type: 'user_message', lineId: i.work.id as never, data: { messageId: id } }, `user_message:${id}`)
            this.kernel.outbox.enqueue('memory.ingest', { sourceRef: `message:${id}`, lineId: i.work.id })
        }
        tx.add({ type: 'dispatch', lineId: i.destination.id })
        return id
    }

    /** Post a message to one or more destination lines. */
    async post(actor: Actor, input: PostInput): Promise<{ queueIds: string[]; replayed?: boolean }> {
        // Before the write: the refusal leaves its decision card in the inbox (talk.ts).
        for (const t of new Set(input.to)) checkFollowUp(this.kernel, actor, { to: t, text: input.text, requestId: input.requestId })
        return this.write((tx) =>
            this.command(tx, actor, 'post', input.requestId, input, (commandId) => {
                const callerLine = this.callerLine(actor)
                const work = this.store.line(input.workLineId ?? callerLine?.id ?? '')
                if (!isActive(work)) refuse('not_found', 'Work line not found or closed.')
                const control = input.controlLineId ? this.store.line(input.controlLineId) : work
                if (!isActive(control)) refuse('not_found', 'Control line not found or closed.')
                if (callerLine && !this.canControl(actor, callerLine, work) && !this.isMember(work.id, callerLine.id)) {
                    refuse('forbidden', 'You can only post for your own work.')
                }
                const targets = [...new Set(input.to)]
                if (targets.length === 0) refuse('invalid_input', 'No destination.')
                const queueIds: string[] = []
                for (const t of targets) {
                    const dest = this.store.line(t)
                    if (!dest) refuse('not_found', `Line ${t} not found.`)
                    // The user says more in an item 小哈 answered: its owner takes it on (QUICK_HOLD).
                    if (actor.kind === 'user') {
                        for (const h of this.store.activeHoldsOn([dest.id])) if (h.reason === QUICK_HOLD) this.store.releaseHold(h.id, this.now())
                        if (isActive(dest)) this.takeOverInTx(dest)
                        this.endSnoozeInTx(tx, dest)
                        // Words that wait for quota go with these: the user may have added an account.
                        this.endQuotaWaitInTx(dest.id)
                    }
                    queueIds.push(
                        this.enqueueInTx(tx, {
                            commandId,
                            work,
                            destination: dest,
                            control,
                            sender: callerLine,
                            kind: input.kind,
                            text: input.text,
                            thread: input.thread ?? null,
                            scope: input.scope ?? `private:${work.id}`,
                            replyTarget: input.replyTarget ?? null,
                            senderLabel: input.senderLabel ?? null,
                        }),
                    )
                }
                return { queueIds }
            }),
        )
    }

    /**
     * The user speaks in a thing they had put aside (挂起), or answers it: then it is not put aside any more, and is on their list again.
     * Only 挂起 ends so, on this line and on the item it is a part
     * of; every other hold stays, and so does what stands on the dialogue of the employee above.
     */
    private endSnoozeInTx(tx: Tx, line: LineRow): void {
        const lines = this.store.ancestry(line.id).filter((l) => l.id === line.id || !LINE_KIND_REGISTRY[l.kind].resident), now = this.now()
        // As when its time is over: a frozen instance starts nothing by it.
        for (const h of this.store.activeHoldsOn(lines.map((l) => l.id))) if (h.reason === 'snooze') this.updateInTx(tx, { kind: 'system', component: 'lines' }, { requestId: `spoke:${h.id}`, lineId: h.line_id, action: 'resume', holdId: h.id })
        const aside = lines.filter((l) => this.db.query('SELECT 1 FROM item_marks WHERE namespace = ? AND line_id = ? AND snoozed_until > ?').get(l.namespace, l.id, now) !== null)
        if (aside.length) mark(this.kernel, { lineIds: aside.map((l) => l.id), snoozedUntil: null })
    }

    /** Words the user said after they put the thing aside, and that still lie there: an answer on a card, or from before this was so. */
    private async endSnoozesSpokenIn(): Promise<void> {
        const held = this.db.query<HoldRow, [string]>("SELECT h.* FROM line_pause_holds h JOIN work_lines w ON w.id = h.line_id WHERE h.released_at IS NULL AND h.reason = 'snooze' AND w.namespace = ?").all(this.kernel.namespace)
        for (const h of held) {
            const spoke = this.store.subtree(h.line_id).find((l) => isActive(l) && this.db.query(`SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id = ? AND q.status = 'pending' AND q.created_at >= ?
                AND q.kind = 'message' AND q.sender_line_id IS NULL AND (c.actor_id = 'user' OR c.request_id LIKE 'answered:%') LIMIT 1`).get(l.id, h.started_at) !== null)
            if (spoke) await this.write((tx) => this.endSnoozeInTx(tx, spoke))
        }
    }

    /** quotaWait.ts: the words of this line that wait for quota may go now. */
    private endQuotaWaitInTx(lineId: string): void {
        const now = this.now(), waits = this.store.pendingFor(lineId).filter((q) => (quotaWaitOf(q.error) ?? 0) > now)
        this.store.setQueueStatus(waits.map((q) => q.id), 'pending', now, { error: quotaMark(0) })
    }

    private isMember(lineId: string, memberLineId: string): boolean {
        return this.store.members(lineId).some((m) => m.member_line_id === memberLineId)
    }

    /* =========================================================== dispatch */

    /**
     * Idle, or busy in name only: for falseBusyMs it says busy, with no round on it and no tool called. A CLI can keep saying
     * busy after its turn is over. Words it
     * gets are safe either way: a CLI that really works takes them after its turn.
     */
    private takesWords(lineId: string, sessionId: string): boolean {
        const presence = this.presence(sessionId)
        if (presence !== 'busy') return presence === 'idle'
        if (this.store.activeRoundForSession(sessionId) || this.store.activeRoundForDest(lineId)) return false
        const since = this.kernel.liveness.busySince?.(sessionId as SessionId) ?? null
        const long = (from: number) => this.now() - from >= this.opts.falseBusyMs
        return since !== null && long(since) && long(this.store.lastToolCall(lineId))
    }

    /** Claim and send the next round for a destination line, if the gate is open. */
    async dispatch(lineId: string): Promise<void> {
        if (this.dispatching.has(lineId)) return
        this.dispatching.add(lineId)
        try {
            const line = this.store.line(lineId)
            if (!isActive(line) || !line.current_session_id) return
            if (!this.takesWords(line.id, line.current_session_id)) return
            // Only word of what the user closed, a moment ago: more may follow, and one notice says it all. tick comes back.
            const waiting = this.store.pendingFor(lineId, 5)
            if (waiting.length > 0 && waiting.every((q) => isCloseNotice(q) && this.now() - q.created_at < SETTLE_MS)) return
            if (await this.renewed(line)) return
            await this.write((tx) => {
                const roundId = this.claimInTx(lineId)
                if (roundId) {
                    tx.hook('round.claim')
                    tx.add({ type: 'send', roundId })
                }
            })
        } finally {
            this.dispatching.delete(lineId)
        }
    }

    /** Its model or thinking level was changed: words are waiting, so the old session goes and a new one takes them, with the handoff. */
    private async renewed(line: LineRow): Promise<boolean> {
        const asks = (): boolean => (JSON.parse(this.store.spec(line.id)?.placement || '{}') as Placement).renew === true
        if (!asks() || this.isPaused(line.id) || this.store.pendingFor(line.id, 1).length === 0) return false
        const gone = await this.write((tx) => {
            const now = this.now(), fresh = this.store.line(line.id), old = fresh?.current_session_id
            if (!isActive(fresh) || !old || !asks() || this.store.activeRoundForDest(line.id) || this.store.activeRoundForSession(old)) return false
            this.store.unbind(line.id, now)
            this.store.setCurrentSession(line.id, null, now)
            this.db.query("UPDATE line_specs SET placement = json_remove(placement, '$.renew') WHERE line_id = ?").run(line.id)
            // The user asked for it, no session broke: the limit of one restart a minute is not for this.
            this.store.setSpecField(line.id, 'revive_lease_until', null)
            this.ev({ type: 'line_status', lineId: line.id as never, data: { from: fresh.status, to: fresh.status, transition: 'session_gone', reason: 'settings', sessionId: old } })
            tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(line.id), sessionId: old } })
            return true
        })
        if (gone) await this.revive(this.store.line(line.id)!)
        return gone
    }

    /** 休眠 (sleep.ts): the line lets its idle session go, and its process ends. False when words came meanwhile: it stays. */
    async letSleep(lineId: string, sessionId: string): Promise<boolean> {
        return this.write((tx) => {
            const now = this.now(), line = this.store.line(lineId)
            if (!isActive(line) || line.current_session_id !== sessionId || this.presence(sessionId) !== 'idle') return false
            if (this.store.activeRoundForDest(lineId) || this.store.activeRoundForSession(sessionId) || this.store.pendingFor(lineId, 1).length) return false
            this.store.unbind(lineId, now)
            this.db.query('UPDATE work_lines SET current_session_id = NULL WHERE id = ?').run(lineId) // updated_at stays: nothing happened to the thing itself
            this.store.setSpecField(lineId, 'revive_lease_until', null)
            this.ev({ type: 'line_status', lineId: lineId as never, data: { from: line.status, to: line.status, transition: 'session_gone', reason: 'asleep', sessionId } })
            tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(lineId), sessionId } })
            return true
        })
    }

    /** Execution gate (§3 占位). Returns the new round id or null. */
    private claimInTx(lineId: string): string | null {
        const now = this.now()
        const line = this.store.line(lineId)
        if (!isActive(line) || !line.current_session_id) return null
        const sessionId = line.current_session_id
        if (this.store.activeRoundForSession(sessionId) || this.store.activeRoundForDest(lineId)) return null
        if (this.isPaused(lineId, now)) return null
        const binding = this.store.activeBinding(lineId)
        if (!binding || binding.session_id !== sessionId) return null

        const pending = this.store.pendingFor(lineId)
        // Its account has no quota and no other one can take over: all that waits here would only be refused (quotaWait.ts).
        if (pending.some((row) => (quotaWaitOf(row.error) ?? 0) > now)) return null
        const ready: QueueRow[] = []
        const pausedCache = new Map<string, boolean>()
        for (const row of pending) {
            const control = this.store.line(row.control_line_id)
            if (!isActive(control)) {
                this.store.setQueueStatus([row.id], 'canceled', now, { error: 'control line closed' })
                continue
            }
            let paused = pausedCache.get(row.control_line_id)
            if (paused === undefined) {
                paused = this.isPaused(row.control_line_id, now)
                pausedCache.set(row.control_line_id, paused)
            }
            if (!paused) ready.push(row)
        }
        const head = ready[0]
        if (!head) return null
        // Bounded batch: same destination, scope and reply target only (G-R9).
        const batch = ready.filter((r) => r.scope === head.scope && r.reply_target === head.reply_target).slice(0, this.opts.maxBatch)
        const roundId = randomUUID()
        try {
            this.store.insertRound({
                id: roundId,
                namespace: line.namespace,
                destination_line_id: lineId,
                session_id: sessionId,
                binding_version: binding.version,
                scope: head.scope,
                status: 'claimed',
                attempts: 0,
                last_attempt_id: null,
                lease_until: now + this.opts.ackTimeoutMs,
                outcome: null,
                turn_message_id: null,
                created_at: now,
                sent_at: null,
                acked_at: null,
                finished_at: null,
            })
        } catch (error) {
            if (String(error).includes('UNIQUE')) return null // another claimer won the gate
            throw error
        }
        this.store.setQueueStatus(batch.map((r) => r.id), 'enqueued', now, { roundId })
        this.ev({ type: 'round_claimed', lineId: lineId as never, data: { roundId, sessionId, items: batch.length } })
        return roundId
    }

    /** The number of the hand-in behind a result, for accept and rework. An answer to an ask has none: it is closed. */
    private handInOf(q: QueueRow): { deliveryId?: string } {
        const id = this.db.query<{ id: string }, [string, string]>(`SELECT d.id FROM deliveries d JOIN work_lines w ON w.id = d.line_id WHERE d.line_id = ? AND d.queue_id = ? AND w.kind NOT IN ('ask','tell')`).get(q.work_line_id, q.id)?.id
        return id ? { deliveryId: id } : {}
    }

    private roundPayload(round: RoundRow, attemptId: string): InjectRound {
        const items: RoundItem[] = this.store.roundItems(round.id).map((q) => ({
            queueId: q.id as never,
            workLineId: q.work_line_id as never,
            kind: q.kind,
            ...(q.thread ? { thread: q.thread } : {}),
            ...(q.reply_target ? { replyTarget: q.reply_target } : {}),
            ...this.senderLabel(q),
            ...(q.kind === 'result' ? this.handInOf(q) : {}),
            text: q.text,
        }))
        // It stands under the words, as background: the page cuts it off them.
        let note = ''
        try { note = items.length ? this.kernel.roundNotes?.note(round.destination_line_id, round.id) ?? '' : '' } catch (error) { console.warn('[lines] round goes without its notes:', error) }
        try { note = [note, items.length ? sleepNote(this.kernel, round.destination_line_id, round.id) : ''].filter(Boolean).join('\n') } catch (error) { console.warn('[lines] round goes without what happened while it slept:', error) }
        if (this.store.roundItems(round.id).some((q) => quotaWaitOf(q.error) !== null)) note = [AGAIN_NOTE, note].filter(Boolean).join('\n')
        try { note = [brokenNote(this.db, round), this.behind(round), note].filter(Boolean).join('\n') } catch (error) { console.warn('[lines] round goes without what its sender wrote next:', error) }
        const last = items.at(-1)
        if (note && last) last.text += `${last.text.includes(BACKGROUND_MARK) ? '\n' : BACKGROUND_MARK}${note}`
        const readBy = readByOf(this.db, round)
        return { roundId: round.id as never, attemptId, bindingVersion: round.binding_version, items, ...(readBy ? { readBy } : {}) }
    }

    /** What the senders of this round wrote next (behind.ts). What is paused or closed does not come, so it is not shown. */
    private behind(round: RoundRow): string {
        const now = this.now()
        const free = (q: QueueRow) => isActive(this.store.line(q.control_line_id)) && !this.isPaused(q.control_line_id, now)
        return [stopsBehind(this.db, round, this.isAbove, free), behindNote(this.db, round, free, (q) => this.senderLabel(q).from ?? '')].filter(Boolean).join('\n')
    }

    /** Send (or resend with the same roundId) one round. */
    private async sendRound(roundId: string): Promise<void> {
        const round = this.store.round(roundId)
        if (!round || (round.status !== 'claimed' && round.status !== 'sent')) return
        // 停下: a round the user broke off is never sent again (lease resend, unknown ledger), whatever the reason it is still open.
        if (this.isStopped(round.id)) {
            await this.write((tx) => { this.endStoppedInTx(tx, round.id) })
            return
        }
        // T7: never send to a session that lost the binding (revive, account switch, reconnect).
        if (this.store.line(round.destination_line_id)?.current_session_id !== round.session_id) {
            await this.settleLeftRound(round.id)
            return
        }
        // R9: before every send, the destination and every item's control line must still be free. A pause
        // that landed after the claim: a round never sent goes back to pending; one sent before is not
        // re-sent now (the CLI may have it) — the lease brings it back later.
        const now0 = this.now()
        const held = this.isPaused(round.destination_line_id, now0) || this.store.roundItems(round.id).some((q) => this.isPaused(q.control_line_id, now0))
        if (held) {
            if (round.status === 'claimed' && round.last_attempt_id === null) {
                await this.write(() => {
                    if (this.store.casRound(roundId, ['claimed'], 'aborted', { finished_at: this.now(), outcome: 'aborted' })) {
                        this.store.setQueueStatus(this.store.roundItems(roundId).map((q) => q.id), 'pending', this.now(), { roundId: null })
                    }
                })
            }
            return
        }
        const attemptId = randomUUID()
        const payload = this.roundPayload(round, attemptId)
        if (payload.items.length === 0) {
            await this.write(() => {
                this.store.casRound(roundId, ['claimed', 'sent'], 'aborted', { finished_at: this.now(), outcome: 'aborted' })
            })
            return
        }
        // Count the attempt before the RPC, so a crash after inject cannot make attempts lie low.
        await this.write(() => {
            this.store.casRound(roundId, [round.status], round.status, {
                attempts: round.attempts + 1,
                last_attempt_id: attemptId,
                lease_until: this.now() + this.opts.ackTimeoutMs,
            })
        })
        // A Claude session that did not start through spawn here (account switch, resume) gets its identity and rules with this
        // round, as its system prompt. One that has them hears of changes at their time (startUpdates.ts).
        const agent = this.agentOf(round.destination_line_id)
        // The same when its plugins changed since: what it was told then no longer holds.
        const key = this.pluginsOf(round.destination_line_id)?.key ?? ''
        // Each scheduled run has a scope, so a round, of its own (openInTx): never words of the user in it.
        const plugins = this.pluginsOf(round.destination_line_id, round.scope.startsWith('run:') ? 'schedule' : 'words')
        const { systemPrompt, note, sent } = await this.updates.forRound({ sessionId: round.session_id, lineId: round.destination_line_id, roundId, agent, key, again: round.attempts > 0 })
        const words = payload.items.at(-1)
        if (note && words) words.text += `${words.text.includes(BACKGROUND_MARK) ? '\n' : BACKGROUND_MARK}${note}`
        try {
            await this.executorFor(agent).inject(round.session_id as SessionId, payload, { ...(systemPrompt ? { systemPrompt } : {}), ...(plugins ? { plugins } : {}) })
            sent()
        } catch {
            return // stays claimed or sent; tick resends after the lease
        }
        await this.write((tx) => {
            if (this.store.casRound(roundId, ['claimed'], 'sent', { sent_at: this.now() })) tx.hook('round.send')
        })
    }

    /* ====================================================== CLI callbacks */

    /** roundAck from the CLI. Matches on round id, session and binding version. */
    async onRoundAck(sessionId: string, roundId: string, bindingVersion: number, state: 'received' | 'running' | 'done'): Promise<void> {
        if (state === 'done') {
            await this.onReady({ sessionId, roundId, bindingVersion, outcome: 'success', turnMessageId: '' })
            return
        }
        await this.write((tx) => {
            const now = this.now()
            const round = this.store.round(roundId)
            if (!round || round.session_id !== sessionId || round.binding_version !== bindingVersion) return
            tx.hook('round.ack')
            if (state === 'received') {
                // S2: received renews the lease (it does not clear it). If the CLI never starts the round (a
                // leftover of an earlier CLI process), tick resends the same roundId and the CLI's replay runs it.
                this.store.casRound(roundId, ['claimed', 'sent'], 'sent', { acked_at: now, lease_until: now + this.opts.ackTimeoutMs, sent_at: round.sent_at ?? now })
                return
            }
            if (this.store.casRound(roundId, ['claimed', 'sent'], 'running', { acked_at: now, lease_until: null, sent_at: round.sent_at ?? now })) {
                this.store.setQueueStatus(this.store.roundItems(roundId).map((q) => q.id), 'running', now)
            }
        })
    }

    /**
     * ready from the CLI at turn end. roundId null = a turn without a round (the user typed):
     * only the session became idle.
     */
    async onReady(e: { sessionId: string; roundId: string | null; bindingVersion: number; outcome: 'success' | 'failed' | 'aborted'; turnMessageId: string; executedTools?: boolean; /** Failed because no account has quota: when one has again (ms, null = not known). */ quota?: { resetsAt: number | null } }): Promise<void> {
        await this.write((tx) => {
            const line = this.store.lineBySession(e.sessionId)
            if (line) tx.add({ type: 'dispatch', lineId: line.id })
            if (!e.roundId) return
            const round = this.store.round(e.roundId)
            // Exact match only: a late ready for an older round never settles the next one (G-R1).
            if (!round || round.session_id !== e.sessionId || round.binding_version !== e.bindingVersion) return
            if (round.status === 'uncertain') {
                // The proof arrived late (the session came back): settle what was uncertain.
                const now = this.now()
                this.store.casRound(round.id, ['uncertain'], 'resolved', { outcome: e.outcome, finished_at: now, turn_message_id: e.turnMessageId || null })
                const items = this.store.roundItems(round.id).filter((q) => q.status === 'uncertain')
                // Aborted: back to pending only when the CLI says no tool ran (R2); else it stays uncertain.
                if (e.outcome === 'aborted') {
                    if (e.executedTools === false) this.store.setQueueStatus(items.map((q) => q.id), 'pending', now, { roundId: null })
                } else if (e.outcome === 'success') this.store.setQueueStatus(items.map((q) => q.id), 'completed', now)
                else {
                    // S10: uncertain → failed is not in the contract; the item ends canceled (failed) and the sender is told.
                    this.store.setQueueStatus(items.map((q) => q.id), 'canceled', now, { error: 'turn failed (late ready)' })
                    for (const q of items) this.noticeSenderInTx(tx, q, this.noticeText('failed', q.text, `Your message to line ${q.destination_line_id} failed in its session.`))
                }
                tx.hook('round.complete')
                return
            }
            if (round.status !== 'claimed' && round.status !== 'sent' && round.status !== 'running') return
            this.settleRoundInTx(tx, round, e.outcome, e.turnMessageId || null, e.executedTools, e.quota)
        })
    }

    private settleRoundInTx(tx: Tx, round: RoundRow, outcome: 'success' | 'failed' | 'aborted', turnMessageId: string | null, executedTools?: boolean, quota?: { resetsAt: number | null }): void {
        const now = this.now()
        const to = outcome === 'success' ? 'completed' : outcome === 'failed' ? 'failed' : 'aborted'
        if (!this.store.casRound(round.id, ['claimed', 'sent', 'running'], to, { outcome, finished_at: now, turn_message_id: turnMessageId, lease_until: null })) return
        tx.hook('round.complete')
        const all = this.store.roundItems(round.id)
        // 'failed' too: that is how the ledger of the CLI keeps a round that was broken off, when its ready got lost.
        const broken = outcome === 'success' ? [] : this.endBrokenInTx(tx, all)
        const over = outcome === 'success' ? [] : all.filter((q) => q.error === STOPPED), items = all.filter((q) => !over.includes(q) && !broken.includes(q))
        if (over.length) this.store.setQueueStatus(over.map((q) => q.id), 'canceled', now, { error: STOPPED })
        const dest = this.store.line(round.destination_line_id)!
        this.ev({ type: 'round_end', lineId: dest.id as never, data: { roundId: round.id, outcome, messageId: turnMessageId ?? '' } }, `round_end:${round.id}`)
        if (outcome === 'aborted') {
            // R2: an aborted round goes back to pending only when the CLI says no tool ran. Otherwise its tools
            // may have run: a new roundId would do the work again. The items go uncertain and the senders are told.
            // S1: only an explicit executedTools=false proves no tool ran. A ready without the
            // field is "don't know" — the CLI got the round, so even a round never acked running may have run.
            const ran = executedTools !== false
            if (!ran) {
                // Back to pending; the pause rules apply again.
                this.store.setQueueStatus(items.map((q) => q.id), 'pending', now, { roundId: null })
            } else {
                this.store.setQueueStatus(items.map((q) => q.id), 'uncertain', now, { error: 'aborted after it started' })
                for (const q of items) this.noticeSenderInTx(tx, q, this.noticeText('uncertain', q.text, `Your message to line ${q.destination_line_id} was stopped after it started; its tools may have run. Check, then send it again if needed.`))
            }
        } else if (outcome === 'failed' && quota) {
            // Not done, and not lost: the same words are sent again when an account has quota (quotaWait.ts).
            const until = quotaWaitUntil(quota.resetsAt, now)
            this.store.setQueueStatus(items.map((q) => q.id), 'pending', now, { roundId: null, error: quotaMark(until) })
            const when = quota.resetsAt === null ? '恢复时间不知道，每小时再试一次' : `${clockOf(until)} 恢复，到时自动接着做`
            for (const q of items) this.noticeSenderInTx(tx, q, `你发给 line/${q.destination_line_id} 的话还没做成：它的账号额度用完了，也没有别的账号可换。${when}，不用重发。那句话是：${q.text.replace(/\s+/g, ' ').trim().slice(0, 120)}`)
        } else if (outcome === 'failed') {
            this.store.setQueueStatus(items.map((q) => q.id), 'failed', now, { error: 'turn failed' })
            for (const q of items) this.noticeSenderInTx(tx, q, this.noticeText('failed', q.text, `Your message to line ${q.destination_line_id} failed in its session.`))
        } else {
            this.store.setQueueStatus(items.map((q) => q.id), 'completed', now, items.some((q) => quotaWaitOf(q.error) !== null || brokenByOf(q.error) !== null) ? { error: null } : {})
            for (const q of items) this.afterItemCompletedInTx(tx, q)
        }
        tx.add({ type: 'dispatch', lineId: round.destination_line_id })
    }

    /** Follow-ups when one item was processed: close a tell, auto-accept a result. */
    private afterItemCompletedInTx(tx: Tx, q: QueueRow): void {
        const work = this.store.line(q.work_line_id)
        if (!isActive(work)) return
        if ((work.kind === 'tell' || work.kind === 'run_light') && q.kind !== 'result' && q.kind !== 'notice') {
            // A tell is done when its message was processed. A run_light trigger too.
            this.closeInTx(tx, work, 'closed', 'processed')
            return
        }
        // A delivered line stays delivered until its upstream accepts, reworks or closes it (line_update);
        // idle delivered clones are archived by the monitor's patrol rule.
    }

    /**
     * Notices quote the markers of the message they are about: [failed:x], [uncertain:x], [timeout:x] for each
     * [m:x] in its text. People read the sentence; drills and rules read the markers.
     */
    private noticeText(what: 'failed' | 'uncertain' | 'timeout', original: string, sentence: string): string {
        const marks = this.marksOf(what, original)
        // The quote drops the [m:x] markers: a notice is about a message, it is not that message again.
        const head = original.replace(/\[m:[A-Za-z0-9_.-]+\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
        return `${marks ? `${marks} ` : ''}${sentence}${head ? ` Message: ${head}` : ''}`
    }

    private marksOf(what: 'failed' | 'uncertain' | 'timeout', original: string): string {
        return [...original.matchAll(/\[m:([A-Za-z0-9_.-]+)\]/g)].map((m) => `[${what}:${m[1]}]`).join(' ')
    }

    /** Tell the sender line something about its message. */
    private noticeSenderInTx(tx: Tx, q: QueueRow, text: string): void {
        if (!q.sender_line_id || q.kind === 'notice') return
        const sender = this.store.line(q.sender_line_id)
        if (!isActive(sender) || !LINE_KIND_REGISTRY[sender.kind].holdsSession) return
        const commandId = this.systemCommand('post', `notice:${q.id}:${text.length}`)
        try {
            this.enqueueInTx(tx, {
                commandId,
                work: sender,
                destination: sender,
                control: sender,
                sender: null,
                kind: 'notice',
                text,
                thread: q.thread,
                scope: `private:${sender.id}`,
                replyTarget: null,
                senderLabel: 'Matemind',
            })
        } catch (error) {
            if (!(error instanceof LineRefusal) && !String(error).includes('UNIQUE')) throw error
        }
    }

    /** Display name of a queue item's sender, for the CLI. */
    private senderLabel(q: QueueRow): { from?: string } {
        if (q.kind === 'notice') return { from: 'Matemind' }
        if (!q.sender_line_id) return {}
        const sender = this.store.line(q.sender_line_id)
        const spec = this.store.spec(q.sender_line_id)
        if (!sender) return {}
        const who = spec?.employee_id ? `employee/${spec.employee_id}` : sender.kind
        return { from: spec?.title ? `${spec.title} (${who}, line/${sender.id})` : `${who} (line/${sender.id})` }
    }

    /** A delivery whose upstream is the user goes to the inbox (D3). */
    private toInboxInTx(line: LineRow, deliveryId: string, text: string, reportId: string | null): void {
        const spec = this.store.spec(line.id)
        this.kernel.inbox.put({
            kind: 'delivery',
            // A main line has no title: what it says is the title (it read 「main delivered」 in the inbox).
            title: spec?.title ?? (safeLine(text.trim().split('\n')[0] ?? '', 60) || `${line.kind} delivered`),
            lineId: line.id as never,
            employeeId: spec?.employee_id ?? null,
            dedupeKey: `delivery:${deliveryId}`,
            payload: { deliveryId, reportId, excerpt: text.slice(0, 280) },
        } as never)
    }

    /** The hand-in of a scheduled run: which card it gets, if any, is in runReports.ts. */
    private runToInboxInTx(line: LineRow, run: RunOf, deliveryId: string, input: DeliverInput): void {
        const key = runCardKey(run, line.id, input.text, input.status ?? 'ok')
        // It said 「要用户处理」 a moment ago and hands in once more: that still waits for the user.
        if (!key || (!needsUser(input.text) && isCalling(this.db, run, line.id))) return
        this.kernel.inbox.settle?.(key)
        // A run in the main dialogue of an employee is over with its round, and its card would go with it: that one opens the report or the dialogue.
        const opens = LINE_KIND_REGISTRY[line.kind].light ? (input.reportId ? null : line.parent_id) : line.id
        this.kernel.inbox.put({
            kind: 'delivery', title: run.name, lineId: opens as never, employeeId: this.store.spec(line.id)?.employee_id ?? this.ownerOf(line.id), dedupeKey: key,
            payload: { deliveryId, reportId: input.reportId ?? null, excerpt: input.text.slice(0, 280) },
        } as never)
    }

    /* ============================================================ deliver */

    async deliver(actor: Actor, input: DeliverInput): Promise<{ deliveryId: string; late?: boolean; replayed?: boolean }> {
        return this.write((tx) =>
            this.command(tx, actor, 'deliver', input.requestId, input, (commandId) => this.deliverInTx(tx, actor, input, commandId)),
        )
    }

    private deliverInTx(tx: Tx, actor: Actor, input: DeliverInput, commandId: string): { deliveryId: string; late?: boolean } {
        const now = this.now()
        const callerLine = this.callerLine(actor)
        if (!callerLine) refuse('forbidden', 'Only a line delivers.')

        if (input.answerTo) return this.answerInTx(tx, actor, callerLine, input, commandId)
        if (input.informOnly) {
            const id = newId('dl', now)
            this.store.insertDelivery({
                id, namespace: callerLine.namespace, command_id: commandId, line_id: callerLine.id, to_line_id: null,
                kind: input.kind ?? 'report', status: input.status ?? 'ok', verdict: null, text: input.text,
                report_id: input.reportId ?? null, links: JSON.stringify(input.links ?? []), memories: '[]',
                from_session_id: actor.kind === 'line' ? actor.sessionId : null,
                from_binding_version: actor.kind === 'line' ? actor.bindingVersion : null,
                source_ref: null, queue_id: null, late: 0, acceptance: 'n/a', created_at: now, decided_at: null,
            })
            this.ev({ type: 'delivered', lineId: callerLine.id as never, data: { deliveryId: id, kind: input.kind ?? 'report', toLineId: null, late: false } })
            tx.hook('delivery.write')
        this.kernel.outbox.enqueue('memory.ingest', { sourceRef: `delivery:${id}`, lineId: null })
            this.toInboxInTx(callerLine, id, input.text, input.reportId ?? null)
            return { deliveryId: id }
        }

        const target = this.store.line(input.lineId ?? callerLine.id)
        if (!isActive(target)) refuse('not_found', 'Line not found or closed.')
        // The hand-in tool on an ask is its answer (three of four models used it so): else the ask stays open and an item of 小哈 never gets it.
        if (target.kind === 'ask' && target.id !== callerLine.id) return this.answerInTx(tx, actor, callerLine, { ...input, answerTo: target.id }, commandId)
        if (target.id !== callerLine.id) {
            // A light line the caller works on (linked work) may be delivered by its assignee.
            const spec = this.store.spec(target.id)
            if (spec?.assignee_line_id !== callerLine.id) refuse('forbidden', 'You can only deliver your own line.')
        }
        if (!input.lineId) {
            // Several work lines in the active round: the caller must name one (§3 合批规则).
            const round = callerLine.current_session_id ? this.store.activeRoundForSession(callerLine.current_session_id) : null
            const works = round ? new Set(this.store.roundItems(round.id).map((q) => q.work_line_id).filter((w) => w !== callerLine.id)) : new Set<string>()
            const pendingLight = [...works].filter((w) => {
                const l = this.store.line(w)
                return isActive(l) && l.expected_delivery !== 'none' && this.store.spec(w)?.assignee_line_id === callerLine.id
            })
            if (pendingLight.length > 1) refuse('invalid_input', 'This round carries several asks.', `Name the line: ${pendingLight.join(', ')}`)
        }

        const parent = target.parent_id ? this.store.line(target.parent_id) : null
        // T10 (D3, C1): work the user handed over (upstream 'user') delivers to the user's inbox, even when it sits
        // under an employee's main line; only line-made work reports to its parent line.
        const toLine = target.upstream !== 'user' && isActive(parent) && LINE_KIND_REGISTRY[parent.kind].holdsSession ? parent : null
        const id = randomUUID()
        const kind = input.kind ?? (target.expected_delivery === 'report' ? 'report' : 'result')
        this.store.insertDelivery({
            id,
            namespace: target.namespace,
            command_id: commandId,
            line_id: target.id,
            to_line_id: toLine?.id ?? null,
            kind,
            status: input.status ?? 'ok',
            verdict: target.kind === 'review' ? input.verdict ?? null : null,
            text: input.text,
            report_id: input.reportId ?? null,
            links: JSON.stringify(input.links ?? []),
            memories: '[]',
            from_session_id: actor.kind === 'line' ? actor.sessionId : null,
            from_binding_version: actor.kind === 'line' ? actor.bindingVersion : null,
            source_ref: null,
            queue_id: null,
            late: 0,
            acceptance: LINE_KIND_REGISTRY[target.kind].resident ? 'n/a' : 'pending',
            created_at: now,
            decided_at: null,
        })
        this.ev({ type: 'delivered', lineId: target.id as never, data: { deliveryId: id, kind, toLineId: toLine?.id ?? null, late: false } })
        tx.hook('delivery.write')
        this.kernel.outbox.enqueue('memory.ingest', { sourceRef: `delivery:${id}`, lineId: null })
        const older = this.store.spec(target.id)?.final_delivery_id
        const run = target.upstream === 'schedule' ? runOf(this.db, target.id) : null
        // Without an employee above it a run always handed in to the user.
        if (run && !(asBefore(run) && !toLine)) this.runToInboxInTx(target, run, id, input)
        else if (!toLine) {
            // One card for one item: the newest hand-in.
            if (older) this.kernel.inbox.settle?.(`delivery:${older}`)
            this.toInboxInTx(target, id, input.text, input.reportId ?? null)
        }
        if (!LINE_KIND_REGISTRY[target.kind].resident && target.expected_delivery !== 'none') {
            this.store.setSpecField(target.id, 'final_delivery_id', id)
            this.transitionInTx(target, 'deliver')
        }
        if (toLine) {
            const label = this.store.spec(target.id)?.title ?? target.kind
            const queueId = this.enqueueInTx(tx, {
                commandId,
                work: this.store.line(target.id)!,
                destination: toLine,
                control: toLine,
                sender: callerLine,
                kind: 'result',
                text: input.text,
                thread: target.id,
                scope: `private:${toLine.id}`,
                replyTarget: null,
                senderLabel: label,
            })
            // The monitor's delivery_lost rule follows the delivery to this queue row.
            this.db.query('UPDATE deliveries SET queue_id = ? WHERE id = ?').run(queueId, id)
        }
        return { deliveryId: id }
    }

    /** send(kind=result, thread=<ask line>): only the ask's assignee may answer (G-R10). */
    private answerInTx(tx: Tx, actor: Actor, callerLine: LineRow, input: DeliverInput, commandId: string): { deliveryId: string; late?: boolean } {
        const now = this.now()
        const ask = this.store.line(input.answerTo!)
        if (!ask || ask.kind !== 'ask') refuse('not_found', `Ask ${input.answerTo} not found.`)
        const spec = this.store.spec(ask.id)!
        if (spec.assignee_line_id !== callerLine.id) refuse('forbidden', 'Only the line that was asked can answer.')
        if (!isActive(ask)) refuse('invalid_transition', 'This ask is already closed.', 'Send a tell to its sender instead.')
        const late = spec.timeout_notified_at !== null
        const asker = ask.parent_id ? this.store.line(ask.parent_id) : null
        const id = randomUUID()
        this.store.insertDelivery({
            id,
            namespace: ask.namespace,
            command_id: commandId,
            line_id: ask.id,
            to_line_id: isActive(asker) ? asker.id : null,
            kind: 'answer',
            status: input.status ?? 'ok',
            verdict: null,
            text: input.text,
            report_id: input.reportId ?? null,
            links: JSON.stringify(input.links ?? []),
            memories: '[]',
            from_session_id: actor.kind === 'line' ? actor.sessionId : null,
            from_binding_version: actor.kind === 'line' ? actor.bindingVersion : null,
            source_ref: null,
            queue_id: null,
            late: late ? 1 : 0,
            acceptance: 'n/a',
            created_at: now,
            decided_at: null,
        })
        this.store.setSpecField(ask.id, 'final_delivery_id', id)
        this.ev({ type: 'delivered', lineId: ask.id as never, data: { deliveryId: id, kind: 'answer', toLineId: isActive(asker) ? asker.id : null, late } })
        tx.hook('delivery.write')
        this.kernel.outbox.enqueue('memory.ingest', { sourceRef: `delivery:${id}`, lineId: null })
        if (!isActive(asker)) this.toInboxInTx(ask, id, input.text, input.reportId ?? null)
        if (isActive(asker) && LINE_KIND_REGISTRY[asker.kind].holdsSession) {
            const queueId = this.enqueueInTx(tx, {
                commandId,
                work: ask,
                destination: asker,
                control: asker,
                sender: callerLine,
                kind: 'result',
                text: late ? `[late] ${input.text}` : input.text,
                thread: ask.id,
                scope: `private:${asker.id}`,
                replyTarget: null,
                senderLabel: this.store.spec(callerLine.id)?.title ?? callerLine.kind,
            })
            this.db.query('UPDATE deliveries SET queue_id = ? WHERE id = ?').run(queueId, id)
        }
        // The asker is an item 小哈 answers at once: the answer is its hand-in, to the user.
        if (isActive(asker) && this.store.activeHoldsOn([asker.id]).some((h) => h.reason === QUICK_HOLD)) this.quickHandInTx(tx, asker, input.text, input.reportId ?? null, commandId, actor)
        // An ask answered on time (or late) closes. Its pending question rows are done.
        this.closeInTx(tx, ask, 'closed', 'answered')
        return { deliveryId: id, ...(late ? { late: true } : {}) }
    }

    /** 小哈's answer, handed in on the item it was asked for (QUICK_HOLD). The item is 已答; the hold stays until the user says more. */
    private quickHandInTx(tx: Tx, item: LineRow, text: string, reportId: string | null, commandId: string, actor: Actor): void {
        if (item.status !== 'opening' && item.status !== 'running' && item.status !== 'delivered') return
        const now = this.now(), id = randomUUID()
        // 小哈 only said it, and the system handed it in: the note about that is for employees, not for the user.
        if (text.startsWith(UNSAID_MARK)) text = text.slice(UNSAID_MARK.length).trim()
        this.store.insertDelivery({
            id, namespace: item.namespace, command_id: commandId, line_id: item.id, to_line_id: null, kind: 'result', status: 'ok', verdict: null,
            text, report_id: reportId, links: '[]', memories: '[]',
            from_session_id: actor.kind === 'line' ? actor.sessionId : null, from_binding_version: actor.kind === 'line' ? actor.bindingVersion : null,
            source_ref: `${QUICK_REF}${id}`, queue_id: null, late: 0, acceptance: 'pending', created_at: now, decided_at: null,
        })
        this.ev({ type: 'delivered', lineId: item.id as never, data: { deliveryId: id, kind: 'result', toLineId: null, late: false } })
        tx.hook('delivery.write')
        const older = this.store.spec(item.id)?.final_delivery_id
        if (older) this.kernel.inbox.settle?.(`delivery:${older}`)
        this.toInboxInTx(item, id, text, reportId)
        this.store.setSpecField(item.id, 'final_delivery_id', id)
        if (item.status !== 'delivered') this.transitionInTx(item, 'deliver')
        // Settled: the question and its answer would wait for a session nobody starts.
        this.store.setQueueStatus(this.store.pendingFor(item.id).map((q) => q.id), 'canceled', now, { error: QUICK_ANSWERED })
    }

    /**
     * An employee goes on with an item 小哈 answered. It never had a session, so there is no handoff: the question and the answer
     * come as they were, in front of the new words, in one round. New rows: a settled one never waits again (QUEUE_STATE_MACHINE).
     */
    private takeOverInTx(line: LineRow): void {
        const now = this.now(), old = this.db.query<QueueRow, [string, string]>('SELECT * FROM line_queue WHERE destination_line_id = ? AND error = ? ORDER BY created_at, rowid').all(line.id, QUICK_ANSWERED)
        if (!old.length) return
        for (const q of old) {
            const id = randomUUID()
            // Not through enqueueInTx: the user did not say it again, so memory must not read it again.
            this.store.insertQueue({ ...q, id, command_id: this.systemCommand('post', `asked:${q.id}`), status: 'pending', round_id: null, created_at: now, updated_at: now, completed_at: null, error: null })
            this.ev({ type: 'enqueued', lineId: line.id as never, data: { queueId: id, kind: q.kind, from: q.sender_line_id } })
        }
        this.store.setQueueStatus(old.map((q) => q.id), 'canceled', now, { error: 'the item was taken over' })
    }

    /* ============================================================= update */

    async update(actor: Actor, input: UpdateInput): Promise<Record<string, unknown> & { replayed?: boolean }> {
        const op = input.action === 'pause' ? 'pause' : input.action === 'resume' ? 'resume' : 'update'
        // rework is a follow-up to a delivered clone too: same limit as post and send (talk.ts checkFollowUp).
        if (input.action === 'rework') checkFollowUp(this.kernel, actor, { to: input.lineId, text: input.text ?? '', requestId: input.requestId })
        return this.write((tx) => this.command(tx, actor, op, input.requestId, input, () => this.updateInTx(tx, actor, input)))
    }

    private updateInTx(tx: Tx, actor: Actor, input: UpdateInput): Record<string, unknown> {
        const now = this.now()
        const callerLine = this.callerLine(actor)
        const target = this.store.line(input.lineId)
        if (!target) refuse('not_found', `Line ${input.lineId} not found.`)
        if (target.namespace !== this.kernel.namespace) refuse('forbidden', 'Line is in another namespace.')
        const parentCalling = !!callerLine && target.parent_id === callerLine.id
        switch (input.action) {
            case 'pause': {
                if (!this.canControl(actor, callerLine, target)) refuse('forbidden', 'You cannot pause this line.')
                if (!isActive(target)) refuse('invalid_transition', 'The line is closed.')
                const id = randomUUID()
                // 挂起 again: the new time takes the place of the old one, else the earlier of the two would start the work.
                if (input.reason === 'snooze') for (const h of this.store.activeHoldsOn([target.id])) if (h.reason === 'snooze') this.store.releaseHold(h.id, now)
                // Taken back to 「only written down」: the hold it got when it was handed over during the trial goes, or the unfreeze would start it.
                if ((input.reason === 'draft' || input.reason === 'migrated') && !LINE_KIND_REGISTRY[target.kind].resident) for (const h of this.store.activeHoldsOn([target.id])) if (h.reason === 'trial') this.store.releaseHold(h.id, now)
                this.store.insertHold({
                    id,
                    line_id: target.id,
                    reason: input.reason ?? 'paused',
                    by_actor: actorKey(actor),
                    force: input.force ? 1 : 0,
                    started_at: now,
                    until_at: input.until ?? null,
                    released_at: null,
                })
                this.ev({ type: 'line_paused', lineId: target.id as never, data: { holdId: id, reason: input.reason ?? 'paused', force: !!input.force } })
                tx.hook('pause.hold')
                if (input.force) {
                    // Stop only the active rounds in the subtree; their items go back to pending.
                    for (const l of this.store.subtree(target.id)) {
                        const r = this.store.activeRoundForDest(l.id)
                        if (r) tx.outbox({ topic: 'lines.abort', payload: { topic: 'lines.abort', agent: this.agentOf(l.id), sessionId: r.session_id, roundId: r.id, bindingVersion: r.binding_version } })
                    }
                }
                return { holdId: id }
            }
            case 'resume': {
                if (!this.canControl(actor, callerLine, target)) refuse('forbidden', 'You cannot resume this line.')
                // Trial freeze: nobody but the system (until_at expiry) releases a hold on a work line — not the
                // user (lineUpdate, itemAssign), not a session (MCP line_update), not a rule. It could start a real
                // session. The hold stays, so the page still shows why. Resident lines (main, key, chat) are released
                // by the unfreeze, so they pass.
                // T4: with the switch MATEMIND_TRIAL_FROZEN=1 on, resident lines are held too; only the drill executor passes.
                const drill = this.drillPlacement(JSON.parse(this.store.spec(target.id)?.placement || '{}') as { agent?: string })
                const frozenHere = this.frozenExempt(target.id) ? false : this.kernel.flags.trialFrozen ? !drill : !LINE_KIND_REGISTRY[target.kind].resident && this.instanceFrozen()
                if (actor.kind !== 'system' && frozenHere) {
                    refuse('paused', '试用冻结期，确认放开前不起会话', 'The instance is frozen for the trial; the line stays paused.')
                }
                const holds = input.holdId ? [this.store.hold(input.holdId)].filter((h) => h && h.released_at === null && h.line_id === target.id) : this.store.activeHoldsOn([target.id])
                if (holds.length === 0) return { released: false, deadlineShiftMs: 0 }
                for (const h of holds) this.store.releaseHold(h!.id, now)
                if (holds.some((h) => h!.reason === QUICK_HOLD)) this.takeOverInTx(target)
                const shift = this.shiftDeadlinesInTx(target.id, now)
                this.startDeferredSpawnsInTx(tx, target.id, now, actor.kind === 'user' && !!input.handedByUser)
                for (const h of holds) this.ev({ type: 'line_resumed', lineId: target.id as never, data: { holdId: h!.id, deadlineShiftMs: shift } })
                tx.hook('pause.release')
                for (const l of this.store.subtree(target.id)) if (LINE_KIND_REGISTRY[l.kind].holdsSession) tx.add({ type: 'dispatch', lineId: l.id })
                this.dispatchAssigneesInTx(tx, target.id)
                return { released: true, deadlineShiftMs: shift }
            }
            case 'close':
            case 'fail': {
                if (!this.canControl(actor, callerLine, target)) refuse('forbidden', 'You cannot close this line.')
                if (!isActive(target)) return { closed: false }
                const children = this.store.activeChildren(target.id).filter((c) => !LINE_KIND_REGISTRY[c.kind].light)
                if (input.action === 'close' && this.userSpeaks(actor, callerLine, target)) return { closed: false, userSpeaks: true }
                if (callerLine?.id === target.id && children.length > 0 && !input.force) {
                    refuse('invalid_transition', 'The line still has open child lines.', 'Close them first, or pass force to close them too.')
                }
                // Its opener hears of it from here. Not when an employee is removed: leave.ts tells who asked it something.
                const opener = actor.kind === 'user' && input.reason !== 'employee removed' ? this.openerOf(target) : null
                const below = opener ? this.store.subtree(target.id).filter((l) => l.id !== target.id && isActive(l) && !LINE_KIND_REGISTRY[l.kind].light).length : 0
                const ran = this.closeInTx(tx, target, input.action === 'fail' ? 'failed' : 'closed', input.reason ?? input.action, opener?.id)
                if (opener) this.tellClosedInTx(tx, opener, target, below, ran)
                return { closed: true }
            }
            case 'reopen': {
                // Only the user goes on with a finished item. running without a session: the next words of the user revive
                // it (tick 2c) through the usual gates, with the handoff of what was done. Not opening: that counts every
                // spawn of its whole life as a retry. Sub-lines, canceled queue items and holds stay as they are.
                if (actor.kind !== 'user') refuse('forbidden', 'Only the user reopens a closed line.')
                if (target.status !== 'closed' && target.status !== 'failed') return { reopened: false }
                const to = resolveLineTransition(target.kind, target.status, 'reopen')
                if (!to) refuse('invalid_transition', `A ${target.kind} line in ${target.status} cannot be reopened.`, target.status === 'failed' ? '它是没做成停下的，开不回来，新开一件' : '这种事项开不回来，新开一件')
                const above = target.parent_id ? this.store.line(target.parent_id) : null, main = target.parent_id && !isActive(above) ? this.mainOf(target.id) : null
                if (target.parent_id && !isActive(above) && !main) refuse('invalid_transition', 'Its parent line is closed, and its employee has no main line.', '接这件事的员工已经不在了，新开一件交给别人')
                if (!this.store.casReopen(target.id, target.status_version, to, now)) refuse('conflict', `Line ${target.id} changed while you acted.`, 'Read it again and retry.')
                // What it was a part of is over, and stays over. It goes on as a thing of its own under its employee: under the closed line no
                // list would show it, and patrol.orphan_line would close it again within minutes. The user asked for it, so it hands in to the user.
                if (main) this.hangUnderInTx(target, main, now)
                // Nor is a run the business of its schedule any more: it hands in to the user, a newer run does not take its card, and no
                // patrol for finished runs closes it (stale_run_line).
                if (main || target.kind === 'run') this.db.query("UPDATE work_lines SET upstream = 'user' WHERE id = ?").run(target.id)
                const parent = main ?? above
                for (const f of ['final_delivery_id', 'timeout_notified_at', 'revive_lease_until'] as const) this.store.setSpecField(target.id, f, null)
                if ((this.store.spec(target.id)?.deadline_at ?? Infinity) <= now) this.store.setSpecField(target.id, 'deadline_at', null)
                if (parent) this.store.addMember(randomUUID(), parent.id, target.id, 'worker', now)
                this.untellClosedInTx(target)
                this.ev({ type: 'line_status', lineId: target.id as never, data: { from: target.status, to, transition: 'reopen' } })
                return { reopened: true }
            }
            case 'accept':
            case 'rework': {
                if (!(parentCalling || actor.kind !== 'line')) refuse('forbidden', 'Only the parent line accepts or reworks a delivery.')
                if (target.status !== 'delivered') refuse('invalid_transition', `The line is ${target.status}, not delivered.`)
                const finalId = this.store.spec(target.id)?.final_delivery_id
                if (input.deliveryId && finalId && input.deliveryId !== finalId) refuse('conflict', 'A newer delivery replaced this one.', `Decide on delivery ${finalId}.`)
                if (finalId) this.store.setDeliveryAcceptance(finalId, input.action === 'accept' ? 'accepted' : 'rejected', now)
                // Taken, and it stays open for his words. After a day of nothing it is put away like any other (patrol.archive_idle_clone).
                if (input.action === 'accept' && this.userSpeaks(actor, callerLine, target)) return { status: target.status, userSpeaks: true }
                this.transitionInTx(target, input.action)
                if (input.action === 'accept') {
                    // S10: accept closes like any close — its active sub-lines close with it (closeInTx), then the
                    // accepted line's own side effects.
                    for (const k of this.store.children(target.id).filter(isActive)) this.closeInTx(tx, k, 'closed', 'parent accepted')
                    this.closeSideEffectsInTx(tx, [this.store.line(target.id)!], 'accepted')
                    return { status: 'closed' }
                }
                const commandId = this.systemCommand('post', `rework:${target.id}:${now}`)
                this.enqueueInTx(tx, {
                    commandId,
                    work: this.store.line(target.id)!,
                    destination: target,
                    control: target,
                    sender: callerLine,
                    kind: 'message',
                    text: input.text ?? 'Rework requested.',
                    thread: target.id,
                    scope: `private:${target.id}`,
                    replyTarget: null,
                    senderLabel: callerLine ? this.store.spec(callerLine.id)?.title ?? callerLine.kind : 'user',
                })
                return { status: 'running' }
            }
            case 'set': {
                if (!this.canControl(actor, callerLine, target)) refuse('forbidden', 'You cannot change this line.')
                const f = input.set ?? {}
                const sets: string[] = []
                const vals: (string | number | null)[] = []
                for (const [k, col] of [['title', 'title'], ['goal', 'goal'], ['acceptance', 'acceptance'], ['deadlineAt', 'deadline_at']] as const) {
                    if (f[k] !== undefined) {
                        sets.push(`${col} = ?`)
                        vals.push(f[k] as string | number | null)
                    }
                }
                if (sets.length) this.db.query(`UPDATE line_specs SET ${sets.join(', ')} WHERE line_id = ?`).run(...vals, target.id)
                if (f.model !== undefined || f.effort !== undefined) {
                    const { model, effort, renew: _r, ...own } = PlacementSchema.parse(JSON.parse(this.store.spec(target.id)?.placement || '{}'))
                    const next = { ...own, ...(f.model === undefined ? { model } : f.model ? { model: f.model } : {}), ...(f.effort === undefined ? { effort } : f.effort ? { effort: f.effort } : {}) }
                    // A session cannot change its model: the one it has ends before the next words, not in the middle of its work.
                    this.db.query('UPDATE line_specs SET placement = ? WHERE line_id = ?').run(JSON.stringify({ ...next, ...(target.current_session_id ? { renew: true } : {}) }), target.id)
                    if (f.model) this.assertAgentThere(this.effectivePlacement(target.id))
                }
                if (f.account !== undefined) {
                    const { account: _a, ...own } = PlacementSchema.parse(JSON.parse(this.store.spec(target.id)?.placement || '{}'))
                    this.db.query('UPDATE line_specs SET placement = ? WHERE line_id = ?').run(JSON.stringify({ ...own, ...(f.account ? { account: f.account } : {}) }), target.id)
                }
                if (Object.values(f).some((v) => v !== undefined)) this.ev({ type: 'line_edited', lineId: null, data: { lineId: target.id } })
                return { status: target.status }
            }
            case 'block':
            case 'unblock': {
                if (!this.canControl(actor, callerLine, target)) refuse('forbidden', 'You cannot change this line.')
                return { status: this.transitionInTx(target, input.action) }
            }
        }
    }

    /** The open main line of the employee who owns this line. */
    private mainOf(lineId: string): LineRow | null {
        const owner = this.ownerOf(lineId), id = owner ? this.store.slotLine(this.kernel.namespace, owner, 'main') : null, main = id ? this.store.line(id) : null
        return isActive(main) ? main : null
    }

    /** Moves a line with all that is under it: parent, root and depth. */
    private hangUnderInTx(line: LineRow, parent: LineRow, now: number): void {
        const shift = parent.depth + 1 - line.depth
        for (const l of this.store.subtree(line.id)) this.db.query('UPDATE work_lines SET root_id = ?, depth = depth + ?, updated_at = ? WHERE id = ?').run(parent.root_id, shift, now, l.id)
        this.db.query('UPDATE work_lines SET parent_id = ? WHERE id = ?').run(parent.id, line.id)
    }

    /** Lines that opened under a pause (or lost their spawn while paused) start their session now. */
    private startDeferredSpawnsInTx(tx: Tx, lineId: string, now: number, handedByUser = false): void {
        for (const l of this.store.subtree(lineId)) {
            if (l.status !== 'opening' || !LINE_KIND_REGISTRY[l.kind].holdsSession || this.isPaused(l.id, now)) continue
            const held = this.store.activeSpawn(l.id)
            if (held) {
                // A spawn a pause held before it started: send it again with a fresh lease.
                if (held.status === 'requested' && !held.session_id) {
                    if (this.spawnFrozen(l, PlacementSchema.parse(JSON.parse(this.store.spec(l.id)!.placement)))) continue // S3
                    this.store.renewSpawnLease(held.id, now + this.opts.spawnLeaseMs, now)
                    tx.outbox({ topic: 'lines.spawn', payload: { topic: 'lines.spawn', operationId: held.id } })
                }
                continue
            }
            // On demand: a line with nothing to do starts no session on resume (a trial-paused main line).
            if (this.store.pendingFor(l.id, 1).length === 0) continue
            if (!this.autoSpawnAllowed(l, undefined, handedByUser && l.id === lineId)) continue
            const spec = this.store.spec(l.id)!
            this.requestSpawnInTx(tx, l, PlacementSchema.parse(JSON.parse(spec.placement)), this.store.spawnAttempts(l.id) + 1)
        }
    }

    /**
     * itemAssign (T9): hand an item to an employee, in one transaction and as one idempotent command:
     * - the owner of the item and of its whole line tree (AD-35);
     * - the parent: a root item, or one under another employee's main line, moves under the new employee's
     *   main line (root and depth of the subtree follow);
     * - the placement: what the item inherited from its old parent is replaced by the new parent's (machine,
     *   directory, agent); what the item set itself stays;
     * - the pause: its draft hold (or the migrated hold of an item moved from v1) is released; while frozen a trial hold takes its place.
     * An item that already has (or had, or is starting) a session goes by a handoff: its active round is settled by
     * the one rule (T7), the old session is let go and archived, a starting spawn is abandoned, and a new session
     * is asked for under the new placement (pause, freeze and autospawn gates apply); it gets the handoff text.
     * What an employee sent out for its own work (upstream line, or a run of a schedule) stays where its result is waited for: only who does it changes.
     * keepHolds: only the owner changes, a held item stays held (its employee was removed; nobody said 「start」).
     */
    async assignItem(actor: Actor, input: { requestId: string; lineId: string; employeeId: string; mainLineId: string | null; keepHolds?: boolean; /** The words of the employee who hands it over: why, what is decided, what is open. */ note?: string }): Promise<Record<string, unknown> & { replayed?: boolean }> {
        const seen = await this.leftRoundEvidence(input.lineId, '')
        return this.write((tx) =>
            this.command(tx, actor, 'update', input.requestId, { action: 'assign', lineId: input.lineId, employeeId: input.employeeId }, () => {
                const line = this.store.line(input.lineId)
                if (!isActive(line)) refuse('not_found', `Line ${input.lineId} is not active.`)
                const spec = this.store.spec(line.id)!, from = spec.employee_id
                if (actor.kind === 'line') this.mayHandOver(actor, line, input)
                const handoff = spec.employee_id !== input.employeeId && (line.current_session_id !== null || !!this.store.activeSpawn(line.id))
                const now = this.now()
                const tree = this.store.subtree(line.id)
                const marks = tree.map(() => '?').join(',')
                this.db.query(`UPDATE line_specs SET employee_id = ? WHERE line_id IN (${marks})`).run(input.employeeId, ...tree.map((l) => l.id))
                const parent = line.parent_id ? this.store.line(line.parent_id) : null
                const main = input.mainLineId ? this.store.line(input.mainLineId) : null
                const waited = !input.keepHolds && !!parent && isActive(parent) && line.upstream !== 'user'
                if (main && main.id !== line.id && (!parent || parent.kind === 'main' || parent.kind === 'key') && parent?.id !== main.id) {
                    const oldInherited = parent ? this.parentPlacement(parent.id) : {}
                    const own = JSON.parse(spec.placement || '{}') as Record<string, unknown>
                    // What the item set itself: neither inherited from the old parent nor a schema default.
                    const defaults = PlacementSchema.parse({}) as Record<string, unknown>
                    const kept = Object.fromEntries(Object.entries(own).filter(([k, v]) => (oldInherited as Record<string, unknown>)[k] !== v && defaults[k] !== v))
                    const placement = JSON.stringify(PlacementSchema.parse({ ...this.parentPlacement(main.id), ...kept }))
                    for (const l of tree) if (this.store.spec(l.id)?.placement === spec.placement) this.db.query('UPDATE line_specs SET placement = ? WHERE line_id = ?').run(placement, l.id)
                    if (!waited) this.hangUnderInTx(line, main, now)
                }
                // The new owner's folder must be allowed (refused before anything changes: same transaction).
                if (LINE_KIND_REGISTRY[line.kind].holdsSession) this.assertWorkdirAllowed(line.id)
                if (handoff) this.handOverInTx(tx, line.id, seen, actor.kind === 'line')
                if (from !== input.employeeId) {
                    // Its open cards show who has it now.
                    const cards = this.db.query<{ id: string }, [string, string, string]>(`UPDATE inbox_items SET employee_id = ? WHERE namespace = ? AND status IN ('open','seen') AND line_id IN (SELECT value FROM json_each(?)) RETURNING id`).all(input.employeeId, line.namespace, JSON.stringify(tree.map((l) => l.id)))
                    for (const c of cards) tellInbox(this.kernel.events, c.id)
                    if (from && !input.keepHolds && this.store.maxBindingVersion(line.id) > 0) this.tellNewOwnerInTx(tx, this.store.line(line.id)!, from, input.employeeId, input.note, actor.kind === 'line')
                }
                // The user hands it over now: its draft hold goes in this same transaction (not while frozen). The same for one 小哈 has.
                if (!input.keepHolds && (!this.instanceFrozen() || this.frozenExempt(line.id))) {
                    for (const h of this.db
                        .query<{ id: string }, [string]>(`SELECT id FROM line_pause_holds WHERE line_id = ? AND reason IN ('draft', 'migrated', '${QUICK_HOLD}') AND released_at IS NULL`)
                        .all(line.id)) {
                        this.updateInTx(tx, actor, { requestId: `${input.requestId}:${h.id}`, lineId: line.id, action: 'resume', holdId: h.id, handedByUser: actor.kind === 'user' })
                    }
                } else if (!input.keepHolds && actor.kind === 'user') {
                    // Handed over while frozen: what holds it now is the trial, not 「only written down」. The unfreeze
                    // releases the trial hold and the item starts, also one moved from v1 with no message waiting.
                    const own = this.store.activeHoldsOn([line.id]).filter((h) => h.reason === 'draft' || h.reason === 'migrated')
                    if (own.length) {
                        this.holdForTrialInTx(tx, line.id, now)
                        for (const h of own) this.store.releaseHold(h.id, now)
                    }
                }
                return { lineId: line.id, employeeId: input.employeeId }
            }),
        )
    }

    /** An employee hands over only the item it is in, only once unless the user named who gets it, and only to somebody who can take it. */
    private mayHandOver(actor: Actor, line: LineRow, input: { employeeId: string; mainLineId: string | null; note?: string }): void {
        const caller = this.callerLine(actor), parent = line.parent_id ? this.store.line(line.parent_id) : null
        if (caller?.id !== line.id) refuse('forbidden', 'You can only hand over the item you are in.', 'If you work for that item, hand in with line_deliver and say whose it is. Its owner hands it over.')
        if (line.kind === 'main' || line.kind === 'key') refuse('invalid_transition', 'This is your own dialogue. It stays with you.', 'Give your colleague the piece of work: line_open kind=ask.')
        if (line.upstream !== 'user' || !['clone', 'task'].includes(line.kind) || (parent && parent.kind !== 'main')) refuse('invalid_transition', 'Only an item of the user can be handed over. The result of this one is waited for.', 'Hand in what you have with line_deliver and say whose it is.')
        if (this.store.spec(line.id)?.employee_id === input.employeeId) refuse('invalid_input', 'It is yours already.', 'Go on with it, or name another employee.')
        if (!input.note?.trim()) refuse('invalid_input', 'note is needed.', 'Say why it is theirs, what the user decided, and what is open. The user reads it.')
        if (handedAt(this.db, line.id) !== null && !userNamed(this.db, line.id, input.employeeId)) refuse('conflict', 'This item changed hands before. Now the user says who has it.', 'Ask with ask_user who shall have it: one option for each employee, with the name. When the user picked one, call hand_over again for that one. Until then it is yours.')
        if (this.db.query("SELECT 1 FROM employee_roles WHERE namespace = ? AND employee_id = ? AND position = 'overseer'").get(line.namespace, input.employeeId)) refuse('invalid_input', '小哈 takes no items.', 'Pick another employee, or keep it.')
        const main = input.mainLineId ? this.store.line(input.mainLineId) : null
        if (!isActive(main) || this.isPaused(main.id)) refuse('conflict', 'That employee is not there or is paused.', 'Pick another employee, or tell the user.')
    }

    /**
     * The first words the new owner gets, so that it starts at once and tells the user. The page shows them as the place where the
     * item changed hands. In the queue like any other words, so they wait out a pause and a machine that is away.
     */
    private tellNewOwnerInTx(tx: Tx, line: LineRow, from: string, to: string, note: string | undefined, byEmployee: boolean): void {
        const own = this.db.query<{ n: number }, [string, string]>(`SELECT COUNT(*) AS n FROM work_lines w JOIN line_specs s ON s.line_id = w.id JOIN line_specs o ON o.line_id = s.assignee_line_id WHERE w.parent_id = ? AND w.kind = 'ask' AND w.status IN ('opening','running','blocked') AND o.employee_id = ?`).get(line.id, to)!.n
        const hadIt = handedAt(this.db, line.id, to) !== null
        this.enqueueInTx(tx, {
            commandId: this.systemCommand('post', `handed:${line.id}:${randomUUID()}`), work: line, destination: line, control: line, sender: null, kind: 'notice', thread: null, scope: `private:${line.id}`, replyTarget: null,
            text: [`${HANDED_MARK} employee/${from} -> employee/${to} by=${byEmployee ? 'employee' : 'user'}`,
                // A line across the words would end them early for the page.
                (note ?? '').replace(/^\s*-{3,}\s*$/gm, '').trim(), '---',
                hadIt ? '用户把这件事换回给你，你接着做，直接和用户说。先看交接，里面有你不在时发生的事；用 get 看这条线，里面有用户定过的事和报告。别人可能做到一半，先核对再接着做。'
                    : '这件事现在归你，原来的员工退出了，以后你直接和用户说。先看交接；用 get 看这条线，里面有用户定过的事和报告。上一位可能做到一半，先核对再接着做。',
                ...(line.upstream === 'user' ? [] : ['这件事的结果有人在等，做完用 line_deliver 交付。']),
                ...(own ? [`还没答复的 ask 里有 ${own} 条问的是你自己：答案会送到这里，不用再问。`] : []),
                '这一轮先告诉用户：你接手了，下一步做什么。'].filter(Boolean).join('\n'),
        })
    }

    /** T9: an item that had a session moves to another employee: settle, let the old session go, ask for a new one. */
    private handOverInTx(tx: Tx, lineId: string, seen: { round: RoundRow; state: RoundLedgerState | null } | null, ownWish = false): void {
        const now = this.now()
        // The employee asked for this in its own round: that round did what it had to, it was not broken off.
        const own = ownWish ? this.store.activeRoundForDest(lineId) : null
        if (own) this.settleRoundInTx(tx, own, 'success', null)
        this.settleLeftInTx(tx, lineId, '', seen, 'the item was handed to another employee')
        const line = this.store.line(lineId)!
        const old = line.current_session_id
        if (old) {
            this.store.unbind(lineId, now)
            this.db.query('UPDATE work_lines SET current_session_id = NULL, updated_at = ? WHERE id = ? AND current_session_id = ?').run(now, lineId, old)
            this.ev({ type: 'line_status', lineId: lineId as never, data: { from: line.status, to: line.status, transition: 'session_gone', reason: 'reassigned', sessionId: old } })
            // Its own wish: the answer of the tool still has to reach it. A process that ends now would be cut off in its words.
            tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(lineId), sessionId: old } }, ownWish ? LAST_WORDS_MS : 0)
        }
        const op = this.store.activeSpawn(lineId)
        if (op && this.store.casSpawn(op.id, ['requested', 'started'], 'abandoned', now, { error: 'the item was handed to another employee' })) {
            this.ev({ type: 'spawn', lineId: lineId as never, data: { operationId: op.id, status: 'abandoned', machineId: op.machine_id } })
        }
        const fresh = this.store.line(lineId)!
        if (!LINE_KIND_REGISTRY[fresh.kind].holdsSession || this.isPaused(lineId, now) || !this.autoSpawnAllowed(fresh, undefined, true)) return
        const placement = PlacementSchema.parse(JSON.parse(this.store.spec(lineId)!.placement))
        if (this.spawnFrozen(fresh, placement)) return
        this.requestSpawnInTx(tx, fresh, placement, this.store.spawnAttempts(lineId) + 1)
    }

    /** Light lines whose assignee is outside the subtree still need a dispatch on resume. */
    private dispatchAssigneesInTx(tx: Tx, lineId: string): void {
        for (const l of this.store.subtree(lineId)) {
            const a = this.store.spec(l.id)?.assignee_line_id
            if (a) tx.add({ type: 'dispatch', lineId: a })
        }
    }

    /**
     * Shift deadlines in the subtree by the pause window that just ended (union of overlapping holds,
     * once). Holds released while another hold still covered the line shift nothing.
     */
    private shiftDeadlinesInTx(lineId: string, now: number): number {
        let total = 0
        for (const l of this.store.subtree(lineId)) {
            if (this.isPaused(l.id, now)) continue
            const spec = this.store.spec(l.id)
            if (!spec?.deadline_at || spec.timeout_notified_at !== null) continue
            const chain = this.store.ancestry(l.id).map((x) => x.id)
            const holds = this.store.holdsOn(chain).filter((h) => h.released_at !== null && h.released_at <= now)
            // Merge intervals and take the last window, which ends now.
            const intervals = holds.map((h) => [h.started_at, h.released_at!] as const).sort((a, b) => a[0] - b[0])
            let start = -1
            let end = -1
            for (const [s, e] of intervals) {
                if (s > end) {
                    start = s
                    end = e
                } else end = Math.max(end, e)
            }
            if (end !== now || start < 0) continue
            const shift = end - Math.max(start, l.created_at)
            if (shift <= 0) continue
            this.store.setSpecField(l.id, 'deadline_at', spec.deadline_at + shift)
            total = Math.max(total, shift)
        }
        return total
    }

    /* ============================================================== close */

    /**
     * The user said something here, or in a thing under it, that has no answer yet. Only they end it then: a colleague
     * must not close a thing over words nobody has read. A line that ends itself has read the words of its own round.
     */
    private userSpeaks(actor: Actor, caller: LineRow | null, line: LineRow): boolean {
        if (actor.kind === 'user') return false
        return this.store.subtree(line.id).filter(isActive).some((l) => this.store.userWords([l.id], l.id === caller?.id ? ['pending'] : ['pending', 'enqueued', 'running']).some((q) => q.error !== STOPPED))
    }

    /** Close a line and every active descendant (downstream closes with upstream). */
    /** told: the line that hears of it in one notice of its own. Back: its messages that were being worked on. */
    private closeInTx(tx: Tx, line: LineRow, to: 'closed' | 'failed', reason: string, told?: string): QueueRow[] {
        const subtree = this.store.subtree(line.id).filter(isActive)
        // Close children first so no child outlives its parent even on a CAS conflict.
        for (const l of [...subtree].reverse()) {
            const fresh = this.store.line(l.id)!
            const t: LineTransition = l.id === line.id && to === 'failed' ? 'fail' : 'close'
            const next = resolveLineTransition(fresh.kind, fresh.status, t)
            if (next && next !== fresh.status) {
                this.store.casStatus(fresh.id, fresh.status_version, next, this.now())
                this.ev({ type: 'line_status', lineId: fresh.id as never, data: { from: fresh.status, to: next, transition: t } })
            }
        }
        return this.closeSideEffectsInTx(tx, subtree.map((l) => this.store.line(l.id)!), reason, told)
    }

    /** Who opened a thing the user closes: a line that is still open. Not the user themselves, nor one that closed with it. */
    private openerOf(line: LineRow): LineRow | null {
        if (line.upstream !== 'line' || !line.parent_id || !['clone', 'task', 'subtask', 'ask'].includes(line.kind)) return null
        const opener = this.store.line(line.parent_id)
        return isActive(opener) && LINE_KIND_REGISTRY[opener.kind].holdsSession ? opener : null
    }

    /** One notice for all the user closes in a row (closeNotice.ts). An opener that sleeps wakes for it, as for any notice; a closed one never gets it. */
    private tellClosedInTx(tx: Tx, opener: LineRow, line: LineRow, below: number, ran: QueueRow[]): void {
        const spec = this.store.spec(line.id), marks = ran.map((q) => this.marksOf('uncertain', q.text)).filter(Boolean).join(' ')
        const closed = { lineId: line.id, title: spec?.title || spec?.brief || '', below, ran: ran.length > 0 }
        const open = this.store.pendingFor(opener.id).find(isCloseNotice)
        if (open) {
            this.db.query(`UPDATE line_queue SET text = ?, updated_at = ? WHERE id = ? AND status = 'pending'`).run(`[Matemind] ${withClosed(open.text, closed, marks)}`, this.now(), open.id)
            return
        }
        this.enqueueInTx(tx, {
            commandId: this.systemCommand('post', `closed:${line.id}:${line.status_version}:${this.now()}`),
            work: opener, destination: opener, control: opener, sender: null, kind: 'notice',
            text: withClosed(null, closed, marks), thread: line.id, scope: `private:${opener.id}`, replyTarget: null, senderLabel: 'Matemind',
        })
    }

    /** Closed and brought back before the notice went out. */
    private untellClosedInTx(line: LineRow): void {
        const open = line.parent_id ? this.store.pendingFor(line.parent_id).find(isCloseNotice) : undefined
        if (!open || !open.text.includes(line.id)) return
        const text = withoutClosed(open.text, line.id)
        if (text) this.db.query(`UPDATE line_queue SET text = ?, updated_at = ? WHERE id = ? AND status = 'pending'`).run(`[Matemind] ${text}`, this.now(), open.id)
        else this.store.setQueueStatus([open.id], 'canceled', this.now(), { error: 'brought back' })
    }

    /** Who does this, for a notice to `reader`. */
    private closer(reader: string | null): string {
        if (this.eventActor === 'user') return '用户'
        const id = this.eventActor.startsWith('line:') ? this.eventActor.slice(5) : null
        if (!id) return '系统'
        if (id === reader) return '你'
        const spec = this.store.spec(id)
        return `${spec?.title ? `「${titleOf(spec.title)}」` : '同事'}（${spec?.employee_id ? `employee/${spec.employee_id}, ` : ''}line/${id}）`
    }

    /**
     * The sender closes the line itself, and this very message was handed in to it already (a hand-in to the sender made after the message
     * was sent): nothing is half done, so the notice and the round it wakes are empty. A message sent after
     * the hand-in, such as a rework, has no hand-in of its own yet, so it is told as before. Closed by the user or by another line: told.
     */
    private closedByAfterHandIn(q: QueueRow, lineId: string): boolean {
        if (!q.sender_line_id || this.eventActor !== `line:${q.sender_line_id}`) return false
        return !!this.db.query(`SELECT 1 FROM deliveries WHERE line_id = ? AND to_line_id = ? AND created_at >= ? LIMIT 1`).get(lineId, q.sender_line_id, q.created_at)
    }

    /** After lines reached a terminal state: release slots and bindings, cancel queue rows, stop sessions. */
    private closeSideEffectsInTx(tx: Tx, lines: LineRow[], reason: string, told?: string): QueueRow[] {
        const now = this.now(), ranOfTold: QueueRow[] = []
        const ids = lines.map((l) => l.id)
        // Its hand-ins and alerts go with it. A patrol that
        // tidies up a finished run keeps the alert about that run: nobody may have seen it yet.
        this.kernel.inbox.settleLines?.(ids, { keepRuns: this.eventActor !== 'user' && !this.eventActor.startsWith('line:') })
        for (const l of lines) {
            this.store.releaseSlot(l.id)
            // An item 小哈 answered is over: its wait goes with it (two closed items kept theirs).
            for (const h of this.store.activeHoldsOn([l.id])) if (h.reason === QUICK_HOLD) this.store.releaseHold(h.id, now)
            const active = this.store.activeSpawn(l.id)
            if (active) this.store.casSpawn(active.id, ['requested', 'started'], 'abandoned', now)
            const round = this.store.activeRoundForDest(l.id)
            if (round) {
                this.store.casRound(round.id, ['claimed', 'sent', 'running'], 'aborted', { outcome: 'aborted', finished_at: now })
                // T12: running → canceled is not in QUEUE_STATE_MACHINE (it threw and rolled the close back). An item
                // that was running may have run its tools: uncertain, the sender hears; the rest is canceled.
                const items = this.store.roundItems(round.id)
                const ran = items.filter((q) => q.status === 'running')
                this.store.setQueueStatus(items.filter((q) => q.status !== 'running').map((q) => q.id), 'canceled', now, { error: reason })
                this.store.setQueueStatus(ran.map((q) => q.id), 'uncertain', now, { error: `${reason} (it was running)` })
                for (const q of ran) {
                    if (told && q.sender_line_id === told) ranOfTold.push(q)
                    else if (this.closedByAfterHandIn(q, l.id)) continue
                    else this.noticeSenderInTx(tx, q, this.noticeText('uncertain', q.text, `${this.closer(q.sender_line_id)}关了《${titleOf(this.store.spec(l.id)?.title)}》（line/${l.id}）。你发去的这条当时正在做，可能做了一半。`))
                }
                tx.outbox({ topic: 'lines.abort', payload: { topic: 'lines.abort', agent: this.agentOf(l.id), sessionId: round.session_id, roundId: round.id, bindingVersion: round.binding_version } })
            }
            if (l.current_session_id && LINE_KIND_REGISTRY[l.kind].holdsSession) {
                this.store.unbind(l.id, now)
                tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(l.id), sessionId: l.current_session_id } })
            }
            // The light line's assignee may now take its next round.
            const a = this.store.spec(l.id)?.assignee_line_id
            if (a) tx.add({ type: 'dispatch', lineId: a })
            if (l.parent_id) this.store.removeMember(l.parent_id, l.id, now)
        }
        const open = this.store.openQueueTouching(ids)
        // Results flowing up to a live parent stay; everything governed by or bound for a closed line is canceled.
        const cancel = open.filter((q) => ids.includes(q.control_line_id) || ids.includes(q.destination_line_id))
        const pendingOnly = cancel.filter((q) => q.status === 'pending')
        this.store.setQueueStatus(pendingOnly.map((q) => q.id), 'canceled', now, { error: reason })
        return ranOfTold
    }

    /* ====================================================== session events */

    /**
     * A line's session was replaced (account switch, compaction, resume under a new id).
     * Rebind the line and decide the fate of the active round by evidence (恢复决策表).
     */
    async onSessionReplaced(from: string, to: string, reason: 'account' | 'compact' | 'resume', meta: { refusedRoundId?: string; executedTools?: boolean } = {}): Promise<void> {
        // S4: the evidence is read outside the transaction; if a new round was claimed on the old session in
        // the meantime, read again — no round is left on a session that is being archived.
        for (let pass = 0; pass < 5; pass++) {
            if ((await this.replaceOnce(from, to, reason, meta)) !== 'again') return
        }
        console.warn(`[lines] session ${from} kept getting new rounds during its replacement`)
    }

    private async replaceOnce(from: string, to: string, reason: 'account' | 'compact' | 'resume', meta: { refusedRoundId?: string; executedTools?: boolean }): Promise<'done' | 'again'> {
        // Evidence first (outside the transaction): what does the old session's ledger say about its round?
        const before = this.store.activeRoundForSession(from)
        // Same CLI process (compaction): the round moves. An account switch or a resume starts a new CLI process (a
        // new session id): T7, the round left on the old session is settled like any other (settleLeftRoundInTx).
        const move = !!before && reason === 'compact'
        const refused = !!before && meta.refusedRoundId === before.id
        const state = before && !move && !refused && before.last_attempt_id !== null ? await this.askLedger(before) : null
        return this.write((tx): 'done' | 'again' => {
            const line = this.store.lineBySession(from)
            if (!line) {
                // The line already moved on (another session took it): the new session must not live beside it.
                const was = this.db.query<{ line_id: string }, [string]>('SELECT line_id FROM line_bindings WHERE session_id = ? ORDER BY bound_at DESC LIMIT 1').get(from)
                if (was && from !== to && !this.store.lineBySession(to)) tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(was.line_id), sessionId: to } })
                return 'done'
            }
            const round = this.store.activeRoundForSession(from)
            if (round && round.id !== before?.id) return 'again' // a round came in meanwhile: decide on fresh evidence
            if (round && before && this.roundMoved(before, round)) return 'again' // T1: it changed while the ledger was read
            if (round && move) {
                // Same CLI process continues: the round moves to the new session id. It keeps the binding
                // version it was injected with, because that is what the CLI echoes in ready.
                this.store.casRound(round.id, [round.status], round.status, { session_id: to })
            } else if (round && refused) {
                // T1: the CLI refused this round; only a refusal that says no tool ran is a retry.
                if (meta.executedTools === false) this.backToPendingInTx(tx, round)
                else this.markUncertainInTx(tx, round, 'session replaced while running')
            } else if (round) {
                this.settleLeftRoundInTx(tx, round, state, { ranNothing: meta.executedTools === false, why: 'session replaced while running' })
            }
            this.bindInTx(tx, line, to, reason)
            if (from !== to) tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(line.id), sessionId: from } })
            return 'done'
        })
    }

    /**
     * T7: the one rule for a round left on a session the line is leaving (session gone, account switch, revive,
     * a reconnect that binds another session, a send to a session that is no longer the binding).
     * - ledger done / failed → settled so;
     * - never sent, or not started and the ledger proves it never arrived (unknown within its retention), or it
     *   only got 'received' and nothing ran (ranNothing) → back to pending for the new session;
     * - anything else (ledger not asked = null, running, received, started) → uncertain, the senders hear.
     */
    private settleLeftRoundInTx(tx: Tx, round: RoundRow, state: RoundLedgerState | null, o: { ranNothing?: boolean; why: string }): void {
        const started = round.status === 'running' || round.acked_at !== null
        const neverSent = round.last_attempt_id === null
        const notThere = !started && ((state === 'unknown' && !this.beyondLedger(round)) || (state === 'received' && !!o.ranNothing))
        if (state === 'done') this.settleRoundInTx(tx, round, 'success', null)
        else if (state === 'failed') this.settleRoundInTx(tx, round, 'failed', null)
        else if (neverSent || notThere) this.backToPendingInTx(tx, round)
        else this.markUncertainInTx(tx, round, o.why)
    }

    private backToPendingInTx(tx: Tx, round: RoundRow): void {
        if (this.endStoppedInTx(tx, round.id)) return
        const now = this.now()
        if (!this.store.casRound(round.id, ['claimed', 'sent', 'running'], 'aborted', { outcome: 'aborted', finished_at: now })) return
        this.store.setQueueStatus(this.store.roundItems(round.id).map((q) => q.id), 'pending', now, { roundId: null })
        tx.add({ type: 'dispatch', lineId: round.destination_line_id })
    }

    /** The active round of a line that sits on another session than `sessionId`, with its ledger answer (read outside a transaction). */
    private async leftRoundEvidence(lineId: string, sessionId: string): Promise<{ round: RoundRow; state: RoundLedgerState | null } | null> {
        const round = this.store.activeRoundForDest(lineId)
        if (!round || round.session_id === sessionId) return null
        return { round, state: round.last_attempt_id !== null ? await this.askLedger(round) : null }
    }

    /** In the transaction: settle the line's round left on another session; the evidence counts only if the round did not move since. */
    private settleLeftInTx(tx: Tx, lineId: string, sessionId: string, seen: { round: RoundRow; state: RoundLedgerState | null } | null, why: string): void {
        const cur = this.store.activeRoundForDest(lineId)
        if (!cur || cur.session_id === sessionId) return
        const state = seen && seen.round.id === cur.id && !this.roundMoved(seen.round, cur) ? seen.state : null
        this.settleLeftRoundInTx(tx, cur, state, { why })
    }

    /** T7: a round whose session is no longer the line's binding is never sent; it is settled by the one rule. */
    private async settleLeftRound(roundId: string): Promise<void> {
        const r = this.store.round(roundId)
        if (!r) return
        const state = r.last_attempt_id !== null ? await this.askLedger(r) : null
        await this.write((tx) => {
            const cur = this.store.round(roundId)
            if (!cur || !['claimed', 'sent', 'running'].includes(cur.status) || this.roundMoved(r, cur)) return
            const line = this.store.line(cur.destination_line_id)
            if (line?.current_session_id === cur.session_id) return
            this.settleLeftRoundInTx(tx, cur, state, { why: 'its session is no longer the line binding' })
        })
    }

    private markUncertainInTx(tx: Tx, round: RoundRow, why: string): void {
        if (this.endStoppedInTx(tx, round.id)) return
        const now = this.now()
        if (!this.store.casRound(round.id, ['claimed', 'sent', 'running'], 'uncertain', { finished_at: now, lease_until: null })) return
        const items = this.store.roundItems(round.id)
        this.store.setQueueStatus(items.map((q) => q.id), 'uncertain', now, { error: why })
        const dest = this.store.line(round.destination_line_id)!
        this.ev({ type: 'round_uncertain', lineId: dest.id as never, data: { roundId: round.id, attempts: round.attempts } })
        for (const q of items) this.noticeSenderInTx(tx, q, this.noticeText('uncertain', q.text, `Not sure your message to line ${q.destination_line_id} was done (${why}). Check, then send it again if needed.`))
        tx.add({ type: 'dispatch', lineId: round.destination_line_id })
    }

    /** Settle an uncertain round by hand or by rule: done, retry, or drop. */
    async resolveUncertain(roundId: string, decision: 'done' | 'retry' | 'drop'): Promise<void> {
        await this.write((tx) => {
            const round = this.store.round(roundId)
            if (!round) return
            // S9: the uncertain items of the round, whatever the round's own state (uncertain, aborted, resolved).
            const items = this.store.roundItems(roundId).filter((q) => q.status === 'uncertain')
            this.resolveItemsInTx(tx, items, decision)
        })
    }

    /** S9: settle one uncertain queue item (lineUpdate op=resolve). done → completed, retry → pending, drop → canceled. */
    async resolveQueueItem(queueId: string, decision: 'done' | 'retry' | 'drop'): Promise<'resolved' | 'noop'> {
        return this.write((tx) => {
            const q = this.store.queueItem(queueId)
            if (!q || q.status !== 'uncertain') return 'noop'
            this.resolveItemsInTx(tx, [q], decision)
            return 'resolved'
        })
    }

    /**
     * T5: lineUpdate op=resolve as a command — line_commands makes the requestId idempotent (a repeat returns the
     * stored result and does nothing; another decision under the same requestId is idempotency_conflict). The item
     * must be on the line (404) and uncertain (else invalid_transition). Starts no session itself.
     */
    async resolveItem(actor: Actor, input: { requestId: string; lineId: string; queueId: string; decision: string }): Promise<{ queueId: string; status: string } & { replayed?: boolean }> {
        if (!['done', 'retry', 'drop'].includes(input.decision)) refuse('invalid_input', `Unknown decision ${input.decision}; use done, retry or drop.`)
        const decision = input.decision as 'done' | 'retry' | 'drop'
        return this.write((tx) =>
            this.command(tx, actor, 'update', input.requestId, { action: 'resolve', lineId: input.lineId, queueId: input.queueId, decision }, () => {
                const q = this.store.queueItem(input.queueId)
                if (!q || (q.destination_line_id !== input.lineId && q.work_line_id !== input.lineId)) refuse('not_found', `Queue item ${input.queueId} is not on line ${input.lineId}.`)
                if (q.status !== 'uncertain') refuse('invalid_transition', `Queue item ${q.id} is ${q.status}, not uncertain.`)
                this.resolveItemsInTx(tx, [q], decision)
                return { queueId: q.id, status: this.store.queueItem(q.id)!.status }
            }),
        )
    }

    /**
     * messageTakeBack (desk) as a command: the user takes back words that still wait in a queue. line_commands keeps
     * the requestId idempotent (a repeat returns the stored result); a message already taken back answers ok too.
     * Only the user's own words (command actor 'user', not sent by a line, kind message); pending only — in a round
     * already → invalid_transition; not there → not_found. Starts nothing: no dispatch, no session.
     */
    /**
     * 停下: breaks off the rounds that run on this line and under it. What they worked on is over (canceled): it neither
     * goes back to the queue nor asks anybody about it, because the user saw it and said stop. No hold is left behind.
     */
    async stopRounds(actor: Actor, input: { requestId: string; lineId: string }): Promise<{ stopped: number; replayed?: boolean }> {
        return this.write((tx) =>
            this.command(tx, actor, 'update', input.requestId, { action: 'stop', lineId: input.lineId }, () => {
                const line = this.store.line(input.lineId)
                if (!isActive(line)) refuse('not_found', `Line ${input.lineId} is not active.`)
                let stopped = 0
                for (const l of this.store.subtree(line.id)) {
                    const r = this.store.activeRoundForDest(l.id)
                    if (!r) {
                        // Its session is still starting: there is no round to break off, and the work would begin a moment after the stop.
                        // Only then: words that wait behind work that was done before are not what the user stops.
                        const first = this.db.query('SELECT 1 FROM line_rounds WHERE destination_line_id = ? LIMIT 1').get(l.id) ? [] : this.store.pendingFor(l.id)
                        this.store.setQueueStatus(first.map((q) => q.id), 'canceled', this.now(), { error: STOPPED })
                        if (first.length) stopped++
                        continue
                    }
                    // updated_at = the first time the user said it; pressing again does not start the wait anew (stopping).
                    this.db.query('UPDATE line_queue SET error = ?1, updated_at = ?2 WHERE round_id = ?3 AND error IS NOT ?1').run(STOPPED, this.now(), r.id)
                    stopped++
                    // Never sent: nothing can have run, it ends here. Sent or running: the CLI is told to stop; its ready
                    // (or any other path that settles the round) ends it as canceled, never sent again (endStoppedInTx).
                    if (r.status === 'claimed' && r.last_attempt_id === null) this.endStoppedInTx(tx, r.id)
                    else tx.outbox({ topic: 'lines.abort', payload: { topic: 'lines.abort', agent: this.agentOf(l.id), sessionId: r.session_id, roundId: r.id, bindingVersion: r.binding_version } })
                }
                this.ev({ type: 'line_stopped', lineId: line.id as never, data: { requestId: input.requestId, rounds: stopped } }, `line_stopped:${input.requestId}`)
                return { stopped }
            }),
        )
    }

    /** The user said stop and the round is still open: since when, and whether that is too long to be on its way (放开它 is offered). */
    stopping(lineId: string): { since: number; stuck: boolean } | null {
        const round = this.store.activeRoundForDest(lineId)
        if (!round || !this.isStopped(round.id)) return null
        const since = Math.min(...this.store.roundItems(round.id).map((q) => q.updated_at))
        if (this.now() - since < STOP_SLOW_MS) changesOf(this.db).until(since + STOP_SLOW_MS)
        return { since, stuck: this.now() - since >= STOP_SLOW_MS }
    }

    /**
     * 放开它: the session of this line hangs, and a stop does not reach it. It is let go and its process ended; the line
     * takes its conversation up again in a new one.
     * What it hung on is settled by the one rule of a left round: broken off when the user had stopped
     * it; back in the queue only when its ledger says it was received and no step of it started; else uncertain, and the
     * sender and the user hear that part of it may be done. The new session starts only after the old process is gone
     * (two processes in one folder), and a second let-go of the same line starts a fresh conversation with the handover
     * only: the old one may be what it hangs on.
     */
    async release(actor: Actor, input: { requestId: string; lineId: string }): Promise<{ released: boolean; replayed?: boolean; waiting?: true }> {
        // The ledger is asked outside the transaction; its answer counts only if the round did not move since.
        const before = this.store.line(input.lineId)?.current_session_id
        const seen = before ? this.store.activeRoundForSession(before) : null
        const seenState = seen && !this.isStopped(seen.id) && seen.last_attempt_id !== null ? await this.askLedger(seen) : null
        let old: string | null = null, fresh = false
        const res = await this.write((tx) =>
            this.command(tx, actor, 'update', input.requestId, { action: 'release', lineId: input.lineId }, () => {
                const line = this.store.line(input.lineId), now = this.now()
                if (!isActive(line)) refuse('not_found', `Line ${input.lineId} is not active.`)
                old = line.current_session_id
                if (!old) return { released: line.status === 'opening' && this.beginInTx(tx, line, input.requestId) } // else it is already on its way back
                const round = this.store.activeRoundForSession(old), stopped = !!round && this.isStopped(round.id)
                const at = round ? this.db.query<{ data: string }, [string, number]>("SELECT data FROM line_events WHERE line_id = ? AND type = 'tool_call' AND at >= ? ORDER BY id DESC LIMIT 1").get(line.id, round.created_at) : null
                if (round && stopped) this.endStoppedInTx(tx, round.id)
                else if (round) {
                    const state = seen && seen.id === round.id && !this.roundMoved(seen, round) ? seenState : null
                    this.settleLeftRoundInTx(tx, round, state, { ranNothing: !at, why: 'its session hung and the user let it go' })
                }
                const outcome = round ? this.store.round(round.id)?.status ?? null : null
                fresh = this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM line_events WHERE line_id = ? AND type = 'line_status' AND json_extract(data, '$.reason') = 'released'").get(line.id)!.n > 0
                this.store.unbind(line.id, now)
                this.store.setCurrentSession(line.id, null, now)
                // Nothing starts again before the old process is gone (below); the hold ends then, or by itself after a while.
                this.store.setSpecField(line.id, 'revive_lease_until', now + RELEASE_HOLD_MS)
                this.ev({ type: 'line_status', lineId: line.id as never, data: { from: line.status, to: line.status, transition: 'session_gone', reason: 'released', sessionId: old } })
                const unsure = outcome === 'uncertain'
                // Beside words that wait, or when part of it may be done: after a stop nothing starts by itself.
                if (round && (unsure || this.store.pendingFor(line.id, 1).length)) {
                    const d = at ? (JSON.parse(at.data) as { tool?: string; command?: string }) : null
                    // In Chinese: the user sees it in the dialogue too.
                    const where = d?.tool ? `最后开始的一步是 ${d.tool}${d.command ? `：${d.command.slice(0, 300)}` : ''}。不要原样再跑这一步，换个办法。` : ''
                    const then = stopped ? '那一轮用户已经叫停，不要接着做。'
                        : unsure ? '那一轮可能已经做过一部分，所以没有重新发给你。先查清哪些已经做了，告诉用户，没做的等用户确认再做。'
                        : '那一轮的消息又放回来了：它还没开始做，接着做就行。'
                    const text = `你上一轮卡住了，用户把你放开，重新打开了。${then}${where}`
                    this.enqueueInTx(tx, { commandId: this.systemCommand('post', `released:${input.requestId}`), work: line, destination: line, control: line, sender: null, kind: 'notice', text, thread: null, scope: `private:${line.id}`, replyTarget: null, senderLabel: 'Matemind' })
                }
                return { released: true }
            }),
        )
        this.kernel.inbox.settle?.(`rule:${STUCK_GROUP}:line:${input.lineId}`)
        if (!old) {
            // No session to end: its words wait and nothing took them. The user pressed for it, so a failed try before does not hold it back.
            const line = this.store.line(input.lineId)
            if (!res.replayed && line && !line.current_session_id && this.store.pendingFor(line.id, 1).length) await this.revive(line, { byUser: true })
            return res
        }
        if (res.replayed || !res.released) return res
        const agent = this.agentOf(input.lineId)
        try {
            await this.executorFor(agent).archive(old as SessionId)
        } catch {
            // Not confirmed gone: the outbox tries again, and the hold keeps a second process out until it ends by itself.
            await this.write((tx) => { tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent, sessionId: old! } }) })
            return { ...res, waiting: true }
        }
        const line = this.store.line(input.lineId)
        if (!line || line.current_session_id) return res
        this.store.setSpecField(line.id, 'revive_lease_until', null)
        if (this.store.pendingFor(line.id, 1).length) await this.revive(line, { rebind: fresh })
        return res
    }

    /**
     * The user pushes a thing that was handed out and nobody began.
     * One that came from the old system has no first words: then it gets what it is about.
     */
    private beginInTx(tx: Tx, line: LineRow, requestId: string): boolean {
        if (!LINE_KIND_REGISTRY[line.kind].holdsSession) return false
        const now = this.now(), spec = this.store.spec(line.id)
        // 小哈 did not answer it: its owner takes it on.
        for (const h of this.store.activeHoldsOn([line.id])) if (h.reason === QUICK_HOLD) this.store.releaseHold(h.id, now)
        if (this.isPaused(line.id, now)) return false
        const text = [spec?.brief, spec?.goal, spec?.title].find((t) => t?.trim())
        if (!this.store.pendingFor(line.id, 1).length && text) {
            // The hand of the user, so a session may start; but not the words of the user, so memory does not read them.
            const by = this.eventActor
            this.eventActor = 'system:lines'
            this.enqueueInTx(tx, { commandId: this.userCommand('post', `begin:${requestId}`), work: line, destination: line, control: line, sender: null, kind: 'trigger', text, thread: null, scope: `private:${line.id}`, replyTarget: null })
            this.eventActor = by
        }
        this.startDeferredSpawnsInTx(tx, line.id, now, true)
        return true
    }

    /** What each session was told at its start, and when it hears of a change. */
    private readonly updates: StartUpdates

    /** Clones of an employee at work now. One that waits for the user, or is done and not closed, costs nothing and takes no place. */
    private clonesAtWork(employeeId: string, except: string, ownOnly = false): number {
        return this.db
            .query<{ n: number }, [string, string, string]>(
                `SELECT COUNT(*) AS n FROM work_lines w JOIN line_specs s ON s.line_id = w.id
                 WHERE w.namespace = ? AND w.kind = 'clone' AND s.employee_id = ? AND w.id <> ? AND w.status IN ('opening','running','blocked','delivered')
                   ${ownOnly ? "AND coalesce(w.upstream, '') <> 'user'" : ''}
                   AND (EXISTS (SELECT 1 FROM line_rounds r WHERE r.destination_line_id = w.id AND r.status IN ('claimed','sent','running'))
                     OR EXISTS (SELECT 1 FROM line_queue q WHERE q.destination_line_id = w.id AND q.status IN ('pending','enqueued','running'))
                     OR EXISTS (SELECT 1 FROM spawn_operations o WHERE o.line_id = w.id AND o.status IN ('requested','started')))`,
            )
            .get(this.kernel.namespace, employeeId, except)!.n
    }

    /** What the plugins of a line ask of its session. A plugin that breaks never holds up the words of the user. */
    private pluginsOf(lineId: string, round?: 'words' | 'schedule'): LinePluginsMeta | undefined {
        try { return this.kernel.linePlugins?.meta(lineId, round) } catch (error) { console.warn(`[lines] no plugins for line ${lineId}`, error); return undefined }
    }

    /** Identity and rules of a line's session (identity context), with the instance note first: whether reports have public links. */
    private async startSystemPrompt(lineId: string, preview = false): Promise<string> {
        let systemPrompt = ''
        try { systemPrompt = (await this.kernel.startPrompt?.render(lineId, preview ? { preview } : undefined)) ?? '' } catch (error) { console.warn(`[lines] no identity for line ${lineId}`, error) }
        // No public links on this instance: say so first, above any rule that asks for one.
        if (this.kernel.flags.publicSharesDisabled) return systemPrompt ? `${NO_PUBLIC_SHARES_NOTE}\n\n${systemPrompt}` : NO_PUBLIC_SHARES_NOTE
        // Only beside an identity: a line without one starts with no system prompt, as before.
        return systemPrompt ? `${PUBLIC_SHARES_NOTE}\n\n${systemPrompt}` : ''

    }

    /** Every item of the round was broken off by the user (停下). */
    private isStopped(roundId: string): boolean {
        const items = this.store.roundItems(roundId)
        return items.length > 0 && items.every((q) => q.error === STOPPED)
    }

    /**
     * A broken-off round that is still open ends here: aborted, its items canceled, nobody told, nothing pending again.
     * Used by every path that would otherwise resend it, put it back to pending or make it uncertain. True when it ended it.
     */
    private endStoppedInTx(tx: Tx, roundId: string): boolean {
        if (!this.isStopped(roundId)) return false
        const now = this.now()
        const round = this.store.round(roundId)
        if (!round || !this.store.casRound(roundId, ['claimed', 'sent', 'running'], 'aborted', { outcome: 'aborted', finished_at: now, lease_until: null })) return false
        this.store.setQueueStatus(this.store.roundItems(roundId).map((q) => q.id), 'canceled', now, { error: STOPPED })
        this.ev({ type: 'round_end', lineId: round.destination_line_id as never, data: { roundId, outcome: 'aborted', messageId: '' } }, `round_end:${roundId}`)
        tx.hook('round.complete')
        tx.add({ type: 'dispatch', lineId: round.destination_line_id })
        return true
    }

    private readonly isAbove = (lineId: string, of: string): boolean => lineId !== of && this.isAncestor(lineId, of)

    /**
     * What ends with a session when its round is broken off: commands in the background, sub-agents (breakOff.ts). The session layer
     * sets it (connectV1). null, or no answer: nobody can tell, so nothing is broken off.
     */
    backgroundProbe: ((sessionId: string) => Promise<string[]>) | null = null
    /** Rounds whose CLI is being asked, or had something in the background: not asked again before then. */
    private readonly stopLook = new Map<string, number>()

    /** 叫停 of the user or of the line above: the round that runs ends at the next place where nothing is cut in half, and the words are read (breakOff.ts). */
    private async breakOff(stop: Stop): Promise<void> {
        const { round } = stop, now = this.now()
        const free = () => openSteps(this.db, round.session_id, round.created_at)?.length === 0
        if (!this.backgroundProbe || (this.stopLook.get(round.id) ?? 0) > now || !free()) return
        this.stopLook.set(round.id, now + STOP_LOOK_MS)
        let behind: string[]
        try { behind = await this.backgroundProbe(round.session_id) } catch { return }
        if (behind.length) return
        await this.write((tx) => {
            // It may have gone on, or be over, while its CLI was asked.
            if (!free()) { this.stopLook.delete(round.id); return }
            const cur = stopsWaiting(this.db, this.kernel.namespace, this.isAbove).find((s) => s.round.id === round.id)
            if (!cur || this.isStopped(round.id)) return // the user pressed 停下 already
            const control = this.store.line(cur.order.control_line_id)
            if (!isActive(control)) return
            this.db.query('UPDATE line_queue SET error = ?, updated_at = ? WHERE round_id = ?').run(brokenMark(cur.by), this.now(), round.id)
            tx.outbox({ topic: 'lines.abort', payload: { topic: 'lines.abort', agent: this.agentOf(round.destination_line_id), sessionId: round.session_id, roundId: round.id, bindingVersion: round.binding_version } })
        })
    }

    private breakOffs(): void {
        const stops = stopsWaiting(this.db, this.kernel.namespace, this.isAbove)
        for (const id of this.stopLook.keys()) if (!stops.some((s) => s.round.id === id)) this.stopLook.delete(id)
        // Not waited for: a CLI that answers late must not hold up the tick.
        for (const stop of stops) void this.track(this.breakOff(stop)).catch((error) => console.warn('[lines] a stop did not get through yet', error))
    }

    /**
     * The items of a round that was broken off so. It read them, and who said stop knows: they are over, and nobody is told. What
     * somebody else asked for goes on as with any broken round (uncertain, and they hear). A result was read: it is done, or it would be sent again.
     */
    private endBrokenInTx(tx: Tx, all: QueueRow[]): QueueRow[] {
        const now = this.now(), broken = all.filter((q) => brokenByOf(q.error) !== null)
        const read = broken.filter((q) => q.kind === 'result' || q.kind === 'notice'), theirs = broken.filter((q) => !read.includes(q) && q.sender_line_id && q.sender_line_id !== brokenByOf(q.error))
        const own = broken.filter((q) => !read.includes(q) && !theirs.includes(q))
        this.store.setQueueStatus(read.map((q) => q.id), 'completed', now)
        this.store.setQueueStatus(own.map((q) => q.id), 'canceled', now)
        for (const q of own) this.afterItemCompletedInTx(tx, q)
        this.store.setQueueStatus(theirs.map((q) => q.id), 'uncertain', now)
        for (const q of theirs) this.noticeSenderInTx(tx, q, this.noticeText('uncertain', q.text, `Your message to line ${q.destination_line_id} was stopped after it started; its tools may have run. Check, then send it again if needed.`))
        return broken
    }

    /** The user broke off the last round of this line, and nothing ran since. */
    stoppedLast(lineId: string): boolean {
        const r = this.db.query<{ id: string; status: string }, [string]>('SELECT id, status FROM line_rounds WHERE destination_line_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(lineId)
        return r?.status === 'aborted' && this.store.roundItems(r.id).some((q) => q.error === STOPPED)
    }

    async takeBack(actor: Actor, input: { requestId: string; queueId: string }): Promise<{ queueId: string; replayed?: boolean }> {
        return this.write((tx) =>
            this.command(tx, actor, 'update', input.requestId, { action: 'takeBack', queueId: input.queueId }, () => {
                const r = this.takeBackInTx(input.queueId, 'user')
                if (r === 'sent') refuse('invalid_transition', `Message ${input.queueId} is in a round already; it cannot be taken back.`)
                if (r === 'none') refuse('not_found', `No message ${input.queueId} of the user waits in a queue.`)
                return { queueId: input.queueId }
            }),
        )
    }

    /**
     * Desk-internal: an answer the user withdrew (a report answer, or an inbox decision posted by the system for the
     * user) is taken back by the same rule, in its own transaction (the desk answer path is synchronous).
     */
    recallQueued(queueId: string): 'recalled' | 'sent' | 'none' {
        return this.db
            .transaction(() => {
                this.eventActor = 'system:lines'
                return this.takeBackInTx(queueId, 'answer')
            })
            .immediate()
    }

    private takeBackInTx(queueId: string, mode: 'user' | 'answer'): 'recalled' | 'sent' | 'none' {
        const q = this.store.queueItem(queueId)
        if (!q || q.namespace !== this.kernel.namespace) return 'none'
        const c = this.db.query<{ actor_id: string; request_id: string }, [string]>('SELECT actor_id, request_id FROM line_commands WHERE id = ?').get(q.command_id)
        const userWords = c?.actor_id === 'user' || (mode === 'answer' && c?.actor_id === 'system:lines' && c.request_id.startsWith('answered:'))
        if (!userWords || q.sender_line_id || q.kind !== 'message') return 'none'
        if (q.status === 'canceled') return q.error === TAKEN_BACK ? 'recalled' : 'none'
        if (q.status === 'failed' || q.status === 'returned') return 'none'
        if (q.status !== 'pending') return 'sent'
        const now = this.now()
        this.store.setQueueStatus([q.id], 'canceled', now, { error: TAKEN_BACK }) // pending → canceled, in the table
        // Words taken back are not distilled into memory: only a row still waiting (pending) is settled; a leased one
        // is the memory handler's, which runs it under its own lease.
        this.db
            .query(`UPDATE outbox SET status = 'done', done_at = ?, error = 'taken back' WHERE topic = 'memory.ingest' AND status = 'pending' AND json_extract(payload, '$.sourceRef') = ?`)
            .run(now, `message:${q.id}`)
        this.ev({ type: 'user_message_taken_back', lineId: q.destination_line_id as never, data: { queueId: q.id } })
        return 'recalled'
    }

    private resolveItemsInTx(tx: Tx, items: QueueRow[], decision: 'done' | 'retry' | 'drop'): void {
        if (items.length === 0) return
        const now = this.now()
        const ids = items.map((q) => q.id)
        if (decision === 'retry') this.store.setQueueStatus(ids, 'pending', now, { roundId: null })
        else this.store.setQueueStatus(ids, decision === 'done' ? 'completed' : 'canceled', now)
        if (decision === 'done') for (const q of items) this.afterItemCompletedInTx(tx, q)
        // A round still uncertain whose items are all settled now is resolved.
        for (const roundId of new Set(items.map((q) => q.round_id).filter((r): r is string => !!r))) {
            const round = this.store.round(roundId)
            if (round?.status !== 'uncertain') continue
            const left = this.store.roundItems(roundId).some((q) => q.status === 'uncertain')
            if (!left) this.store.casRound(roundId, ['uncertain'], 'resolved', { finished_at: now })
        }
        for (const dest of new Set(items.map((q) => q.destination_line_id))) tx.add({ type: 'dispatch', lineId: dest })
    }

    /** A session became idle or came back online: try its line. */
    async onSessionIdle(sessionId: string): Promise<void> {
        const line = this.store.lineBySession(sessionId)
        if (line) await this.track(this.dispatch(line.id))
    }

    /**
     * A runner (re)connected and listed its live sessions. Bind orphans we still want; stop the rest.
     * T8: the list is a snapshot taken at `snapshotAt` (default: when this call starts). Only bindings and spawn
     * ops that existed before it are judged by it; a session bound or an op registered after the snapshot is not
     * gone or abandoned for missing from it. An absent session is confirmed once more (the session layer still
     * reports it → kept) and let go only on the binding version that was read (CAS).
     */
    async onRunnerReconnect(machineId: string, alive: { sessionId: string; operationId?: string; lineId?: string }[], opts: { snapshotAt?: number } = {}): Promise<void> {
        const mark = opts.snapshotAt ?? this.now()
        // Spawns that named no machine recorded 'default': they ran on the executor's default machine.
        const onDefault = !!this.defaultMachineProbe && this.defaultMachineProbe() === machineId
        for (const s of alive) {
            const op = s.operationId ? this.store.spawn(s.operationId) : null
            if (op) {
                // A spawn we know: bind it if the line still wants it, else it is stopped (adoptSpawned decides).
                await this.adoptSpawned(op.id, s.sessionId)
                continue
            }
            if (this.store.lineBySession(s.sessionId)) continue // the current session of a line
            // An orphan: alive, but no line has it (replaced, closed, or from a spawn we never recorded). Stop it.
            const lineId = s.lineId ?? this.db.query<{ line_id: string }, [string]>('SELECT line_id FROM line_bindings WHERE session_id = ? ORDER BY bound_at DESC LIMIT 1').get(s.sessionId)?.line_id
            if (!lineId) continue
            await this.write((tx) => tx.outbox({ topic: 'lines.archive', payload: { topic: 'lines.archive', agent: this.agentOf(lineId), sessionId: s.sessionId } }))
        }
        // Sessions this machine started that it no longer lists are gone (CLI crash, kill -9; scenario 12b).
        const aliveIds = new Set(alive.map((a) => a.sessionId))
        const gone = this.db
            .query<{ line_id: string; session_id: string; version: number }, [string, string, number]>(
                // The machine of a line: where its last bound spawn ran (a replacement session stays on it).
                // T8: only a binding made before the snapshot.
                `SELECT w.id AS line_id, w.current_session_id AS session_id, b.version AS version FROM work_lines w
                 JOIN line_bindings b ON b.line_id = w.id AND b.session_id = w.current_session_id AND b.unbound_at IS NULL
                 WHERE w.current_session_id IS NOT NULL AND w.status NOT IN ('closed','failed')
                   AND (SELECT o.machine_id FROM spawn_operations o WHERE o.line_id = w.id AND o.status = 'bound' ORDER BY o.attempt DESC LIMIT 1) IN (?, ?)
                   AND b.bound_at <= ?`,
            )
            .all(machineId, onDefault ? 'default' : machineId, mark)
            .filter((g) => !aliveIds.has(g.session_id))
        for (const g of gone) {
            // T8: confirm once more — the session layer still sees it (it came back after the snapshot): keep it.
            if (this.presence(g.session_id) !== 'offline') continue
            await this.onSessionGone(g.line_id, g.session_id, 'runner_lost', g.version)
        }
        // Sessions that came back: their lines may take their next round now.
        for (const s of alive) {
            const line = this.store.lineBySession(s.sessionId)
            if (line) await this.track(this.dispatch(line.id))
        }
        // Ops on this machine that the runner does not know: abandoned; tick will retry. T8: only ops that existed
        // before the snapshot and did not move since (updated_at), each by CAS.
        const known = new Set(alive.map((s) => s.operationId).filter(Boolean))
        await this.write(() => {
            const now = this.now()
            const rows = this.db
                .query<{ id: string; status: string; updated_at: number }, [string, string, number, number]>(
                    `SELECT id, status, updated_at FROM spawn_operations WHERE machine_id IN (?, ?) AND status IN ('requested','started') AND created_at <= ? AND updated_at <= ?`,
                )
                .all(machineId, onDefault ? 'default' : machineId, mark, mark)
            for (const r of rows) {
                if (known.has(r.id)) continue
                const changed = this.db.query(`UPDATE spawn_operations SET status = 'abandoned', updated_at = ?, error = COALESCE(error, ?) WHERE id = ? AND status = ? AND updated_at = ?`).run(now, RUNNER_LOST, r.id, r.status, r.updated_at).changes
                if (changed === 1) this.ev({ type: 'spawn', lineId: (this.store.spawn(r.id)?.line_id ?? null) as never, data: { operationId: r.id, status: 'abandoned', machineId } as never })
            }
        })
    }

    /**
     * The runner says a line's session is dead. A round that started there may have run its tools:
     * uncertain, the senders hear of it (no blind replay). A round that never started goes back to
     * pending. The line drops the session and revives when work waits.
     */
    /** Handoff text per spawn operation, written into the rebound event when the session binds. */
    private readonly handoffs = new Map<string, { text: string; previousSessionId: string; turns: number; truncated: boolean }>()

    /** Sessions whose CLI process ended (v1 session-end), with the time. Tick settles them after the grace. */
    private readonly endedSessions = new Map<string, number>()
    private readonly endedCause = new Map<string, 'cli_exited' | 'ended_while_down'>()

    /**
     * Session layer probe: false when the session is known to have ended (v1 sessions.active = 0 or archived).
     * Tick uses it for bound sessions that ended while the hub was down (no session-end event comes then).
     */
    sessionEndedProbe: ((sessionId: string) => boolean) | null = null

    /** v1 session-end: the CLI process exited. Not a disconnect: after sessionEndGraceMs the session is gone. */
    noteSessionEnded(sessionId: string): void {
        if (this.store.lineBySession(sessionId)) {
            this.endedSessions.set(sessionId, this.now())
            this.endedCause.set(sessionId, 'cli_exited')
        }
    }

    /** The session is alive again (a resume keeps the id): forget its end. */
    noteSessionAlive(sessionId: string): void {
        this.endedSessions.delete(sessionId)
        this.endedCause.delete(sessionId)
    }

    /** A failed start: fail a once-line after maxSpawnAttempts, hold a resident one after maxSpawnFailuresBeforeHold. Both tell the inbox. */
    private failOrHoldAfterSpawnFailuresInTx(tx: Tx, line: LineRow): boolean {
        if (LINE_KIND_REGISTRY[line.kind].resident) return this.holdAfterSpawnFailures(line)
        const { failures } = this.spawnFailuresInRow(line.id)
        if (failures < this.opts.maxSpawnAttempts) return false
        this.closeInTx(tx, line, 'failed', 'spawn failed')
        this.noticeParentInTx(tx, line, `Line ${line.id} could not start a session after ${failures} tries.`)
        this.spawnFault(line, failures, 'failed')
        return true
    }

    private spawnFault(line: LineRow, failures: number, outcome: 'failed' | 'paused', holdId?: string): void {
        const spec = this.store.spec(line.id)
        const lastError = this.store.spawnFailureReason(line.id, failures)
        this.kernel.inbox.put({
            kind: 'fault',
            // It stands under 卡住了, for a person.
            title: `${nameOfLine(this.db, line.id)}试了 ${failures} 次没能开工${outcome === 'paused' ? '，先停下了' : ''}`,
            lineId: line.id as LineId,
            employeeId: spec?.employee_id ?? null,
            dedupeKey: `lines:spawn_${outcome}:${line.id}:${holdId ?? failures}`,
            payload: {
                ruleKey: 'spawn_failed',
                target: line.id,
                detail: `连续 ${failures} 次没能开工。最后一次错误：${lastError.slice(0, 500) || '没有记录'}。先查机器、账号和运行位置，修好后${outcome === 'paused' ? '恢复这条线' : '重新开这件事'}。`,
            },
        })
    }

    private async onSessionGone(lineId: string, sessionId: string, cause: 'cli_exited' | 'runner_lost' | 'ended_while_down' = 'runner_lost', version?: number): Promise<void> {
        // S4: if a round was claimed on the dead session while the ledger was read, read again.
        for (let pass = 0; pass < 5; pass++) {
            const r = await this.goneOnce(lineId, sessionId, cause, version)
            if (r === 'again') continue
            if (r === 'revive') await this.reviveLine(lineId)
            return
        }
    }

    private async goneOnce(lineId: string, sessionId: string, cause: 'cli_exited' | 'runner_lost' | 'ended_while_down', version?: number): Promise<'again' | 'revive' | 'done'> {
        // Evidence first: the runner still reads a dead session's ledger file (恢复决策表).
        const before = this.store.activeRoundForSession(sessionId)
        // T1: null = the ledger could not be asked (or the round was never sent, so there is nothing to ask).
        const state: RoundLedgerState | null = before && before.last_attempt_id !== null ? await this.askLedger(before) : null
        const result = await this.write((tx): boolean | 'again' => {
            const now = this.now()
            const line = this.store.line(lineId)
            if (!isActive(line) || line.current_session_id !== sessionId) return false
            // T8: the binding the caller judged is still the one in place (version CAS).
            if (version !== undefined && this.store.maxBindingVersion(lineId) !== version) return false
            const current = this.store.activeRoundForSession(sessionId)
            if (current && current.id !== before?.id) return 'again'
            if (current && before && this.roundMoved(before, current)) return 'again' // T1: re-read the evidence
            // Died right after it started and never acked a round (login expired, bad folder): a failed spawn.
            const op = this.db
                .query<{ id: string; updated_at: number }, [string, string]>(`SELECT id, updated_at FROM spawn_operations WHERE line_id = ? AND session_id = ? AND status = 'bound' ORDER BY attempt DESC LIMIT 1`)
                .get(lineId, sessionId)
            const acked = this.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM line_rounds WHERE session_id = ? AND acked_at IS NOT NULL').get(sessionId)!.n
            const earlyDeath = !!op && now - op.updated_at <= this.opts.earlyDeathMs && acked === 0
            const round = this.store.activeRoundForSession(sessionId)
            if (round && round.id === before?.id) this.settleLeftRoundInTx(tx, round, state, { ranNothing: earlyDeath, why: 'session died while running' })
            if (earlyDeath) {
                // T12: bound → failed is not in SPAWN_STATE_MACHINE; the op is stopped with the early-death mark,
                // which spawnFailuresInRow counts as a failed start (backoff, hold, fail).
                this.store.casSpawn(op!.id, ['bound'], 'stopped', now, { error: EARLY_DEATH })
                this.ev({ type: 'spawn', lineId: lineId as never, data: { operationId: op!.id, status: 'failed', machineId: null } as never })
            }
            this.store.unbind(lineId, now)
            this.db.query('UPDATE work_lines SET current_session_id = NULL, updated_at = ? WHERE id = ? AND current_session_id = ?').run(now, lineId, sessionId)
            this.ev({ type: 'line_status', lineId: lineId as never, data: { from: line.status, to: line.status, transition: 'session_gone', reason: cause, sessionId } })
            if (earlyDeath && this.failOrHoldAfterSpawnFailuresInTx(tx, this.store.line(lineId)!)) return false
            return this.store.pendingFor(lineId, 1).length > 0
        })
        return result === 'again' ? 'again' : result ? 'revive' : 'done'
    }

    /* =============================================================== tick */

    /**
     * Somebody waits for it, and it only said it: a clone that answered in words and never delivered, a colleague who answered an
     * ask in his own dialogue (a clone on a small model). After a short quiet its last words go to who asked.
     */
    private async handInUnsaid(now: number): Promise<void> {
        const until = now - UNSAID_QUIET_MS
        const out = (l: string) => `(${l}.status IN ('opening','running','blocked') OR (${l}.status = 'delivered' AND ${l}.updated_at > ${now - HANDED_IN_MS}))`
        const clones = this.db.query<{ id: string; sid: string; round: string; since: number; until: number }, [string, number, number]>(
            `SELECT w.id, r.session_id AS sid, r.id AS round, r.created_at AS since, r.finished_at AS until
             FROM work_lines w JOIN line_rounds r ON r.id = (SELECT x.id FROM line_rounds x WHERE x.destination_line_id = w.id ORDER BY x.created_at DESC LIMIT 1)
             WHERE w.namespace = ? AND w.kind = 'clone' AND w.upstream = 'line' AND w.status = 'running' AND w.current_session_id = r.session_id
               AND r.status = 'completed' AND r.finished_at <= ?
               AND NOT EXISTS (SELECT 1 FROM line_queue q WHERE q.destination_line_id = w.id AND q.status IN ('pending','enqueued','running'))
               AND NOT EXISTS (SELECT 1 FROM work_lines k WHERE k.parent_id = w.id AND ${out('k')})
               -- It said in this round whom it waits for: its last words are no result.
               AND NOT EXISTS (SELECT 1 FROM line_waits o WHERE o.line_id = w.id AND o.round_id = r.id AND o.until > ?)
               AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.line_id = w.id AND d.created_at >= r.created_at)`).all(this.kernel.namespace, until, now)
        // Who was asked may send somebody out for it, and seldom says for which ask (linked_ask): what it opened in the round that
        // heard the ask counts as sent out for it. Then the answer is in the round that read the result, no longer in the first
        // one, whose words are 「我派了分身去查」.
        const sentOut = `SELECT k.id FROM work_lines k WHERE k.parent_id = first.destination_line_id AND k.kind <> 'tell' AND k.created_at BETWEEN first.created_at AND first.finished_at`
        const asks = this.db.query<{ id: string; dest: string; sid: string; round: string; since: number; until: number }, [string, number]>(
            `SELECT w.id, r.destination_line_id AS dest, r.session_id AS sid, r.id AS round, r.created_at AS since, r.finished_at AS until
             FROM work_lines w JOIN line_queue q ON q.work_line_id = w.id AND q.kind = 'ask' JOIN line_rounds first ON first.id = q.round_id JOIN work_lines a ON a.id = first.destination_line_id
             JOIN line_rounds r ON r.id = CASE WHEN EXISTS (${sentOut})
                 THEN (SELECT x.id FROM line_rounds x JOIN line_queue res ON res.round_id = x.id AND res.kind = 'result' WHERE res.destination_line_id = first.destination_line_id AND res.work_line_id IN (${sentOut}) ORDER BY x.created_at DESC LIMIT 1)
                 ELSE first.id END
             WHERE w.namespace = ? AND w.kind = 'ask' AND w.status = 'running' AND r.status = 'completed' AND r.finished_at <= ? AND a.current_session_id = r.session_id
               AND (SELECT count(*) FROM line_queue i WHERE i.round_id = r.id) = 1
               AND NOT EXISTS (SELECT 1 FROM work_lines o WHERE o.id IN (${sentOut}) AND ${out('o')})
               AND NOT EXISTS (SELECT 1 FROM work_lines k JOIN line_specs s ON s.line_id = k.id WHERE s.linked_ask_line_id = w.id AND ${out('k')})`).all(this.kernel.namespace, until)
        for (const x of [...clones.map((c) => ({ ...c, dest: c.id, ask: null as string | null })), ...asks.map((a) => ({ ...a, ask: a.id }))]) {
            const actor = this.actorForSession(x.sid)
            const goesOn = actor ? lastAfterRefusal(this.db, x) : null
            if (goesOn !== null && (goesOn > until || this.presence(x.sid) !== 'idle')) continue
            const said = actor ? answerOf(this.db, x.dest, goesOn === null ? x : { ...x, until: goesOn }) : null
            if (!actor || !said) continue
            try { await this.deliver(actor, { requestId: `unsaid:${x.round}`, text: `${UNSAID_MARK}\n\n${said.text}`, ...(x.ask ? { answerTo: x.ask } : {}) }) } catch (e) { console.warn(`[lines] ${x.id} answered and was not handed in: ${e instanceof Error ? e.message : e}`) }
        }
    }

    async tick(): Promise<TickReport> {
        const report: TickReport = { resumedHolds: 0, resent: 0, uncertain: 0, spawnsRetried: 0, linesFailed: 0, asksNotified: 0, revived: 0, dispatched: 0 }
        const now = this.now()

        // 1. Holds whose until passed resume by themselves.
        for (const h of this.store.expiredHolds(now)) {
            await this.update({ kind: 'system', component: 'lines' }, { requestId: `until:${h.id}`, lineId: h.line_id, action: 'resume', holdId: h.id })
            report.resumedHolds++
        }

        await this.endSnoozesSpokenIn()

        // 2. Rounds without an ack after the lease: resend with the same roundId, then ask the ledger.
        for (const r of this.store.openRounds()) {
            // A running round waits for its ready; a stuck one is the monitor's queue backstop (outbox queue.settle).
            if (r.status === 'running') continue
            if (r.lease_until === null || r.lease_until > now) continue
            // R3: a claimed round that was already injected once (the hub may have died before writing sent):
            // ask the CLI ledger first and catch up on the same roundId — never a new round for the same items.
            if (await this.catchUpClaimed(r)) continue
            // T3: an offline session is not sent to and spends no attempt; its ledger may still settle the round.
            if (this.presence(r.session_id) === 'offline') {
                await this.settleByEvidence(r, (await this.askLedger(r)) ?? 'unknown')
                continue
            }
            // T6: past the ledger's retention an "unknown" proves nothing: no resend.
            if (this.beyondLedger(r)) {
                const old = await this.askLedger(r)
                if ((await this.settleByEvidence(r, old === 'unknown' || old === null ? 'unknown' : old, old === 'unknown' || old === null)) === 'uncertain') report.uncertain++
                continue
            }
            if (r.attempts < this.opts.maxSendAttempts) {
                await this.track(this.sendRound(r.id))
                report.resent++
                continue
            }
            const answer = await this.askLedger(r)
            const state = answer ?? 'unknown'
            // R3: a claimed or sent round sent maxSendAttempts times to a session that is there, whose ledger
            // still says nothing: uncertain (the senders are told) on the same roundId — no resend loop every
            // lease (it filled the logs for 72 h until the backstop), never a new roundId. An offline session
            // still means wait (恢复决策表).
            // Only a ledger that answered "unknown" counts: a ledger that could not be asked (runner down) is waited for.
            const unclear = (r.status === 'claimed' || r.status === 'sent') && answer === 'unknown' && this.presence(r.session_id) !== 'offline'
            const settled = await this.settleByEvidence(r, state, unclear)
            if (settled === 'uncertain') report.uncertain++
        }

        // 2a. Bound sessions the session layer reports ended (they ended while the hub was down): note them.
        if (this.sessionEndedProbe) {
            for (const l of this.db
                .query<{ sid: string }, [string]>(`SELECT current_session_id AS sid FROM work_lines WHERE namespace = ? AND current_session_id IS NOT NULL AND status IN ('opening','running','blocked','delivered')`)
                .all(this.kernel.namespace)) {
                if (this.endedSessions.has(l.sid) || this.presence(l.sid) !== 'offline') continue
                if (this.sessionEndedProbe(l.sid)) {
                    this.endedSessions.set(l.sid, now)
                    this.endedCause.set(l.sid, 'ended_while_down')
                }
            }
        }
        // 2b. Sessions whose CLI exited (session-end) and did not come back within the grace: gone.
        for (const [sid, at] of [...this.endedSessions]) {
            if (now - at < this.opts.sessionEndGraceMs) continue
            this.endedSessions.delete(sid)
            const line = this.store.lineBySession(sid)
            const cause = this.endedCause.get(sid) ?? 'cli_exited'
            this.endedCause.delete(sid)
            if (line && this.presence(sid) === 'offline') await this.onSessionGone(line.id, sid, cause)
        }
        // 2c. Active lines that lost their session and have work waiting: revive (gates and backoff inside).
        for (const line of this.db
            .query<LineRow, [string]>(`SELECT * FROM work_lines WHERE namespace = ? AND status IN ('running','blocked','delivered') AND current_session_id IS NULL`)
            .all(this.kernel.namespace)) {
            if (!LINE_KIND_REGISTRY[line.kind].holdsSession || this.store.activeSpawn(line.id) || this.isPaused(line.id, now)) continue
            if (this.store.pendingFor(line.id, 1).length === 0) continue
            if (await this.revive(line)) report.revived++
        }

        // 3. Spawns: abandon stale ones; retry or fail opening lines with no active spawn.
        await this.write((tx) => {
            for (const op of this.store.staleSpawns(now)) {
                // Held by a pause before it started: not lost, it waits for resume.
                if (op.status === 'requested' && !op.session_id && this.isPaused(op.line_id, now)) {
                    this.store.renewSpawnLease(op.id, now + this.opts.spawnLeaseMs, now)
                    continue
                }
                // Waiting for its machine: keep waiting while it is offline; once it is back, ask again (same op).
                if (op.status === 'requested' && !op.session_id && op.error?.startsWith(MACHINE_WAIT)) {
                    this.store.renewSpawnLease(op.id, now + this.opts.spawnLeaseMs, now)
                    const m = op.error.slice(MACHINE_WAIT.length)
                    if (!this.machineOnlineProbe || this.machineOnlineProbe(m)) tx.outbox({ topic: 'lines.spawn', payload: { topic: 'lines.spawn', operationId: op.id } })
                    continue
                }
                this.store.casSpawn(op.id, ['requested', 'started'], 'abandoned', now, { error: op.error ? `${LEASE_EXPIRED}: ${op.error}` : LEASE_EXPIRED })
            }
        })
        for (const line of this.store.openingLines()) {
            if (this.store.activeSpawn(line.id) || !LINE_KIND_REGISTRY[line.kind].holdsSession) continue
            if (this.isPaused(line.id, now)) continue // a paused line starts no session (AD-17)
            const attempts = this.store.spawnAttempts(line.id)
            const waiting = this.store.pendingFor(line.id, 1).length > 0
            // On demand: a line that never tried (a migrated or new employee main line) starts when work waits.
            if (attempts === 0 && !waiting) continue
            if (!this.autoSpawnAllowed(line)) continue // MATEMIND_LINES_AUTOSPAWN_DISABLED
            if (this.inSpawnBackoff(line.id, now)) continue // a failing spawn waits 15 s, 30 s, … up to 10 min
            if (LINE_KIND_REGISTRY[line.kind].resident) {
                // A resident line (main, key) never fails for a spawn: it waits in opening, tries again with
                // backoff while work waits, and after maxSpawnFailuresBeforeHold failures in a row it is held.
                if (!waiting) continue
                await this.write((tx) => {
                    const fresh = this.store.line(line.id)
                    if (!fresh || fresh.status !== 'opening' || this.store.activeSpawn(line.id)) return
                    if (this.holdAfterSpawnFailures(fresh)) return
                    if (this.requestSpawnInTx(tx, fresh, PlacementSchema.parse(JSON.parse(this.store.spec(line.id)!.placement)), attempts + 1)) report.spawnsRetried++
                })
                continue
            }
            await this.write((tx) => {
                const fresh = this.store.line(line.id)
                if (!fresh || fresh.status !== 'opening' || this.store.activeSpawn(line.id)) return
                if (attempts >= this.opts.maxSpawnAttempts) {
                    this.closeInTx(tx, fresh, 'failed', 'spawn failed')
                    this.noticeParentInTx(tx, fresh, `Line ${fresh.id} could not start a session after ${attempts} tries.`)
                    this.spawnFault(fresh, attempts, 'failed')
                    report.linesFailed++
                    return
                }
                const spec = this.store.spec(line.id)!
                if (this.requestSpawnInTx(tx, fresh, PlacementSchema.parse(JSON.parse(spec.placement)), attempts + 1)) report.spawnsRetried++
            })
        }

        // 4. Asks past their deadline: notify once; the line state does not change (G-R11).
        for (const ask of this.store.overdueAsks(now)) {
            if (this.isPaused(ask.id, now)) continue
            await this.write((tx) => {
                this.store.setSpecField(ask.id, 'timeout_notified_at', now)
                const question = this.db.query<{ text: string }, [string]>(`SELECT text FROM line_queue WHERE work_line_id = ? AND kind = 'ask' ORDER BY created_at LIMIT 1`).get(ask.id)?.text ?? ''
                this.noticeParentInTx(tx, ask, this.noticeText('timeout', question, `Your ask ${ask.id} has no answer yet. It stays open; a late answer still comes back.`))
            })
            report.asksNotified++
        }

        await this.handInUnsaid(now)
        this.breakOffs()

        // 5. Lines with pending work: revive offline sessions, dispatch idle ones.
        for (const lineId of this.store.linesWithPending()) {
            const line = this.store.line(lineId)
            if (!isActive(line) || this.isPaused(lineId, now)) continue
            // An offline session keeps its queue (plan flow 7); reviving is a rule action (outbox line.revive).
            if (!line.current_session_id || !this.takesWords(lineId, line.current_session_id)) continue
            await this.track(this.dispatch(lineId))
            report.dispatched++
        }
        await this.wakeWaiting(now)
        // Outbox rows due after a crash or a backoff are run by the monitor's dispatcher (kernel.outboxHandlers).
        return report
    }

    private waitsLook = 0
    /** Who waits for a line that handed in elsewhere, ended or stands still hears it once, and goes on (waits.ts). A message in its own line; the user gets none. */
    private async wakeWaiting(now: number): Promise<void> {
        if (now - this.waitsLook < WAITS_LOOK_MS) return
        this.waitsLook = now
        const told = (key: string) => this.store.command(this.kernel.namespace, 'system:lines', 'post', key) !== null
        const look = () => newsOf(this.kernel, told, (id) => this.isPaused(id, now))
        if (!look().length) return
        await this.write((tx) => {
            for (const news of look()) {
                const line = this.store.line(news.lineId)!
                const [commandId] = news.keys.map((key) => this.systemCommand('post', key))
                this.enqueueInTx(tx, { commandId: commandId!, work: line, destination: line, control: line, sender: null, kind: 'notice', text: news.text, thread: null, scope: `private:${line.id}`, replyTarget: null, senderLabel: 'Matemind' })
            }
        })
    }

    private noticeParentInTx(tx: Tx, line: LineRow, text: string): void {
        const parent = line.parent_id ? this.store.line(line.parent_id) : null
        if (!isActive(parent) || !LINE_KIND_REGISTRY[parent.kind].holdsSession) return
        const commandId = this.systemCommand('post', `notice:${line.id}:${this.now()}`)
        this.enqueueInTx(tx, {
            commandId,
            work: parent,
            destination: parent,
            control: parent,
            sender: null,
            kind: 'notice',
            text,
            thread: line.id,
            scope: `private:${parent.id}`,
            replyTarget: null,
            senderLabel: 'Matemind',
        })
    }

    private async queryLedger(r: RoundRow): Promise<RoundLedgerState> {
        return (await this.askLedger(r)) ?? 'unknown'
    }

    /** The CLI ledger's answer, or null when the CLI could not be asked (runner down, RPC failed). */
    private async askLedger(r: RoundRow): Promise<RoundLedgerState | null> {
        try {
            return await this.executorFor(this.agentOf(r.destination_line_id)).queryRound(r.session_id as SessionId, r.id as never)
        } catch {
            return null
        }
    }

    /** 恢复决策表: act on what the CLI ledger proves. */
    /**
     * 恢复决策表: act on what the CLI ledger proves.
     * - done / failed → settle; received / running → wait for the ready.
     * - unknown and the session is offline → wait (the queue keeps it; resend after the reconnect).
     * - unknown and the session is there → it never got the round: resend with the same roundId.
     * - final (the monitor's queue backstop) and still unknown → uncertain, and the senders are told.
     */
    private async settleByEvidence(r: RoundRow, state: RoundLedgerState, final = false): Promise<'resent' | 'waiting' | 'settled' | 'uncertain'> {
        switch (state) {
            case 'done':
                await this.onReady({ sessionId: r.session_id, roundId: r.id, bindingVersion: r.binding_version, outcome: 'success', turnMessageId: '' })
                return 'settled'
            case 'failed':
                await this.onReady({ sessionId: r.session_id, roundId: r.id, bindingVersion: r.binding_version, outcome: 'failed', turnMessageId: '' })
                return 'settled'
            case 'received':
                // S2: received is not running. The resends below maxSendAttempts gave a
                // restarted CLI its window to replay a leftover; after them the round is not injected again — the
                // lease is renewed and it waits for its ready (at most maxSendAttempts + 1 injects). If it waits too
                // long, the 72-hour backstop (queue.settle, final) makes it uncertain.
                if (!final) {
                    await this.write(() => this.store.casRound(r.id, [r.status], r.status, { lease_until: this.now() + this.opts.ackTimeoutMs }))
                    return 'waiting'
                }
                break
            case 'running':
                if (!final) {
                    await this.onRoundAck(r.session_id, r.id, r.binding_version, 'running')
                    return 'waiting'
                }
                break
            case 'unknown':
                if (!final) {
                    if (this.presence(r.session_id) === 'offline') {
                        // Wait; the next tick after the reconnect resends. T3: attempts never go back to 0.
                        await this.write(() => this.store.casRound(r.id, [r.status], r.status, { lease_until: this.now() + this.opts.ackTimeoutMs }))
                        return 'waiting'
                    }
                    if (!this.beyondLedger(r)) {
                        await this.track(this.sendRound(r.id))
                        return 'resent'
                    }
                }
                break
        }
        await this.write((tx) => {
            const fresh = this.store.round(r.id)
            if (fresh) this.markUncertainInTx(tx, fresh, 'no proof the session did it')
        })
        return 'uncertain'
    }

    /** Single-flight revive with revive_lease_until (N-R13). */
    /**
     * Revive a line whose session is offline: a new spawn attempt for the same line, single-flight
     * through revive_lease_until (N-R13). The new session binds with reason 'wake'.
     */
    /** The supervisor (主管, employee_roles position='supervisor'): owns every item nobody picked an employee for (AD-35). Read-only. */
    supervisorId(): string | null {
        try {
            return (
                this.db
                    .query<{ employee_id: string }, [string]>(`SELECT employee_id FROM employee_roles WHERE namespace = ? AND position = 'supervisor' LIMIT 1`)
                    .get(this.kernel.namespace)?.employee_id ?? null
            )
        } catch {
            return null // table not there (old database)
        }
    }

    /** The owner of a line's root, for views of old lines whose spec has none (then the supervisor). */
    ownerOf(lineId: string): string | null {
        const line = this.store.line(lineId)
        if (!line) return null
        return this.store.spec(line.id)?.employee_id ?? this.store.spec(line.root_id)?.employee_id ?? this.supervisorId()
    }

    /**
     * L10 / AD-35: every line has an owner. A root line's owner is its employee, else the supervisor;
     * no supervisor → the line is refused. A child line inherits its root's owner (an old root without
     * one falls back to the supervisor; a child is never refused for it).
     */
    private resolveOwner(input: OpenLineInput, parent: LineRow | null): string | null {
        if (!parent) {
            const owner = input.employeeId ?? this.supervisorId()
            if (!owner) refuse('no_supervisor', 'This work has no employee and there is no supervisor to own it.', '先建主管员工')
            return owner
        }
        return this.store.spec(parent.root_id)?.employee_id ?? this.store.spec(parent.id)?.employee_id ?? this.supervisorId()
    }

    /**
     * Instance switch MATEMIND_LINES_AUTOSPAWN_DISABLED (kernel.flags.linesAutospawnDisabled): the scheduler
     * starts no session by itself. A session starts only for
     *   1. work the user handed over: a line the user opened, or a pending item the user wrote to it;
     *   2. a line opened by a working line (clone, ask, sub-line): an explicit request, one at a time;
     *   3. an ask of a colleague, and the answer or the result of one: somebody waits for it (all employees let go:
     *      nobody had a session, so nobody would have answered). talk.ts limits how many there are.
     *   4. the drill executor.
     * Main and resident lines, revive, retries and resume start nothing else.
     */
    private autoSpawnAllowed(line: LineRow, opener?: Actor, handedByUser = false): boolean {
        if (!this.kernel.flags.linesAutospawnDisabled) return true
        if (handedByUser) return true
        const spec = this.store.spec(line.id)
        if (spec && (JSON.parse(spec.placement || '{}') as { agent?: string }).agent === 'drill') return true
        if (opener && (opener.kind === 'user' || opener.kind === 'line')) return true
        return (
            this.db
                .query<{ n: number }, [string]>(
                    `SELECT COUNT(*) AS n FROM line_queue q JOIN line_commands c ON c.id = q.command_id
                     WHERE q.destination_line_id = ? AND q.status = 'pending' AND (c.actor_id = 'user' OR (q.kind IN ('ask','result','deliver') AND q.sender_line_id IS NOT NULL))`,
                )
                .get(line.id)!.n > 0
        )
    }

    /** Spawns of a line that failed outright in a row, newest first (an abandoned one already waited a lease). */
    private spawnFailuresInRow(lineId: string): { failures: number; lastAt: number } {
        const recent = this.db
            .query<{ status: string; error: string | null; created_at: number }, [string]>('SELECT status, error, created_at FROM spawn_operations WHERE line_id = ? ORDER BY attempt DESC LIMIT 20')
            .all(lineId)
        let failures = 0
        for (const r of recent) {
            if (r.status !== 'failed' && !(r.status === 'stopped' && r.error === EARLY_DEATH)) break
            failures++
        }
        return { failures, lastAt: recent[0]?.created_at ?? 0 }
    }

    /** After spawns that failed in a row, the next waits 1 min, 5 min, then 10 min each. */
    private inSpawnBackoff(lineId: string, now: number): boolean {
        const { failures, lastAt } = this.spawnFailuresInRow(lineId)
        if (failures === 0) return false
        const b = this.opts.spawnBackoffMs
        return now - lastAt < b[Math.min(failures, b.length) - 1]!
    }

    /**
     * A resident line that failed maxSpawnFailuresBeforeHold spawns in a row stops trying: a pause hold
     * (reason spawn_failed) and one fault in the inbox. Resume (web) lifts it. Returns true when held.
     */
    private holdAfterSpawnFailures(line: LineRow): boolean {
        const { failures } = this.spawnFailuresInRow(line.id)
        if (failures < this.opts.maxSpawnFailuresBeforeHold) return false
        const now = this.now()
        const holdId = randomUUID()
        this.store.insertHold({ id: holdId, line_id: line.id, reason: 'spawn_failed', by_actor: 'system:lines', force: 0, started_at: now, until_at: null, released_at: null })
        this.ev({ type: 'line_paused', lineId: line.id as never, data: { holdId, reason: 'spawn_failed', force: false } })
        this.spawnFault(line, failures, 'paused', holdId)
        return true
    }

    private async revive(line: LineRow, opts: { rebind?: boolean; /** The user pressed for it: no waiting after a failed try. */ byUser?: boolean } = {}): Promise<boolean> {
        const now = this.now()
        return this.write((tx) => {
            const fresh = this.store.line(line.id)
            if (!isActive(fresh) || this.store.activeSpawn(line.id)) return false
            if (this.isPaused(line.id, now)) return false // a paused line starts no session (AD-17)
            if (!this.autoSpawnAllowed(fresh) || (!opts.byUser && this.inSpawnBackoff(line.id, now))) return false
            const spec = this.store.spec(line.id)
            if (!spec || (spec.revive_lease_until && spec.revive_lease_until > now)) return false
            const placement = PlacementSchema.parse(JSON.parse(spec.placement))
            if (this.spawnFrozen(fresh, placement)) return false
            this.store.setSpecField(line.id, 'revive_lease_until', now + this.opts.reviveLeaseMs)
            // T11 / migration 19: the rebind intent is stored on the op, so a hub restart keeps it.
            return !!this.requestSpawnInTx(tx, fresh, placement, this.store.spawnAttempts(line.id) + 1, opts.rebind ? 'rebind' : null)
        })
    }

    /* ============================================================ recover */

    /** T6: sent before, and older than the CLI ledger keeps settled rounds: an "unknown" no longer proves it never ran. */
    private beyondLedger(r: RoundRow): boolean {
        return r.last_attempt_id !== null && this.now() - r.created_at > this.opts.ledgerRetentionMs
    }

    /** T1: the round changed while its evidence was read outside the transaction (sent, acked, started). */
    private roundMoved(before: RoundRow, now: RoundRow): boolean {
        return before.status !== now.status || before.acked_at !== now.acked_at || before.last_attempt_id !== now.last_attempt_id
    }

    /**
     * T3: a session came back (offline → online). A round left on it that was sent before and is not running
     * (a leftover 'received' of an earlier CLI process) is sent again at once with the same roundId, within
     * maxSendAttempts; the CLI's replay runs it. Past the cap or the ledger's retention, tick decides.
     */
    async onSessionBack(sessionId: string): Promise<void> {
        const r = this.store.activeRoundForSession(sessionId)
        if (!r || (r.status !== 'claimed' && r.status !== 'sent') || r.last_attempt_id === null) return
        if (r.attempts >= this.opts.maxSendAttempts || this.beyondLedger(r)) return
        await this.track(this.sendRound(r.id))
    }

    /** After a hub restart: resend claimed rounds, keep the rest for tick. Spawns wait for runner reconnects. */
    /**
     * R3: a claimed round that was injected at least once (the hub may have died before writing sent) is
     * caught up from the CLI ledger on the same roundId: received/running → ack, done/failed → settled.
     * Returns false when the ledger knows nothing (the caller resends with the same roundId).
     */
    private async catchUpClaimed(r: RoundRow): Promise<boolean> {
        if (r.status !== 'claimed' || r.last_attempt_id === null) return false
        const seen = await this.queryLedger(r)
        if (seen === 'received' || seen === 'running') {
            await this.onRoundAck(r.session_id, r.id, r.binding_version, seen)
            return true
        }
        if (seen === 'done' || seen === 'failed') {
            await this.settleByEvidence(r, seen)
            return true
        }
        return false
    }

    async recover(): Promise<{ resent: number }> {
        let resent = 0
        for (const r of this.store.openRounds()) {
            if (r.status === 'claimed') {
                // Ledger first, then the same roundId again — never a blind re-inject after a restart.
                if (await this.catchUpClaimed(r)) continue
                // T3: an offline session is not sent to (no attempt spent); tick and its return take it up.
                if (this.presence(r.session_id) === 'offline') continue
                // T6: sent before and older than the ledger keeps rounds: uncertain, not resent.
                if (this.beyondLedger(r)) {
                    await this.settleByEvidence(r, 'unknown', true)
                    continue
                }
                await this.track(this.sendRound(r.id))
                resent++
            }
        }
        for (const lineId of this.store.linesWithPending()) await this.track(this.dispatch(lineId))
        await this.drain()
        return { resent }
    }

    /* ======================================================= outbox actions */
    // Topics other contexts send to lines (shared/src/v2/outbox.ts). Each is idempotent on its key.

    /** line.remind: a notice into the line's own queue. */
    async remind(lineId: string, text: string, key: string): Promise<void> {
        await this.write((tx) => {
            const line = this.store.line(lineId)
            if (!isActive(line) || !LINE_KIND_REGISTRY[line.kind].holdsSession) return
            // Nobody reads a reminder on a dead or offline session; the monitor reminds again if still stuck.
            if (!line.current_session_id || this.presence(line.current_session_id) === 'offline') return
            // One unread reminder per line: a later one does not pile up behind it (scenario 12c: 72 in 73 hours).
            const unread = this.db
                .query<{ n: number }, [string]>(
                    `SELECT COUNT(*) AS n FROM line_queue q JOIN line_commands c ON c.id = q.command_id
                     WHERE q.destination_line_id = ? AND q.status = 'pending' AND q.kind = 'notice' AND c.actor_id = 'system:lines' AND c.request_id LIKE 'remind:%'`,
                )
                .get(line.id)!.n
            if (unread > 0) return
            const commandId = this.systemCommand('post', `remind:${key}`)
            if (this.db.query<{ n: number }, [string, string]>('SELECT COUNT(*) AS n FROM line_queue WHERE command_id = ? AND destination_line_id = ?').get(commandId, line.id)!.n > 0) return
            this.enqueueInTx(tx, { commandId, work: line, destination: line, control: line, sender: null, kind: 'notice', text, thread: null, scope: `private:${line.id}`, replyTarget: null, senderLabel: 'Matemind' })
        })
    }

    /**
     * The whole of line.revive (monitor patrol.queue_wait). A line without a session gets one; a session that only says it is
     * busy gets the words; one on a long turn gets a reminder. The rule writes ok when it hands this over, before anything
     * was done: when the words still wait afterwards, that is written down as a repair that did not work.
     */
    async wakeLine(lineId: string, why: string, key: string): Promise<boolean> {
        if (await this.reviveLine(lineId)) return true
        await this.dispatch(lineId)
        if (this.store.pendingFor(lineId, 1).length === 0) return true
        await this.remind(lineId, `[Matemind] ${why} Finish this turn to take them.`, `revive:${key}`)
        await this.write(() => {
            this.kernel.events.append({
                type: 'heal', lineId: lineId as never, actor: 'system:lines', dedupeKey: `revive_failed:${key}`,
                data: { ruleKey: 'patrol.queue_wait', action: 'revive_line', target: `line:${lineId}`, ok: false },
            })
        })
        return false
    }

    /** line.revive: start a new session for a line whose session is gone (single flight). */
    async reviveLine(lineId: string, opts: { evenIfAlive?: boolean } = {}): Promise<boolean> {
        const line = this.store.line(lineId)
        if (!isActive(line) || !LINE_KIND_REGISTRY[line.kind].holdsSession) return false
        // A live session (online, maybe on a long turn) is not replaced: only a line without a session, or
        // with an offline one, gets a new session. account.rebind passes evenIfAlive (the account is spent).
        if (!opts.evenIfAlive && line.current_session_id && this.presence(line.current_session_id) !== 'offline') return false
        return this.revive(line, { rebind: !!opts.evenIfAlive })
    }

    /** queue.settle: a queue item stuck in a round; decide by the CLI ledger (恢复决策表). */
    async settleQueueItem(queueId: string): Promise<'settled' | 'waiting' | 'uncertain' | 'resent' | 'noop'> {
        const q = this.store.queueItem(queueId)
        if (!q) return 'noop'
        // S9: a pending item that never got a round in 72 hours ends uncertain, and its sender is told;
        // lineUpdate op=resolve settles it from there.
        if (!q.round_id) {
            if (q.status !== 'pending') return 'noop'
            await this.write((tx) => {
                this.store.setQueueStatus([q.id], 'uncertain', this.now(), { error: 'no round in 72 hours' })
                this.noticeSenderInTx(tx, q, this.noticeText('uncertain', q.text, `Your message to line ${q.destination_line_id} has not been taken up for 72 hours. Check, then send it again if needed.`))
            })
            return 'uncertain'
        }
        const round = this.store.round(q.round_id)
        if (!round || (round.status !== 'claimed' && round.status !== 'sent' && round.status !== 'running')) return 'noop'
        const state = await this.queryLedger(round)
        return this.settleByEvidence(round, state, true)
    }

    /** delivery.resend: put a delivery's result into its upstream queue again. */
    async resendDelivery(deliveryId: string, key: string): Promise<void> {
        await this.write((tx) => {
            const d = this.store.delivery(deliveryId)
            if (!d?.to_line_id) return
            const to = this.store.line(d.to_line_id)
            const work = this.store.line(d.line_id)
            if (!isActive(to) || !work) return
            // Resend only when the current row is really lost (failed, canceled, returned or missing).
            const current = d.queue_id ? this.store.queueItem(d.queue_id) : null
            if (current && !['failed', 'canceled', 'returned'].includes(current.status)) return
            const commandId = this.systemCommand('deliver', `resend:${key}`)
            if (this.db.query<{ n: number }, [string, string]>('SELECT COUNT(*) AS n FROM line_queue WHERE command_id = ? AND destination_line_id = ?').get(commandId, to.id)!.n > 0) return
            const queueId = this.enqueueInTx(tx, { commandId, work, destination: to, control: to, sender: null, kind: 'result', text: d.text, thread: d.line_id, scope: `private:${to.id}`, replyTarget: null, senderLabel: this.store.spec(d.line_id)?.title ?? work.kind })
            this.db.query('UPDATE deliveries SET queue_id = ? WHERE id = ?').run(queueId, d.id)
        })
    }

    /**
     * inbox.answered: the user's decision goes to the line that waits for it. That one is over: to who answers for the thing now, with
     * the question, the answer, and that its line is closed (else an answer goes to a line the user has closed, and nobody
     * gets it). Once, wherever it went the first time.
     */
    async userAnswered(lineId: string, text: string, key: string): Promise<void> {
        await this.write((tx) => {
            const asked = this.store.line(lineId)
            if (!asked) return
            const line = isActive(asked) ? asked : this.heirOf(asked)
            // Nobody at all: said as an error, so that the outbox tries again and then puts a card before the user.
            if (!line) throw new Error(`nobody can take the answer of the user to line ${lineId}: it is closed, and its employee has no main line`)
            const dest = LINE_KIND_REGISTRY[line.kind].holdsSession ? line : this.store.line(this.store.spec(line.id)?.assignee_line_id ?? line.parent_id ?? '')
            if (!isActive(dest) || !LINE_KIND_REGISTRY[dest.kind].holdsSession) return
            const commandId = this.systemCommand('post', `answered:${key}`)
            if (this.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM line_queue WHERE command_id = ?').get(commandId)!.n > 0) return
            const words = line === asked ? text : `${text}${askedByClosed(asked.id, this.store.spec(asked.id)?.title)}`
            this.enqueueInTx(tx, { commandId, work: line, destination: dest, control: line, sender: null, kind: 'message', text: words, thread: line.id, scope: `private:${line.id}`, replyTarget: null, senderLabel: 'user' })
        })
    }

    /** Who answers for a thing that is over: the nearest open line above it, else the main line of its employee, else of the supervisor. */
    private heirOf(line: LineRow): LineRow | null {
        const above = this.store.ancestry(line.id).find((l) => l.id !== line.id && isActive(l) && LINE_KIND_REGISTRY[l.kind].holdsSession)
        if (above) return above
        const boss = this.supervisorId(), id = boss ? this.store.slotLine(this.kernel.namespace, boss, 'main') : null, main = this.mainOf(line.id) ?? (id ? this.store.line(id) : null)
        return isActive(main) ? main : null
    }

    /** round.inject: send (or resend) one round. */
    async injectRound(roundId: string): Promise<void> {
        await this.track(this.sendRound(roundId))
    }

    /** spawn.start: run one spawn operation. */
    async startSpawn(operationId: string): Promise<void> {
        await this.runSpawn(operationId)
    }

    /* ===================================================== employee main lines */

    /**
     * Every employee has a main line (migration rule: id line-main-<employee>, opening, no session,
     * coordinates {employee}, started on demand). Opens the missing ones; a main line that was closed or
     * failed by a fault (not by the employee being deleted) opens again. Idempotent; returns the line ids touched.
     */
    async ensureEmployeeMainLines(employees: { id: string; createdAt: number }[]): Promise<string[]> {
        const touched: string[] = []
        for (const e of employees) {
            const holder = this.store.slotLine(this.kernel.namespace, e.id, 'main')
            if (holder && isActive(this.store.line(holder))) continue
            await this.write((tx) => {
                const now = this.now()
                if (this.store.slotLine(this.kernel.namespace, e.id, 'main')) return
                const base = `line-main-${e.id}`
                const first = this.store.line(base)
                // T12: a closed or failed main line is terminal (LINE_STATE_MACHINE has no way back): a new main line
                // takes the slot under a new id; the old one keeps its history.
                const id = first && !isActive(first) && !this.isPaused(base, now) ? `${base}-${now.toString(36)}` : base
                const existing = this.store.line(id)
                // A held line (trial pause, spawn_failed) is left as it is: repair waits for resume.
                if (existing && this.isPaused(id, now)) return
                if (existing && isActive(existing)) {
                    this.store.claimSlot(this.kernel.namespace, e.id, 'main', id, now)
                } else if (existing) {
                    return // a terminal line under a new id: cannot happen (the id is new); never reopened
                } else {
                    this.store.insertLine({
                        id, namespace: this.kernel.namespace, kind: 'main', parent_id: null, root_id: id, depth: 0, upstream: 'system',
                        current_session_id: null, status: 'opening', status_version: 0, expected_delivery: 'none',
                        created_at: e.createdAt, updated_at: now, closed_at: null,
                    })
                    this.store.insertSpec({
                        line_id: id, namespace: this.kernel.namespace, employee_id: e.id, assignee_line_id: null, linked_ask_line_id: null,
                        successor_line_id: null, title: null, brief: null, goal: null, acceptance: null, lifetime: 'resident',
                        placement: (first && first.id !== id ? this.store.spec(first.id)?.placement : null) ?? '{}', coordinates: JSON.stringify({ employee: e.id }), deadline_at: null, timeout_notified_at: null,
                        revive_lease_until: null, final_delivery_id: null, group_id: null, legacy_ref: null,
                    })
                    this.store.claimSlot(this.kernel.namespace, e.id, 'main', id, now)
                    this.ev({ type: 'line_opened', lineId: id as never, data: { kind: 'main', parentId: null, by: 'system:lines' } })
                    tx.hook('line.open')
                    this.holdIfFrozenInTx(tx, id, now)
                }
                touched.push(id)
            })
        }
        return touched
    }

    /**
     * The instance is frozen (trial) when every other active main line carries an active 'trial' hold.
     * A main line opened or repaired then gets the same hold, so a late employee (the supervisor identity
     * adds at boot) cannot start a real session while the rest are frozen. No switch: the holds are the state.
     */
    /**
     * Frozen (trial): at least one other active main line, and every one carries an active 'trial' hold.
     * A main held only by other holds (a tester's manual pause) is left out: it is neither free nor trial.
     * MATEMIND_TRIAL_FROZEN=1 (kernel.flags.trialFrozen) freezes the instance whatever the holds say.
     */
    instanceFrozen(exceptLineId = ''): boolean {
        // The switch (kernel.flags.trialFrozen); the trial holds below are the lines' own fallback.
        // (One shared reading with the paid-call guard is being agreed with its owner; see S3.)
        if (this.kernel.flags.trialFrozen) return true
        const row = this.db
            .query<{ total: number; held: number }, [string, string]>(
                `SELECT COUNT(*) AS total, COALESCE(SUM(trial), 0) AS held FROM (
                    SELECT EXISTS (SELECT 1 FROM line_pause_holds h WHERE h.line_id = w.id AND h.reason = 'trial' AND h.released_at IS NULL) AS trial,
                           EXISTS (SELECT 1 FROM line_pause_holds h WHERE h.line_id = w.id AND h.released_at IS NULL) AS anyHold
                    FROM work_lines w WHERE w.namespace = ? AND w.kind = 'main' AND w.id <> ? AND w.status IN ('opening','running','blocked','delivered')
                 ) WHERE trial = 1 OR anyHold = 0`,
            )
            .get(this.kernel.namespace, exceptLineId)!
        return row.total > 0 && row.held === row.total
    }

    private holdIfFrozenInTx(tx: Tx, lineId: string, now: number): void {
        if (!this.instanceFrozen(lineId) || this.frozenExempt(lineId)) return
        this.holdForTrialInTx(tx, lineId, now)
    }

    private holdForTrialInTx(tx: Tx, lineId: string, now: number): void {
        if (this.db.query(`SELECT 1 FROM line_pause_holds WHERE line_id = ? AND reason = 'trial' AND released_at IS NULL`).get(lineId)) return
        const holdId = randomUUID()
        this.store.insertHold({ id: holdId, line_id: lineId, reason: 'trial', by_actor: 'system:lines', force: 0, started_at: now, until_at: null, released_at: null })
        this.ev({ type: 'line_paused', lineId: lineId as never, data: { holdId, reason: 'trial', force: false } })
        tx.hook('pause.hold')
    }

    /* ======================================================= small helpers */

    get namespace(): string {
        return this.kernel.namespace
    }

    nowMs(): number {
        return this.now()
    }

    /** Bind a session to a line that has none, or replace its session (system use: boot, resume). */
    async attachSession(lineId: string, sessionId: string, reason: 'open' | 'resume' | 'wake' = 'resume'): Promise<void> {
        const seen = await this.leftRoundEvidence(lineId, sessionId)
        await this.write((tx) => {
            const line = this.store.line(lineId)
            if (!isActive(line)) refuse('not_found', `Line ${lineId} is not active.`)
            if (line.current_session_id === sessionId) return
            if (!LINE_KIND_REGISTRY[line.kind].holdsSession) refuse('invalid_input', 'This line has no session.')
            this.settleLeftInTx(tx, line.id, sessionId, seen, 'the line moved to a new session') // T7
            this.bindInTx(tx, line, sessionId, reason)
        })
    }

    addMember(lineId: string, memberLineId: string, role: 'member' | 'listener' | 'observer' = 'member'): void {
        this.store.addMember(randomUUID(), lineId, memberLineId, role, this.now())
    }

    removeMember(lineId: string, memberLineId: string): void {
        this.store.removeMember(lineId, memberLineId, this.now())
    }

    line(id: string): LineRow | null {
        return this.store.line(id)
    }
}
