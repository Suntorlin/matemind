/**
 * Wire types the drill framework shares between the controller, the fake runner and the hub drill routes.
 * These mirror shared/src/v2/line.ts (RoundItem, InjectRound, RoundAck, RoundReady). Kept local so the
 * framework runs without workspace deps; the drill adapters (serve.ts, executor.ts) map them to the contract types.
 */

export type RoundItemKind = 'message' | 'ask' | 'tell' | 'result' | 'deliver' | 'trigger' | 'notice'

export interface RoundItem {
    queueId: string
    workLineId: string
    kind: RoundItemKind
    thread?: string
    replyTarget?: string
    from?: string
    text: string
}

export interface InjectRound {
    roundId: string
    attemptId: string
    bindingVersion: number
    items: RoundItem[]
}

export type RoundLedgerState = 'unknown' | 'received' | 'running' | 'done' | 'failed'

export interface RoundAck {
    sessionId: string
    roundId: string
    bindingVersion: number
    state: 'received' | 'running' | 'done'
}

export interface RoundReady {
    sessionId: string
    roundId: string | null
    bindingVersion: number
    outcome: 'success' | 'failed' | 'aborted'
    turnMessageId: string
    executedTools: boolean
}

export interface SessionReplaced {
    from: string
    to: string
    reason: 'account' | 'compact' | 'resume'
    meta?: { refusedRoundId?: string; executedTools: boolean; quota?: boolean }
}

/** Behavior of one fake session, set by the controller. */
export type SessionMode =
    | 'normal'
    | 'hang' // receives, acks running, never finishes
    | 'quota_refuse' // refuses the next round before any tool runs, then the runner switches account
    | 'quota_after_tools' // runs a side effect, then hits quota; runner switches account

export interface Actor {
    kind: 'line' | 'user' | 'system'
    lineId?: string
    sessionId?: string
    bindingVersion?: number
}

/** Marker helpers. Every logical message carries its drill id in the text so ledgers never read hub ids. */
export const msgMarker = (msgId: string) => `[m:${msgId}]`
export const replyMarker = (msgId: string) => `[re:${msgId}]`
export function parseMarkers(text: string): { m: string[]; re: string[]; timeout: string[]; uncertain: string[]; late: boolean } {
    const grab = (tag: string) => [...text.matchAll(new RegExp(`\\[${tag}:([A-Za-z0-9_.-]+)\\]`, 'g'))].map((x) => x[1]!)
    return { m: grab('m'), re: grab('re'), timeout: grab('timeout'), uncertain: grab('uncertain'), late: /\[late\]/.test(text) }
}
