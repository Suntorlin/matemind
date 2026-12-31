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
import { modelForStart, ExecutorGoneError, type AliveSession, type ExecutorPort, type InjectRound, type LinePluginsMeta, type MachineId, type RoundLedgerState, type SessionId, type SpawnRequest, type SpawnResult } from '@matemind/protocol/v2'

/** The part of the v1 sync engine this adapter needs. The hub glue passes the real engine. */
export interface V1SessionLayer {
    spawnSession(machineId: string, directory: string, agent: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode', model?: string, effort?: ThinkEffort, account?: string): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }>
    /** Take the Claude conversation of an earlier session up again (from: newest first). Error = it cannot, and why. */
    resumeSession?(from: string[], machineId: string, directory: string, model?: string, effort?: ThinkEffort, account?: string): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string; /** Only not now: try again, start nothing empty. */ later?: true }>
    /** trusted: the system prompt for the CLI, and what the plugins of the line ask of the session. The hub drops both from the meta of any message; only this sets them. */
    sendMessage(sessionId: string, payload: { text: string; sentFrom?: 'webapp'; meta?: Record<string, unknown> }, trusted?: { systemPrompt?: string; linePlugins?: LinePluginsMeta }): Promise<void>
    roundRpc(sessionId: string, method: 'round-query' | 'round-abort' | 'abort', params: unknown): Promise<unknown>
    /** The connection the CLI of a session answers on now; null while it has none. Without this nobody waits for it. */
    cliConnection?(sessionId: string): string | null
    archiveSession(sessionId: string): Promise<void>
    sessionExists(sessionId: string): boolean
    /** The sessions a runner tracks now (hub ids); null when it cannot tell. Without it listAlive knows nothing. */
    runnerSessions?(machineId: string): Promise<string[] | null>
    /** Fallbacks when the placement names no machine or directory. */
    defaultPlacement(): { machineId: string; directory: string } | null
}

import { ResumeLater, spawnOutcomeUnknown } from '../errors'
import { pidOfTimedOutStart, withPidFirst } from '../lateStart'

const LEDGER_STATES: readonly RoundLedgerState[] = ['unknown', 'received', 'running', 'done', 'failed']

/** the thinking level a session starts with (Placement.effort). */
type ThinkEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const AGENTS = ['claude', 'codex', 'cursor', 'gemini', 'opencode'] as const
type Agent = (typeof AGENTS)[number]
const agentOf = (req: SpawnRequest): Agent => (AGENTS as readonly string[]).includes(req.placement.agent) ? (req.placement.agent as Agent) : 'claude'

/** The page hides messages that begin like this: they are for the session, the user did not say them. */
const START_LINE = '## 记忆（带上了 0 条）'

export class V1SessionExecutor implements ExecutorPort {
    private readonly spawned = new Map<string, Promise<SpawnResult>>()

    /** operationId → a start the runner gave up on while its process went on (lateStart.ts): its session may still come. */
    private readonly gaveUp = new Map<string, SpawnRequest>()

    /** Sessions whose CLI has listened once. A message sent before that reaches nobody, and it does not ask for what it missed. */
    private readonly listened = new Set<string>()

    constructor(
        private readonly v1: V1SessionLayer,
        private readonly render: (round: InjectRound) => string,
        private readonly waits = { /** After a start. */ spawnMs: 20_000, /** Short: the tick of the scheduler waits with it. */ roundMs: 3_000, stepMs: 100 },
    ) {}

    private async listens(sessionId: string, forMs: number): Promise<boolean> {
        if (!this.v1.cliConnection || this.listened.has(sessionId)) return true
        for (const end = Date.now() + forMs; !this.v1.cliConnection(sessionId); await new Promise((resolve) => setTimeout(resolve, this.waits.stepMs))) if (Date.now() >= end) return false
        this.listened.add(sessionId)
        return true
    }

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
            const agent = agentOf(req)
            let notResumed: string | undefined
            if (req.resumeFrom?.length) {
                const back: Awaited<ReturnType<NonNullable<V1SessionLayer['resumeSession']>>> = agent === 'claude' && this.v1.resumeSession
                    ? await this.v1.resumeSession(req.resumeFrom, machineId, directory, modelForStart(req.placement.model, req.placement.effort), req.placement.effort, req.placement.account)
                    : { type: 'error' as const, message: `${agent} 不支持接着原来的对话` }
                if (back.type === 'success') {
                    await this.listens(back.sessionId, this.waits.spawnMs)
                    this.opOf.set(back.sessionId, req.operationId)
                    return { sessionId: back.sessionId as SessionId, resumed: true }
                }
                // It cannot now, but it can soon. An empty session would leave the conversation behind for good.
                if (back.later) throw new ResumeLater(back.message)
                // It may have started all the same: a second session next to it is worse than another try.
                if (spawnOutcomeUnknown(back.message)) throw new Error(withPidFirst(back.message))
                notResumed = back.message
            }
            const res = await this.v1.spawnSession(machineId, directory, agent, modelForStart(req.placement.model, req.placement.effort), req.placement.effort, req.placement.account)
            if (res.type !== 'success') {
                if (pidOfTimedOutStart(res.message) !== null) this.gaveUp.set(req.operationId, req)
                throw new Error(withPidFirst(res.message))
            }
            await this.begin(res.sessionId, req)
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

    /** What a new session gets before its first words. */
    private async begin(sessionId: string, req: SpawnRequest): Promise<void> {
        // The start context. It is not a round: no ledger, no ready match. Claude and Codex take identity and
        // rules as their own instructions (a compaction keeps them), Gemini in front of its first words: the CLI does that.
        // The other agents have no such field, so they read them in the message.
        const agent = agentOf(req)
        const system = req.systemPrompt?.trim() ?? '', own = agent === 'claude' || agent === 'codex' || agent === 'gemini'
        const text = [own ? '' : system, req.statusPack.trim(), req.handoff?.trim() ?? ''].filter(Boolean).join('\n\n') || (system ? START_LINE : '')
        if (text) await this.v1.sendMessage(sessionId, { text, sentFrom: 'webapp', meta: { source: 'status-pack' } }, system && own ? { systemPrompt: system } : undefined)
        // It is only written down here; the session layer sends it with the first words (messageService.withStart). They wait until
        // the CLI listens: the session exists some 100 ms before.
        await this.listens(sessionId, this.waits.spawnMs)
    }

    /**
     * The session of a start that was given up came after all: it gets what it would have got then. One that takes an earlier
     * conversation up again needs nothing, and a hub that restarted in between no longer has it (identity comes with the first round).
     * Not in opOf: the start may count as given up, and a runner that comes back would have the session stopped for it.
     */
    async beginLate(operationId: string, sessionId: string): Promise<void> {
        const req = this.gaveUp.get(operationId)
        if (!req) return
        await this.begin(sessionId, req)
        this.gaveUp.delete(operationId)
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

    async inject(sessionId: SessionId, round: InjectRound, opts: { systemPrompt?: string; plugins?: LinePluginsMeta } = {}): Promise<void> {
        if (!this.v1.sessionExists(sessionId)) throw new ExecutorGoneError(sessionId)
        // Never one to a CLI that does not listen yet: the scheduler sends it again.
        if (!await this.listens(sessionId, this.waits.roundMs)) throw new Error(`session ${sessionId} does not listen yet`)
        // A session that did not start through spawn (account switch, resume: a new CLI process) gets the identity with its first round.
        const trusted = { ...(opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : {}), ...(opts.plugins ? { linePlugins: opts.plugins } : {}) }
        await this.v1.sendMessage(sessionId, { text: this.render(round), sentFrom: 'webapp', meta: { round } }, Object.keys(trusted).length ? trusted : undefined)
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
