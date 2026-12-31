/**
 * Work line context: Line, Round, QueueItem, PauseHold and their explicit state machines.
 * See docs/v2/ARCHITECTURE.md §3.1.
 */
import { z } from 'zod'
import {
    assertNever,
    EmployeeIdSchema,
    EpochMsSchema,
    LineIdSchema,
    MachineIdSchema,
    QueueIdSchema,
    RoundIdSchema,
    SessionIdSchema,
    type EmployeeId,
    type EpochMs,
    type LineId,
    type MachineId,
    type QueueId,
    type RoundId,
    type SessionId,
} from './core'
import { CoordinateSetSchema, type CoordinateSet } from './coordinates'

/* ------------------------------------------------------------------ kinds */

export const LINE_KINDS = [
    'main', // an employee's resident main line (slot "main")
    'key', // an employee's resident key line (slot "key:<name>")
    'session', // a user-opened plain session
    'clone', // a parallel worker opened by a line
    'task', // a task lead line
    'subtask', // a task execution line, opened by the task lead only
    'review', // a task review line, opened by the task lead only
    'chat', // a group chat line (shared context, no own session)
    'ask', // light: a question to another line, waits for an answer
    'tell', // light: a one-way message, no answer
    'run', // a scheduled run with its own session
    'run_light', // a scheduled run injected into an existing line
] as const
export type LineKind = (typeof LINE_KINDS)[number]
export const LineKindSchema = z.enum(LINE_KINDS)

/**
 * Registry of line kinds (open-closed: add a kind = add one entry + one enum value).
 * Code must read behavior from here, never branch on kind names directly.
 */
export interface LineKindSpec {
    /** The line owns a session (current_session_id may be set). */
    holdsSession: boolean
    /** Light lines start in `running`, never spawn, and live on their assignee's session. */
    light: boolean
    /** Resident lines never auto-close and never enter `delivered`. */
    resident: boolean
    /** Slot the line claims on its employee, if any. */
    slot: 'main' | 'key' | null
    /** Which delivery the opener expects by default. */
    defaultExpected: ExpectedDelivery
    /** Only a line of one of these kinds may open this kind. null = any caller. */
    openableBy: readonly (LineKind | 'user' | 'schedule' | 'system')[] | null
}

export const LINE_KIND_REGISTRY: { readonly [K in LineKind]: LineKindSpec } = {
    main: { holdsSession: true, light: false, resident: true, slot: 'main', defaultExpected: 'none', openableBy: ['system', 'user'] },
    key: { holdsSession: true, light: false, resident: true, slot: 'key', defaultExpected: 'none', openableBy: ['system', 'user', 'main'] },
    session: { holdsSession: true, light: false, resident: false, slot: null, defaultExpected: 'none', openableBy: ['user'] },
    clone: { holdsSession: true, light: false, resident: false, slot: null, defaultExpected: 'result', openableBy: null },
    task: { holdsSession: true, light: false, resident: false, slot: null, defaultExpected: 'report', openableBy: null },
    subtask: { holdsSession: true, light: false, resident: false, slot: null, defaultExpected: 'result', openableBy: ['task'] },
    review: { holdsSession: true, light: false, resident: false, slot: null, defaultExpected: 'result', openableBy: ['task'] },
    chat: { holdsSession: false, light: true, resident: true, slot: null, defaultExpected: 'none', openableBy: ['user', 'system'] },
    ask: { holdsSession: false, light: true, resident: false, slot: null, defaultExpected: 'answer', openableBy: null },
    tell: { holdsSession: false, light: true, resident: false, slot: null, defaultExpected: 'none', openableBy: null },
    run: { holdsSession: true, light: false, resident: false, slot: null, defaultExpected: 'result', openableBy: ['schedule', 'system'] },
    run_light: { holdsSession: false, light: true, resident: false, slot: null, defaultExpected: 'result', openableBy: ['schedule', 'system'] },
}

/** Maximum depth of a line tree (root = depth 0). Deeper opens are refused with code depth_exceeded. */
export const MAX_LINE_DEPTH = 3

export const EXPECTED_DELIVERIES = ['none', 'result', 'report', 'answer'] as const
export type ExpectedDelivery = (typeof EXPECTED_DELIVERIES)[number]

export const LINE_UPSTREAMS = ['line', 'user', 'schedule', 'system'] as const
export type LineUpstream = (typeof LINE_UPSTREAMS)[number]

/* ------------------------------------------------------- line state machine */

/** Pause is NOT a status. It is a PauseHold record that applies to the line and all descendants. */
export const LINE_STATUSES = ['opening', 'running', 'blocked', 'delivered', 'closed', 'failed'] as const
export type LineStatus = (typeof LINE_STATUSES)[number]
export const LineStatusSchema = z.enum(LINE_STATUSES)
export const LINE_ACTIVE_STATUSES: readonly LineStatus[] = ['opening', 'running', 'blocked', 'delivered']
export const LINE_TERMINAL_STATUSES: readonly LineStatus[] = ['closed', 'failed']

export const LINE_TRANSITIONS = [
    'bound', // spawn bound a session (opening → running)
    'block', // waiting on user or dependency
    'unblock',
    'deliver', // final delivery accepted as candidate
    'rework', // upstream rejected the delivery
    'accept', // upstream accepted the delivery
    'close',
    'fail',
    'reopen', // the user goes on with a finished item; clone, task and a run of a schedule
] as const
export type LineTransition = (typeof LINE_TRANSITIONS)[number]

/**
 * Explicit transition table. Missing cell = refused with code invalid_transition.
 * Resident kinds never take `deliver` to `delivered`: the scheduler keeps them `running`
 * (see LINE_KIND_REGISTRY.resident), which `resolveLineTransition` enforces.
 */
export const LINE_STATE_MACHINE: { readonly [S in LineStatus]: Partial<Record<LineTransition, LineStatus>> } = {
    // deliver: an item of the user that 小哈 answered at once (QUICK_HOLD) is handed in before it had a session.
    opening: { bound: 'running', fail: 'failed', close: 'closed', deliver: 'delivered' },
    running: { block: 'blocked', deliver: 'delivered', close: 'closed', fail: 'failed', bound: 'running' },
    blocked: { unblock: 'running', deliver: 'delivered', close: 'closed', fail: 'failed', bound: 'blocked' },
    // deliver again: one more word after the hand-in (from the user, or from its own employee at most FOLLOW_UPS times, talk.ts); the newer delivery takes the place of the first.
    delivered: { deliver: 'delivered', rework: 'running', accept: 'closed', close: 'closed', fail: 'failed', bound: 'delivered' },
    closed: { reopen: 'running' },
    failed: {},
}

/**
 * What the user can go on with after it was closed. Not a session (it has no folder and no brief of its own to start from), and not
 * a part of a task (subtask, review): its lead has moved on.
 */
export const REOPENS: readonly LineKind[] = ['clone', 'task', 'run']

export function resolveLineTransition(kind: LineKind, from: LineStatus, t: LineTransition): LineStatus | null {
    const spec = LINE_KIND_REGISTRY[kind]
    if (spec.resident && (t === 'deliver' || t === 'accept')) return from === 'closed' || from === 'failed' ? null : from
    if (t === 'reopen' && !REOPENS.includes(kind)) return null
    return LINE_STATE_MACHINE[from][t] ?? null
}

/** Light lines start in running; others start in opening. */
export function initialLineStatus(kind: LineKind): LineStatus {
    return LINE_KIND_REGISTRY[kind].light ? 'running' : 'opening'
}

/* ------------------------------------------------------------------ entity */

/** Thinking effort of a session (the CLI's thinkEffort). */
export const THINK_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkEffort = (typeof THINK_EFFORTS)[number]

export const PlacementSchema = z.object({
    machineId: MachineIdSchema.optional(),
    directory: z.string().optional(),
    worktree: z.boolean().default(false),
    accountPool: z.string().optional(),
    agent: z.string().default('claude'), // executor adapter key, see ExecutorRegistry
    model: z.string().optional().describe('haiku | sonnet | opus | fable | codex | gemini (the newest of it), or a full model id; it also says which program runs. Default: the model of the employee.'),
    effort: z.enum(THINK_EFFORTS).optional(), // from the employee's settings unless the line sets it
    account: z.string().max(200).optional(), // the Claude account to start on, by its mail address (each machine has its own ids). It cannot be used there = the usual one
    renew: z.boolean().optional(), // model or effort changed under a session: the next words start another one
})
/** what one item runs with. Absent = leave it; null = as its employee is set. */
export const RunWithSchema = z.object({
    model: z.string().min(1).max(80).regex(/^[\w.[\]:-]+$/).nullable().optional(),
    effort: z.enum(THINK_EFFORTS).nullable().optional(),
    account: z.string().min(1).max(200).nullable().optional(), // Placement.account
})
export type RunWith = z.infer<typeof RunWithSchema>
export type Placement = z.infer<typeof PlacementSchema>

export interface Line {
    id: LineId
    namespace: string
    kind: LineKind
    parentId: LineId | null
    rootId: LineId
    upstream: LineUpstream
    status: LineStatus
    statusVersion: number
    expectedDelivery: ExpectedDelivery
    currentSessionId: SessionId | null
    createdAt: EpochMs
    updatedAt: EpochMs
    closedAt: EpochMs | null
}

/** Optional attributes of a line (split table line_specs). */
export interface LineSpec {
    lineId: LineId
    /** Owner (AD-35). Every line has one: a root line's owner is its employee (主管 when nobody was picked); a child line inherits its root's owner. Typed nullable until */
    employeeId: EmployeeId | null
    assigneeLineId: LineId | null
    linkedAskLineId: LineId | null
    successorLineId: LineId | null
    title: string | null
    brief: string | null
    goal: string | null
    acceptance: string | null
    lifetime: 'once' | 'resident'
    placement: Placement
    coordinates: CoordinateSet
    deadlineAt: EpochMs | null
    timeoutNotifiedAt: EpochMs | null
    finalDeliveryId: string | null
    groupId: string | null
    legacyRef: string | null
}

export const LineSchema = z.object({
    id: LineIdSchema,
    namespace: z.string(),
    kind: LineKindSchema,
    parentId: LineIdSchema.nullable(),
    rootId: LineIdSchema,
    upstream: z.enum(LINE_UPSTREAMS),
    status: LineStatusSchema,
    statusVersion: z.number().int().nonnegative(),
    expectedDelivery: z.enum(EXPECTED_DELIVERIES),
    currentSessionId: SessionIdSchema.nullable(),
    createdAt: EpochMsSchema,
    updatedAt: EpochMsSchema,
    closedAt: EpochMsSchema.nullable(),
})

export const LineSpecSchema = z.object({
    lineId: LineIdSchema,
    employeeId: EmployeeIdSchema.nullable(),
    assigneeLineId: LineIdSchema.nullable(),
    linkedAskLineId: LineIdSchema.nullable(),
    successorLineId: LineIdSchema.nullable(),
    title: z.string().nullable(),
    brief: z.string().nullable(),
    goal: z.string().nullable(),
    acceptance: z.string().nullable(),
    lifetime: z.enum(['once', 'resident']),
    placement: PlacementSchema,
    coordinates: CoordinateSetSchema,
    deadlineAt: EpochMsSchema.nullable(),
    timeoutNotifiedAt: EpochMsSchema.nullable(),
    finalDeliveryId: z.string().nullable(),
    groupId: z.string().nullable(),
    legacyRef: z.string().nullable(),
})

/* ------------------------------------------------------------- pause hold */

/**
 * Pause rules (docs/v2/protocols/lines-write-and-pause.md).
 * A pause cascades to the whole subtree. While paused:
 * (a) no new spawn starts; an op registered but not yet handed to the executor stays `requested`
 *     and is sent after resume, without using an attempt.
 * (b) a session handed to the runner before the pause that returns during it is NOT bound:
 *     the op becomes `stopped`, the session is archived, and resume starts a new one.
 * (c) no round is claimed or injected; a round already in flight may finish and its delivery is accepted.
 * (d) main-line repair, revive and tick retries skip paused lines.
 * (e) a line closed while paused archives its bound session.
 * A resident line (main, key) that fails to spawn 5 times in a row gets a pause with
 * reason='spawn_failed' and a fault in the inbox (AD-31).
 */
export interface PauseHold {
    id: string
    lineId: LineId // origin only; descendants are paused through the ancestor chain
    reason: string
    byActor: string
    force: boolean
    startedAt: EpochMs
    untilAt: EpochMs | null
    releasedAt: EpochMs | null
}

/* ---------------------------------------------------------------- binding */

export const BINDING_REASONS = ['open', 'account', 'compact', 'resume', 'wake', 'retry', 'close'] as const
export type BindingReason = (typeof BINDING_REASONS)[number]

export interface LineBinding {
    lineId: LineId
    sessionId: SessionId
    version: number
    reason: BindingReason
    boundAt: EpochMs
    unboundAt: EpochMs | null
}

/* ---------------------------------------------------------- spawn operation */

export const SPAWN_STATUSES = ['requested', 'started', 'bound', 'failed', 'abandoned', 'stopped'] as const
export type SpawnStatus = (typeof SPAWN_STATUSES)[number]
export const SPAWN_STATE_MACHINE: { readonly [S in SpawnStatus]: readonly SpawnStatus[] } = {
    requested: ['started', 'failed', 'abandoned'],
    started: ['bound', 'failed', 'abandoned', 'stopped'],
    bound: ['stopped'],
    failed: [],
    abandoned: [],
    stopped: [],
}

/* ------------------------------------------------------------------ round */

/**
 * A round is one injection into one session. Execution gate: at most one active round
 * per session AND per destination line (unique partial indexes in schema).
 */
export const ROUND_STATUSES = ['claimed', 'sent', 'running', 'completed', 'failed', 'aborted', 'uncertain', 'resolved'] as const
export type RoundStatus = (typeof ROUND_STATUSES)[number]
export const RoundStatusSchema = z.enum(ROUND_STATUSES)
export const ROUND_ACTIVE_STATUSES: readonly RoundStatus[] = ['claimed', 'sent', 'running']

export const ROUND_STATE_MACHINE: { readonly [S in RoundStatus]: readonly RoundStatus[] } = {
    // claimed → running / completed: a valid roundAck or ready proves the inject reached the CLI before the hub
    // wrote sent (crash window). claimed → uncertain: the claim lease ran out and the CLI ledger
    // says received or running, but no ready ever came.
    claimed: ['sent', 'aborted', 'failed', 'running', 'completed', 'uncertain'],
    sent: ['sent', 'running', 'completed', 'failed', 'aborted', 'uncertain'], // sent→sent = resend with same roundId
    running: ['completed', 'failed', 'aborted', 'uncertain'],
    completed: [],
    failed: [],
    aborted: [],
    uncertain: ['resolved'],
    resolved: [],
}

export function canRoundTransition(from: RoundStatus, to: RoundStatus): boolean {
    return ROUND_STATE_MACHINE[from].includes(to)
}

export const ROUND_OUTCOMES = ['success', 'failed', 'aborted'] as const
export type RoundOutcome = (typeof ROUND_OUTCOMES)[number]

/** Batch key. Only items with equal destination, scope and replyTarget join one round. */
export type RoundScope = `chat:${string}` | `private:${string}` | `run:${string}`

export interface Round {
    id: RoundId
    namespace: string
    destinationLineId: LineId
    sessionId: SessionId
    bindingVersion: number
    scope: RoundScope
    status: RoundStatus
    attempts: number
    lastAttemptId: string | null
    leaseUntil: EpochMs | null
    outcome: RoundOutcome | null
    turnMessageId: string | null
    createdAt: EpochMs
    sentAt: EpochMs | null
    ackedAt: EpochMs | null
    finishedAt: EpochMs | null
}

/** One item inside an injected round. Wire format to the CLI. */
export const RoundItemSchema = z.object({
    queueId: QueueIdSchema,
    workLineId: LineIdSchema,
    kind: z.enum(['message', 'ask', 'tell', 'result', 'deliver', 'trigger', 'notice']),
    thread: z.string().optional(),
    replyTarget: z.string().optional(),
    from: z.string().optional(), // display name of the sender
    deliveryId: z.string().optional(), // a result that can be accepted or reworked: its number
    text: z.string(),
})
export type RoundItem = z.infer<typeof RoundItemSchema>

export const InjectRoundSchema = z.object({
    roundId: RoundIdSchema,
    attemptId: z.string(),
    bindingVersion: z.number().int().nonnegative(),
    items: z.array(RoundItemSchema).min(1),
    /** 'line' = what the session says at the end of this round goes to another line, not to the user (hub/src/v2/lines/readBy.ts). Absent: the user, or not known. */
    readBy: z.literal('line').optional().catch(undefined),
})
export type InjectRound = z.infer<typeof InjectRoundSchema>

/** CLI → hub. The CLI writes "received" to its local round ledger before it acts. */
export const RoundAckSchema = z.object({
    sessionId: SessionIdSchema,
    roundId: RoundIdSchema,
    bindingVersion: z.number().int().nonnegative(),
    state: z.enum(['received', 'running', 'done']),
})
export type RoundAck = z.infer<typeof RoundAckSchema>

/** CLI → hub at turn end. Hub updates only when roundId, session and version all match. */
export const RoundReadySchema = z.object({
    sessionId: SessionIdSchema,
    roundId: RoundIdSchema.nullable(),
    bindingVersion: z.number().int().nonnegative(),
    outcome: z.enum(ROUND_OUTCOMES),
    turnMessageId: z.string(),
    /** Failed because no account has quota: when one has again (ms, null = not known). The items wait in the queue until then. */
    quota: z.object({ resetsAt: z.number().nullable() }).optional(),
    // absent = not known. Never default to false: an aborted round whose tools
    // may have run must go uncertain, not back to pending.
    executedTools: z.boolean().optional(),
})
export type RoundReady = z.infer<typeof RoundReadySchema>

export type RoundLedgerState = 'unknown' | 'received' | 'running' | 'done' | 'failed'

/* ------------------------------------------------------------ queue item */

export const QUEUE_KINDS = ['message', 'ask', 'tell', 'result', 'deliver', 'trigger', 'notice'] as const
export type QueueKind = (typeof QUEUE_KINDS)[number]

export const QUEUE_STATUSES = ['pending', 'enqueued', 'running', 'completed', 'failed', 'uncertain', 'returned', 'canceled'] as const
export type QueueStatus = (typeof QUEUE_STATUSES)[number]
export const QUEUE_STATE_MACHINE: { readonly [S in QueueStatus]: readonly QueueStatus[] } = {
    pending: ['enqueued', 'canceled', 'returned', 'uncertain'], // → uncertain: the 72 h backstop (C2)
    // → pending when the round is aborted; → completed / uncertain when the round goes sent → completed (lost
    // running ack) or sent → uncertain (no ack after 3 resends). Joint table: docs/v2/protocols/injection.md.
    enqueued: ['running', 'pending', 'canceled', 'failed', 'completed', 'uncertain'],
    running: ['completed', 'failed', 'uncertain', 'pending', 'canceled'], // → canceled: the user pressed 停下
    completed: [],
    failed: [],
    uncertain: ['completed', 'pending', 'canceled'],
    returned: [],
    canceled: [],
}

/** One delivery of one logical message to one recipient. Three relations: work, destination, control. */
export interface QueueItem {
    id: QueueId
    namespace: string
    commandId: string
    workLineId: LineId // which work this belongs to
    destinationLineId: LineId // which line's session executes it
    controlLineId: LineId // whose pause / close governs it
    senderLineId: LineId | null
    scope: RoundScope
    replyTarget: string | null
    thread: string | null
    kind: QueueKind
    text: string
    status: QueueStatus
    roundId: RoundId | null
    createdAt: EpochMs
    updatedAt: EpochMs
    completedAt: EpochMs | null
    error: string | null
}

/* -------------------------------------------------------- command (idempotency) */

export const COMMAND_OPERATIONS = ['line_open', 'post', 'deliver', 'update', 'pause', 'resume'] as const
export type CommandOperation = (typeof COMMAND_OPERATIONS)[number]

/* ----------------------------------------------------------------- slots */

export type SlotKey = 'main' | `key:${string}`

export function exhaustiveLineKind(kind: LineKind): LineKind {
    switch (kind) {
        case 'main':
        case 'key':
        case 'session':
        case 'clone':
        case 'task':
        case 'subtask':
        case 'review':
        case 'chat':
        case 'ask':
        case 'tell':
        case 'run':
        case 'run_light':
            return kind
        default:
            return assertNever(kind, 'line kind')
    }
}

export type { EmployeeId, LineId, MachineId, QueueId, RoundId, SessionId }
