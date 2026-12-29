/**
 * Executor adapter port (ports and adapters). The line scheduler talks to sessions only
 * through this port. Adapters: claude, codex, gemini, … (one per agent), plus the drill fake.
 * See docs/v2/ARCHITECTURE.md §3.7.
 */
import type { LineId, MachineId, RoundId, SessionId } from './core'
import type { InjectRound, Placement, RoundLedgerState } from './line'
import type { LinePluginsMeta } from './plugins'

export interface SpawnRequest {
    /** Idempotency key handed to the runner. Same id twice = same session. */
    operationId: string
    lineId: LineId
    attempt: number
    placement: Placement
    /** The first message: how much memory there is to look up, and the handoff of a line that had a session. */
    statusPack: string
    /** Who this session is and the rules it works by: into the system prompt, so a compaction keeps them. */
    systemPrompt?: string
    /**
     * The line had a session before: its sessions, newest first. The executor takes the same conversation up again when it
     * can. Then the session gets neither statusPack nor handoff, and its identity comes with its first round.
     */
    resumeFrom?: SessionId[]
    /** What the line was doing, for a session that starts empty after all. Goes behind statusPack. */
    handoff?: string
}

export interface SpawnResult {
    sessionId: SessionId
    /** Only with resumeFrom: the same conversation went on, or why it could not. */
    resumed?: boolean
    notResumed?: string
}

export interface AliveSession {
    sessionId: SessionId
    operationId?: string
    lineId?: LineId
}

/**
 * Invariants:
 * E1 spawn is idempotent on operationId.
 * E2 inject is idempotent on roundId: the CLI ledger answers a repeat with its state, it does not run twice.
 * E3 abortRound only aborts when (roundId, bindingVersion) match the running round; a late abort is a no-op.
 * E4 No method throws for "session gone"; it returns/rejects with ExecutorGoneError so callers can rebind.
 */
export interface ExecutorPort {
    spawn(req: SpawnRequest): Promise<SpawnResult>
    listAlive(machineId: MachineId): Promise<AliveSession[]>
    /**
     * opts.systemPrompt: identity and rules for a session that has not had them (it did not start through spawn), or whose
     * plugins changed since. opts.plugins: what the plugins of the line ask of the session, with every round.
     */
    inject(sessionId: SessionId, round: InjectRound, opts?: { systemPrompt?: string; plugins?: LinePluginsMeta }): Promise<void>
    queryRound(sessionId: SessionId, roundId: RoundId): Promise<RoundLedgerState>
    abortRound(sessionId: SessionId, roundId: RoundId, bindingVersion: number): Promise<void>
    archive(sessionId: SessionId): Promise<void>
}

export class ExecutorGoneError extends Error {
    constructor(public readonly sessionId: string) {
        super(`session gone: ${sessionId}`)
        this.name = 'ExecutorGoneError'
    }
}

/** Registry key = Placement.agent. */
export interface ExecutorAdapterFactory {
    readonly agent: string
    create(): ExecutorPort
}

/** Clock port. Real clock in production, virtual clock in drills (/__drill/clock/advance). */
export interface ClockPort {
    now(): number
}
