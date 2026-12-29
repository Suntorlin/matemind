/**
 * The lines runtime of one booted kernel: scheduler, usages and the presence tracker.
 * The hub glue (v1 socket events, executor adapters) and the drill find it with getLinesRuntime.
 */
import type { V2Kernel } from '../kernel/ports'
import type { LivenessPort, SessionPresence } from './ports'
export type { LivenessPort }
import { LineScheduler, type SchedulerOptions } from './scheduler'
import { LineUsages } from './usages'
import type { Sleeper } from './sleep'
import { Standings } from './standing'

/**
 * Presence fed by the session layer: online/offline from the socket, busy/idle from turns.
 * Unknown sessions are offline, so the scheduler never injects into a session nobody has seen.
 */
export class PresenceTracker implements LivenessPort {
    private readonly state = new Map<string, SessionPresence>()
    private readonly busyFrom = new Map<string, number>()

    constructor(private readonly now: () => number = Date.now) {}

    busySince(sessionId: string): number | null {
        return this.busyFrom.get(sessionId) ?? null
    }

    presence(sessionId: string): SessionPresence {
        return this.state.get(sessionId) ?? 'offline'
    }

    set(sessionId: string, presence: SessionPresence): void {
        this.state.set(sessionId, presence)
        if (presence !== 'busy') this.busyFrom.delete(sessionId)
        else if (!this.busyFrom.has(sessionId)) this.busyFrom.set(sessionId, this.now())
    }

    forget(sessionId: string): void {
        this.state.delete(sessionId)
        this.busyFrom.delete(sessionId)
    }
}

export interface LinesRuntime {
    scheduler: LineScheduler
    usages: LineUsages
    presence: PresenceTracker
    /** Where items stand (standing.ts), as of now. One for all items of a request. */
    standings(): Standings
    /** 休眠 (sleep.ts); the session layer sets it (connectV1). null = no session is put to sleep. */
    sleeper: Sleeper | null
    /** Session layer hooks. Each returns after the scheduler settled the event. */
    sessionOnline(sessionId: string, busy?: boolean): Promise<void>
    sessionOffline(sessionId: string): void
    sessionBusy(sessionId: string): void
    /** RoundProtocolSink (hub/src/sync): presence from session-alive, offline on session end. */
    sessionAlive(sessionId: string, thinking: boolean): void
    sessionEnded(sessionId: string): void
    sessionReplaced(from: string, to: string, reason: 'account' | 'resume'): Promise<void>
    /** Active employees (identity / v1 store). Each tick makes sure each has a main line. */
    employeeSource: (() => { id: string; createdAt: number }[]) | null
    /** CLI roundAck and ready, from the socket. ready also marks the session idle. */
    roundAck(sessionId: string, roundId: string, bindingVersion: number, state: 'received' | 'running' | 'done'): Promise<void>
    roundReady(e: { sessionId: string; roundId: string | null; bindingVersion: number; outcome: 'success' | 'failed' | 'aborted'; turnMessageId: string; executedTools?: boolean; quota?: { resetsAt: number | null } }): Promise<void>
}

const runtimes = new WeakMap<V2Kernel, LinesRuntime>()

/**
 * Builds the runtime. The scheduler reads presence from kernel.liveness at call time; the lines
 * module provides this tracker as the default, and the drill module (installed last) replaces it.
 */
export function createLinesRuntime(kernel: V2Kernel, options: Partial<SchedulerOptions> = {}): LinesRuntime {
    const presence = new PresenceTracker(() => kernel.clock.now())
    const scheduler = new LineScheduler(kernel, options)
    const usages = new LineUsages(scheduler)
    const rt: LinesRuntime = {
        scheduler,
        usages,
        presence,
        standings: () => new Standings(kernel, scheduler),
        sleeper: null,
        async sessionOnline(sessionId, busy = false) {
            const back = presence.presence(sessionId) === 'offline'
            presence.set(sessionId, busy ? 'busy' : 'idle')
            // T3: a session that came back gets its leftover round again (same roundId) before new work.
            if (back) await scheduler.onSessionBack(sessionId)
            if (!busy) await scheduler.onSessionIdle(sessionId)
        },
        sessionOffline(sessionId) {
            presence.set(sessionId, 'offline')
        },
        sessionBusy(sessionId) {
            presence.set(sessionId, 'busy')
        },
        sessionAlive(sessionId, thinking) {
            const next = thinking ? 'busy' : 'idle'
            const prev = presence.presence(sessionId)
            if (prev === next) return // keep-alives repeat; act on changes only
            presence.set(sessionId, next)
            scheduler.noteSessionAlive(sessionId)
            if (prev === 'offline') void scheduler.onSessionBack(sessionId).catch((error) => console.warn('[lines] resend after return failed', error))
            if (next === 'idle') void scheduler.onSessionIdle(sessionId).catch((error) => console.warn('[lines] dispatch failed', error))
        },
        employeeSource: null,
        sessionEnded(sessionId) {
            presence.set(sessionId, 'offline')
            // The CLI process exited: after a short grace (a replacement may follow) the line lets it go.
            scheduler.noteSessionEnded(sessionId)
        },
        async sessionReplaced(from, to, reason) {
            presence.set(from, 'offline')
            // v1 does not say whether tools ran before the switch: treat a started round as possibly run.
            await scheduler.onSessionReplaced(from, to, reason, { executedTools: true })
        },
        async roundAck(sessionId, roundId, bindingVersion, state) {
            if (state === 'done') presence.set(sessionId, 'idle')
            await scheduler.onRoundAck(sessionId, roundId, bindingVersion, state)
        },
        async roundReady(e) {
            presence.set(e.sessionId, 'idle')
            await scheduler.onReady(e)
        },
    }
    runtimes.set(kernel, rt)
    return rt
}

export function getLinesRuntime(kernel: V2Kernel): LinesRuntime {
    const rt = runtimes.get(kernel)
    if (!rt) throw new Error('lines module is not installed on this kernel')
    return rt
}
