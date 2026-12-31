/**
 * Kernel ports shared by all hub v2 contexts. Each context depends on these interfaces,
 * never on another context's internals (dependency rule, docs/v2/protocols/outbox-and-dependencies.md).
 */
import type { Database } from 'bun:sqlite'
import type {
    Actor,
    ClockPort,
    EventLogPort,
    ExecutorPort,
    HealAction,
    InboxItem,
    JudgePort,
    EmbeddingPort,
    Predicate,
    Refusal,
    DrillHookPort,
    LinePluginsMeta,
    LivenessPort,
    SchedulerPort,
} from '@matemind/protocol/v2'
import type { Registry } from './registry'
import type { InstanceFlags } from './flags'

/** Transactional outbox. enqueue() must run inside the caller's transaction. */
export interface OutboxPort {
    enqueue(topic: string, payload: unknown, opts?: { id?: string; delayMs?: number }): string
}

/** Handler for one outbox topic. Must be idempotent on the outbox row id. */
export type OutboxHandler = (payload: unknown, meta: { id: string; attempt: number }) => Promise<void>

/** Inbox writer (attention gate). Upserts by dedupeKey while the item is open. */
export interface InboxPort {
    put(item: Omit<InboxItem, 'id' | 'status' | 'count' | 'createdAt' | 'updatedAt' | 'namespace'> & { namespace?: string }): string
    /**
     * Marks the open item with this dedupeKey done (the thing it reported is fixed). False when none is open.
     * Optional so that collectors (memory's MemoryInboxCollector) keep compiling; the kernel's SqlInbox has it.
     */
    settle?(dedupeKey: string, namespace?: string): boolean
    /**
     * The same for the open hand-ins and alerts of lines that are over, in the caller's transaction. Not alerts that only name such a
     * line and are about something else (an account, a machine, a leftover). keepRuns: not those about a scheduled run either.
     */
    settleLines?(lineIds: string[], opts?: { keepRuns?: boolean }): number
}

/** Memory injection renderer, used by the line scheduler when it spawns a session. */
export interface StatusPackPort {
    render(lineId: string): Promise<string>
    /** The standing rules of this line (the user's, the employee's, the domain's), for the system prompt. */
    rules?(lineId: string, opts?: { /** Only to compare: no use is booked. */ preview?: boolean }): Promise<string>
    /** What changed since a session was told its rules (had) and cannot wait for the night (memory/news.ts). */
    news?(lineId: string, had: string, since: number): Promise<{ added: string[]; gone: string[] }>
    /** The rules of a project the user turned to in this round, once in a dialogue. '' = none. The same round gets the same note. */
    roundNote?(lineId: string, roundId: string): string
}

/** The system prompt a session of this line starts with: identity and standing rules. Provided by the identity context. */
export interface StartPromptPort {
    render(lineId: string, opts?: { preview?: boolean }): Promise<string>
    /** As StatusPackPort.news, with what is new in SOUL.md and AGENTS.md and keeps harm away. */
    news?(lineId: string, had: string, since: number): Promise<{ added: string[]; gone: string[] }>
}

/** Who answers for what (identity context; read from the files of the employees). */
export interface DutiesPort {
    people(): import('../plan/areas').Person[]
    /** The user moved a thing with these words from one employee to another. Never fails the move. */
    moved(words: string, from: string | null, to: string): void
}

/** Plugins of the work line (plugins context). Absent: every line works the plain way. */
export interface LinePluginsPort {
    /** How work is done on this line, for the system prompt. [] = the plain way. */
    start(lineId: string): string[]
    /** What the session has to keep, sent with every round. A scheduled run in a dialogue has rules of its own. */
    meta(lineId: string, round?: 'words' | 'schedule'): LinePluginsMeta
}

/** The check before ask_user reaches the inbox (desk context). null = ask the user; a Refusal = the employee goes on without. */
export interface AskGatePort {
    check(caller: Actor, input: { question: string; options: { id: string; label: string; recommended?: boolean }[]; force?: boolean; force_reason?: string; request_id: string }): Promise<Refusal | null>
    /** The question stands. What its employee reads when the user had said something in this item before; null: nothing. */
    asked(caller: Actor, inboxItemId: string, input?: { question: string; options: { label: string }[] }): Refusal | null
    /** Takes an answered decision back everywhere it went: the line that read it, the memory it changed. */
    takeBack(inboxItemId: string): Promise<{ ok: true } | Refusal>
}

/** News for a line that is not worth waking it. The same round gets the same note, also when it is sent again. */
export interface RoundNotesPort {
    note(lineId: string, roundId: string): string
}

/** The lines with a question to the user that is open and not put aside (desk context), for where an item stands. */
export interface OpenAsksPort {
    /** The lines that wait for the user now. `soon`: also those whose question goes to the user a little later (desk/fresh.ts). */
    lines(soon?: 'soon'): string[]
}

/** Everything a context gets at boot. Built once in hub/src/v2/boot.ts. */
export interface V2Kernel {
    db: Database
    clock: ClockPort
    namespace: string
    /** Instance switches. Lines must not fire schedules when flags.schedulesPaused. */
    flags: InstanceFlags
    events: EventLogPort
    outbox: OutboxPort
    inbox: InboxPort
    executors: Registry<ExecutorPort>
    outboxHandlers: Registry<OutboxHandler>
    predicates: Registry<Predicate>
    heals: Registry<HealAction>
    judge: JudgePort
    embeddings: EmbeddingPort
    statusPack: StatusPackPort
    startPrompt?: StartPromptPort
    linePlugins?: LinePluginsPort
    /** Provided by the identity context. */
    duties?: DutiesPort
    /** Provided by the lines module. Socket layer and drills both call into it. */
    scheduler: SchedulerPort
    /** Provided by the lines module (v1 session cache); the drill module overrides it. */
    liveness: LivenessPort
    /** Provided by the desk module. Absent: every question goes to the user. */
    askGate?: AskGatePort
    /** Provided by the desk module: what goes along with the next round of a line. It never starts one. */
    roundNotes?: RoundNotesPort
    /** Provided by the desk module. Absent: nothing is asked. */
    openAsks?: OpenAsksPort
    /** No-op in production; the drill module replaces it when MATEMIND_DRILL=1. */
    drillHook: DrillHookPort
}

/**
 * A bounded-context module. Each context exports one from `hub/src/v2/<ctx>/module.ts`.
 * boot.ts installs them in order; a module registers routes, MCP tools, registry entries
 * and background jobs. It never reaches into another module.
 */
export interface V2Module {
    name: string
    install(kernel: V2Kernel, wiring: V2Wiring): void | Promise<void>
}

export interface V2Wiring {
    router: import('../api/router').V2Router
    mcp: import('../api/mcp').McpRouter
    /** Background loop: called by the kernel ticker (or /__drill/tick) with the current time. */
    onTick(name: string, fn: (now: number) => Promise<void> | void): void
    /** Late-bound ports a module provides to others (e.g. memory provides statusPack). A later module may override (drill installs last). */
    provide<K extends 'statusPack' | 'startPrompt' | 'judge' | 'embeddings' | 'scheduler' | 'liveness' | 'drillHook' | 'askGate' | 'roundNotes' | 'openAsks' | 'linePlugins' | 'duties'>(port: K, impl: V2Kernel[K]): void
}
