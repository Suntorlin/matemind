/**
 * Test kit for the lines context: a scripted fake runner (ExecutorPort + LivenessPort),
 * a virtual clock and a booted kernel on an in-memory database. Used by unit and flow tests.
 */
import { Database } from 'bun:sqlite'
import { type LinePluginsMeta, ExecutorGoneError, type AliveSession, type ExecutorPort, type InjectRound, type RoundLedgerState, type SessionId, type SpawnRequest } from '@matemind/protocol/v2'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import type { V2Kernel } from '../kernel/ports'
import type { LivenessPort, SessionPresence } from './ports'
import { LineScheduler, type SchedulerOptions } from './scheduler'
import { LineUsages } from './usages'

export interface FakeSession {
    id: string
    operationId: string | null
    presence: SessionPresence
    ledger: Map<string, RoundLedgerState>
    rounds: InjectRound[]
    /** Physical inject calls, including repeats of the same roundId. */
    injectCalls: number
    archived: boolean
    aborts: { roundId: string; bindingVersion: number }[]
}

export class FakeRunner implements ExecutorPort, LivenessPort {
    readonly sessions = new Map<string, FakeSession>()
    readonly spawns: SpawnRequest[] = []
    private seq = 0
    /** Make the next N spawn calls fail. */
    failSpawns = 0
    /** Make inject throw for these sessions (network down). */
    readonly injectDown = new Set<string>()

    async spawn(req: SpawnRequest): Promise<{ sessionId: SessionId }> {
        this.spawns.push(req)
        if (this.failSpawns > 0) {
            this.failSpawns--
            throw new Error('spawn failed')
        }
        for (const s of this.sessions.values()) if (s.operationId === req.operationId) return { sessionId: s.id as SessionId }
        return { sessionId: this.add(req.operationId).id as SessionId }
    }

    /** A session that exists outside a spawn (a user-opened session, a main session at boot). */
    add(operationId: string | null = null, id?: string): FakeSession {
        const s: FakeSession = {
            id: id ?? `s${++this.seq}`,
            operationId,
            presence: 'idle',
            ledger: new Map(),
            rounds: [],
            injectCalls: 0,
            archived: false,
            aborts: [],
        }
        this.sessions.set(s.id, s)
        return s
    }

    async listAlive(): Promise<AliveSession[]> {
        return [...this.sessions.values()].filter((s) => !s.archived && s.presence !== 'offline').map((s) => ({ sessionId: s.id as SessionId, operationId: s.operationId ?? undefined }))
    }

    /** The system prompt each inject carried, per session, in order ('' = none). */
    readonly injectPrompts = new Map<string, string[]>()
    /** What the plugins asked with the last inject, per session. */
    readonly plugins = new Map<string, LinePluginsMeta | undefined>()

    async inject(sessionId: SessionId, round: InjectRound, opts?: { systemPrompt?: string; plugins?: LinePluginsMeta }): Promise<void> {
        const s = this.sessions.get(sessionId)
        if (!s || s.archived || s.presence === 'offline') throw new ExecutorGoneError(sessionId)
        if (this.injectDown.has(sessionId)) throw new Error('network down')
        this.injectPrompts.set(sessionId, [...(this.injectPrompts.get(sessionId) ?? []), opts?.systemPrompt ?? ''])
        this.plugins.set(sessionId, opts?.plugins)
        s.injectCalls++
        if (s.ledger.has(round.roundId)) return // the ledger answers a repeat; no second execution
        s.ledger.set(round.roundId, 'received')
        s.rounds.push(round)
        s.presence = 'busy'
    }

    async queryRound(sessionId: SessionId, roundId: string): Promise<RoundLedgerState> {
        return this.sessions.get(sessionId)?.ledger.get(roundId) ?? 'unknown'
    }

    async abortRound(sessionId: SessionId, roundId: string, bindingVersion: number): Promise<void> {
        this.sessions.get(sessionId)?.aborts.push({ roundId, bindingVersion })
    }

    /** Make the next N archive calls fail (a process that does not hear killSession, a runner that does not answer). */
    failArchives = 0
    async archive(sessionId: SessionId): Promise<void> {
        if (this.failArchives > 0) {
            this.failArchives--
            throw new Error('archive failed')
        }
        const s = this.sessions.get(sessionId)
        if (s) {
            s.archived = true
            s.presence = 'offline'
        }
    }

    /** Tests of a session that keeps saying busy put it here. */
    readonly busyFrom = new Map<string, number>()
    busySince(sessionId: string): number | null {
        return this.busyFrom.get(sessionId) ?? null
    }

    presence(sessionId: string): SessionPresence {
        return this.sessions.get(sessionId)?.presence ?? 'offline'
    }

    session(id: string | null | undefined): FakeSession {
        const s = id ? this.sessions.get(id) : undefined
        if (!s) throw new Error(`no fake session ${id}`)
        return s
    }

    lastRound(sessionId: string): InjectRound {
        const r = this.session(sessionId).rounds.at(-1)
        if (!r) throw new Error(`session ${sessionId} got no round`)
        return r
    }
}

export interface LinesHarness {
    kernel: V2Kernel
    clock: VirtualClock
    runner: FakeRunner
    s: LineScheduler
    u: LineUsages
    db: Database
    /** Run the CLI side of the last round of a session: ack running, end the turn, settle. */
    turn(sessionId: string, outcome?: 'success' | 'failed' | 'aborted', opts?: { before?: () => Promise<void> }): Promise<InjectRound>
    events(type?: string): { type: string; line_id: string | null; data: string }[]
}

export async function linesHarness(options: Partial<SchedulerOptions> = {}): Promise<LinesHarness> {
    const db = new Database(':memory:')
    const clock = new VirtualClock(Date.UTC(2026, 11, 22, 1, 0, 0))
    const app = await bootV2({ db, clock, modules: [] })
    const runner = new FakeRunner()
    app.kernel.executors.register('claude', runner)
    app.kernel.liveness = runner as never
    // AD-35: work nobody picked an employee for belongs to the supervisor. Tests have one (SUP) unless they delete it.
    db.query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    const s = new LineScheduler(app.kernel, options)
    const u = new LineUsages(s)
    return {
        kernel: app.kernel,
        clock,
        runner,
        s,
        u,
        db,
        async turn(sessionId, outcome = 'success', opts) {
            const round = runner.lastRound(sessionId)
            await s.onRoundAck(sessionId, round.roundId, round.bindingVersion, 'running')
            runner.session(sessionId).ledger.set(round.roundId, 'running')
            if (opts?.before) await opts.before()
            runner.session(sessionId).ledger.set(round.roundId, outcome === 'success' ? 'done' : 'failed')
            runner.session(sessionId).presence = 'idle'
            await s.onReady({ sessionId, roundId: round.roundId, bindingVersion: round.bindingVersion, outcome, turnMessageId: `m-${round.roundId}` })
            await s.drain()
            return round
        },
        events(type) {
            const rows = db.query<{ type: string; line_id: string | null; data: string }, []>('SELECT type, line_id, data FROM line_events ORDER BY id').all()
            return type ? rows.filter((r) => r.type === type) : rows
        },
    }
}
