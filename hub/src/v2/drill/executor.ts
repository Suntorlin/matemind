/**
 * Drill executor adapter (agent 'drill'). Forwards ExecutorPort calls over HTTP to the fake runner
 * process (hub/src/v2/drill/chaos/lib/fake-runner.ts), which survives hub kill -9.
 * 410 → ExecutorGoneError (session no longer exists); connection error or 5xx → ExecutorUnreachableError.
 */
import { ExecutorGoneError, type AliveSession, type ExecutorPort, type InjectRound, type MachineId, type RoundId, type RoundLedgerState, type SessionId, type SpawnRequest } from '@matemind/protocol/v2'

export class ExecutorUnreachableError extends Error {
    constructor(readonly sessionId: string, what: string) {
        super(`executor unreachable for ${sessionId}: ${what}`)
        this.name = 'ExecutorUnreachableError'
    }
}

export class DrillExecutor implements ExecutorPort {
    constructor(private readonly runnerUrl: string) {}

    private async call<T>(path: string, body: unknown, sessionId = ''): Promise<T> {
        let r: Response
        try {
            r = await fetch(this.runnerUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        } catch (e) {
            throw new ExecutorUnreachableError(sessionId, `${path}: ${String(e)}`)
        }
        if (r.status === 410) throw new ExecutorGoneError(sessionId)
        if (r.status >= 500) throw new ExecutorUnreachableError(sessionId, `${path}: ${r.status}`)
        if (r.status >= 400) throw new Error(`drill runner ${path} ${r.status}: ${await r.text()}`)
        return (await r.json()) as T
    }

    async spawn(req: SpawnRequest): Promise<{ sessionId: SessionId }> {
        const r = await this.call<{ sessionId: string }>('/spawn', { operationId: req.operationId, lineId: req.lineId, attempt: req.attempt, placement: req.placement })
        return { sessionId: r.sessionId as SessionId }
    }
    async listAlive(machineId: MachineId): Promise<AliveSession[]> {
        const r = await this.call<{ alive: AliveSession[] }>('/listAlive', { machineId })
        return r.alive
    }
    async inject(sessionId: SessionId, round: InjectRound): Promise<void> {
        await this.call('/inject', { sessionId, round }, sessionId)
    }
    async queryRound(sessionId: SessionId, roundId: RoundId): Promise<RoundLedgerState> {
        const r = await this.call<{ state: RoundLedgerState }>('/queryRound', { sessionId, roundId }, sessionId)
        return r.state
    }
    async abortRound(sessionId: SessionId, roundId: RoundId, bindingVersion: number): Promise<void> {
        await this.call('/abortRound', { sessionId, roundId, bindingVersion }, sessionId)
    }
    async archive(sessionId: SessionId): Promise<void> {
        await this.call('/archive', { sessionId }, sessionId)
    }
}

/** Session presence as the fake runner sees it. Cached, refreshed by the drill routes before each move. */
export type Presence = 'idle' | 'busy' | 'offline'
export class DrillLiveness {
    private cache = new Map<string, Presence>()
    constructor(private readonly runnerUrl: string) {}
    entries(): [string, Presence][] {
        return [...this.cache.entries()]
    }
    presence(sessionId: string): Presence {
        return this.cache.get(sessionId) ?? 'offline'
    }
    async refresh(): Promise<void> {
        try {
            const r = await fetch(`${this.runnerUrl}/__ctl/state`)
            const s = (await r.json()) as {
                sessions: Record<string, { id: string; alive: boolean; archived: boolean; online: boolean; machineId: string; work: string[]; ledger: Record<string, { state: string }> }>
                machinesOffline: string[]
            }
            const next = new Map<string, Presence>()
            for (const x of Object.values(s.sessions)) {
                const reachable = x.alive && !x.archived && x.online && !s.machinesOffline.includes(x.machineId)
                const busy = x.work.some((w) => ['received', 'running'].includes(x.ledger[w]?.state ?? ''))
                next.set(x.id, !reachable ? 'offline' : busy ? 'busy' : 'idle')
            }
            this.cache = next
        } catch {
            // runner down: keep the last view
        }
    }
}
