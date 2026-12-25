/**
 * Executor adapter over the v1 session layer (sync engine + runner RPC). One instance per agent
 * (claude, codex, …); registered by the hub glue as kernel.executors.register(agent, adapter).
 *
 * - spawn: v1 'spawn-happy-session'. The v1 runner has no operationId, so idempotency is kept here
 *   per hub process (operationId → session id). A hub restart loses that map; the scheduler then
 *   abandons the op on lease expiry and stops any late session it learns about.
 * - inject: a user message whose text is the rendered round and whose meta carries the round.
 * - queryRound / abortRound: CLI RPCs 'round-query' / 'round-abort' (the CLI matches round + version).
 */
import { modelForStart, ExecutorGoneError, type AliveSession, type ExecutorPort, type InjectRound, type MachineId, type RoundLedgerState, type SessionId, type SpawnRequest, type SpawnResult } from '@matemind/protocol/v2'

/** The part of the v1 sync engine this adapter needs. The hub glue passes the real engine. */
export interface V1SessionLayer {
    spawnSession(machineId: string, directory: string, agent: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode', model?: string, effort?: ThinkEffort, account?: string): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }>
    /** Take the Claude conversation of an earlier session up again (from: newest first). Error = it cannot, and why. */
    resumeSession?(from: string[], machineId: string, directory: string, model?: string, effort?: ThinkEffort, account?: string): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }>
    /** trusted.systemPrompt: the system prompt for the CLI. The hub drops meta.appendSystemPrompt of any message; only this sets it. */
    sendMessage(sessionId: string, payload: { text: string; sentFrom?: 'webapp'; meta?: Record<string, unknown> }, trusted?: { systemPrompt?: string }): Promise<void>
    roundRpc(sessionId: string, method: 'round-query' | 'round-abort' | 'abort', params: unknown): Promise<unknown>
    archiveSession(sessionId: string): Promise<void>
    sessionExists(sessionId: string): boolean
    /** The sessions a runner tracks now (hub ids); null when it cannot tell. Without it listAlive knows nothing. */
    runnerSessions?(machineId: string): Promise<string[] | null>
    /** Fallbacks when the placement names no machine or directory. */
    defaultPlacement(): { machineId: string; directory: string } | null
}

import { spawnOutcomeUnknown } from '../errors'

const LEDGER_STATES: readonly RoundLedgerState[] = ['unknown', 'received', 'running', 'done', 'failed']

/** the thinking level a session starts with (Placement.effort). */
type ThinkEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const AGENTS = ['claude', 'codex', 'cursor', 'gemini', 'opencode'] as const
type Agent = (typeof AGENTS)[number]

/** The page hides messages that begin like this: they are for the session, the user did not say them. */
const START_LINE = '## 记忆（带上了 0 条）'

export class V1SessionExecutor implements ExecutorPort {
    private readonly spawned = new Map<string, Promise<SpawnResult>>()

    constructor(
        private readonly v1: V1SessionLayer,
        private readonly render: (round: InjectRound) => string,
    ) {}

    spawn(req: SpawnRequest): Promise<SpawnResult> {
        const hit = this.spawned.get(req.operationId)
        if (hit) return hit
        const p = (async () => {
            const fallback = this.v1.defaultPlacement()
            const machineId = req.placement.machineId ?? fallback?.machineId
            // The default folder is a folder of the default machine: never used on another machine (it may not exist).
            const directory = req.placement.directory ?? (!req.placement.machineId || req.placement.machineId === fallback?.machineId ? fallback?.directory : undefined)
            if (!machineId) throw new Error('no machine or directory for the new session')
            if (!directory) throw new Error(`no folder for the new session on machine ${machineId}; set the employee folder`)
            const agent: Agent = (AGENTS as readonly string[]).includes(req.placement.agent) ? (req.placement.agent as Agent) : 'claude'
            let notResumed: string | undefined
            if (req.resumeFrom?.length) {
                const back = agent === 'claude' && this.v1.resumeSession
                    ? await this.v1.resumeSession(req.resumeFrom, machineId, directory, modelForStart(req.placement.model, req.placement.effort), req.placement.effort, req.placement.account)
                    : { type: 'error' as const, message: `${agent} 不支持接着原来的对话` }
                if (back.type === 'success') {
                    this.opOf.set(back.sessionId, req.operationId)
                    return { sessionId: back.sessionId as SessionId, resumed: true }
                }
                // It may have started all the same: a second session next to it is worse than another try.
                if (spawnOutcomeUnknown(back.message)) throw new Error(back.message)
                notResumed = back.message
            }
            const res = await this.v1.spawnSession(machineId, directory, agent, modelForStart(req.placement.model, req.placement.effort), req.placement.effort, req.placement.account)
            if (res.type !== 'success') throw new Error(res.message)
            // The start context. It is not a round: no ledger, no ready match. Claude and Codex take identity and
            // rules as their own instructions (a compaction keeps them), Gemini in front of its first words: the CLI does that.
            // The other agents have no such field, so they read them in the message.
            const system = req.systemPrompt?.trim() ?? '', own = agent === 'claude' || agent === 'codex' || agent === 'gemini'
            const text = [own ? '' : system, req.statusPack.trim(), req.handoff?.trim() ?? ''].filter(Boolean).join('\n\n') || (system ? START_LINE : '')
            if (text) await this.v1.sendMessage(res.sessionId, { text, sentFrom: 'webapp', meta: { source: 'status-pack' } }, system && own ? { systemPrompt: system } : undefined)
            this.opOf.set(res.sessionId, req.operationId)
            return { sessionId: res.sessionId as SessionId, ...(notResumed ? { resumed: false, notResumed } : {}) }
        })()
        this.spawned.set(req.operationId, p)
        // T4: a definite error frees the operationId; an unknown outcome (timeout, broken link) keeps it, so the
        // scheduler's retry with the same operationId never asks v1 for a second session (v1 has no operationId).
        p.catch((error) => {
            if (!spawnOutcomeUnknown(error)) this.spawned.delete(req.operationId)
        })
        return p
    }

    /**
     * D: the sessions the runner tracks now (RPC list-sessions). The v1 runner keeps no operation ids; a session this
     * hub process spawned gets its operationId back from the spawn map. A runner that cannot tell throws: an empty
     * list would make every session look gone.
     */
    async listAlive(machineId: MachineId): Promise<AliveSession[]> {
        const ids = this.v1.runnerSessions ? await this.v1.runnerSessions(machineId) : null
        if (ids === null) throw new Error(`runner ${machineId} cannot list its sessions`)
        return ids.map((sessionId) => ({ sessionId: sessionId as SessionId, ...(this.opOf.has(sessionId) ? { operationId: this.opOf.get(sessionId) } : {}) }))
    }

    /** sessionId → operationId of the spawns this hub process ran. */
    private readonly opOf = new Map<string, string>()

    async inject(sessionId: SessionId, round: InjectRound, opts: { systemPrompt?: string } = {}): Promise<void> {
        if (!this.v1.sessionExists(sessionId)) throw new ExecutorGoneError(sessionId)
        // A session that did not start through spawn (account switch, resume: a new CLI process) gets the identity with its first round.
        await this.v1.sendMessage(sessionId, { text: this.render(round), sentFrom: 'webapp', meta: { round } }, opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : undefined)
    }

    /**
     * The CLI ledger's answer. Only a clear answer from the CLI is returned; an RPC that fails or times out, a session
     * the hub does not know, or an answer without a valid state throws — the scheduler reads that as "cannot tell"
     * (askLedger → null), never as 'unknown' (= the CLI says it never saw the round).
     */
    async queryRound(sessionId: SessionId, roundId: string): Promise<RoundLedgerState> {
        if (!this.v1.sessionExists(sessionId)) throw new Error(`session ${sessionId} is not known to the hub; its ledger cannot be asked`)
        const res = (await this.v1.roundRpc(sessionId, 'round-query', { roundId })) as { state?: unknown } | null
        const state = res?.state
        if (typeof state !== 'string' || !LEDGER_STATES.includes(state as RoundLedgerState)) throw new Error(`round-query for ${roundId} gave no ledger state`)
        return state as RoundLedgerState
    }

    async abortRound(sessionId: SessionId, roundId: string, bindingVersion: number): Promise<void> {
        if (!this.v1.sessionExists(sessionId)) return
        const res = (await this.v1.roundRpc(sessionId, 'round-abort', { roundId, bindingVersion })) as { matched?: boolean } | null
        // Only a matching round is stopped; a late abort never stops the next round (X3).
        if (res?.matched) await this.v1.roundRpc(sessionId, 'abort', { reason: `round ${roundId} aborted` })
    }

    async archive(sessionId: SessionId): Promise<void> {
        if (!this.v1.sessionExists(sessionId)) return
        await this.v1.archiveSession(sessionId)
    }
}
