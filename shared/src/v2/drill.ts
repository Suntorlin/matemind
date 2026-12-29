/**
 * Drill (chaos) contract: fault-injection hook points and the scheduler surface the drill
 * routes drive. In production the hook is a no-op.
 */
import type { MachineId, RoundId, SessionId } from './core'
import type { AliveSession } from './executor'
import type { RoundAck, RoundReady } from './line'

/** Hook points inside the line scheduler's transactions. Lines context MUST call each one. */
export const DRILL_HOOK_NAMES = [
    'line_queue.enqueue',
    'line.open',
    'round.claim',
    'round.send',
    'round.ack',
    'round.complete',
    'delivery.write',
    'binding.rebind',
    'spawn.bind',
    'pause.hold',
    'pause.release',
] as const
export type DrillHookName = (typeof DRILL_HOOK_NAMES)[number]
export type DrillPhase = 'before_commit' | 'after_commit'

/** Called as kernel.drillHook(name, phase). before_commit = inside the transaction, just before COMMIT. */
export type DrillHookPort = (name: DrillHookName, phase: DrillPhase) => void

/**
 * Scheduler surface for drills and for the socket layer. Implemented by the lines context,
 * provided as kernel.scheduler. The real CLI reaches onRoundAck/onReady through the socket;
 * drills reach them through POST /__drill/executor/{ack,ready}.
 */
export interface SchedulerPort {
    tick(now?: number): Promise<unknown>
    recover(): Promise<unknown>
    onRoundAck(ack: RoundAck): void | Promise<void>
    onReady(ready: RoundReady): void | Promise<void>
    onSessionReplaced(from: SessionId, to: SessionId, reason: 'account' | 'compact' | 'resume', meta?: { refusedRoundId?: RoundId; executedTools: boolean }): void | Promise<void>
    /** snapshotAt (round 3 T8): when the caller read the alive list; default = call time. */
    onRunnerReconnect(machineId: MachineId, alive: AliveSession[], snapshotAt?: number): void | Promise<void>
    /**
     * The one trial-freeze answer for every context: MATEMIND_TRIAL_FROZEN or
     * every counted main line trial-held. Callers that must refuse work while frozen (spawn, paid calls) ask this.
     */
    instanceFrozen(): boolean
}

/**
 * Session liveness, read by the scheduler before it claims a round. Lines provides the
 * default (v1 session cache); the drill module provides a fake and overrides it (installed last).
 */
export type SessionPresence = 'idle' | 'busy' | 'offline'
export interface LivenessPort {
    presence(sessionId: SessionId): SessionPresence
    /** Since when it says busy without a break. null: it does not say so now. Not given: not known, and busy is believed. */
    busySince?(sessionId: SessionId): number | null
}
