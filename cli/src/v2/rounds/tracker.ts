/**
 * The CLI side of the injection protocol (ARCHITECTURE §4.2), without the socket:
 * - accept(round): ledger first ("received" on disk), then act; a repeated roundId only answers its state
 * - the first ready after a round carries its identity and outcome (the hub settles on an exact match)
 * - abort only when round id and binding version match (X3); query answers from the ledger
 * ApiSessionClient owns one tracker per session and passes it a ledger and a session-event sender.
 */
import type { InjectRound, RoundLedgerState } from '@matemind/protocol/v2'
import type { RoundLedger } from './ledger'

export type RoundEvent =
    | { type: 'round-ack'; roundId: string; bindingVersion: number; state: 'received' | 'running' | 'done' }
    | { type: 'ready'; roundId?: string; bindingVersion?: number; outcome?: 'success' | 'failed' | 'aborted'; quota?: { resetsAt: number | null } }

export class RoundTracker {
    private active: { roundId: string; bindingVersion: number; outcome: 'success' | 'failed' | 'aborted' } | null = null
    private lastVersion: number | null = null
    private held = false

    constructor(
        private readonly ledger: () => RoundLedger,
        private readonly send: (event: RoundEvent) => void,
        private readonly now: () => number = Date.now,
    ) {}

    get activeRoundId(): string | null {
        return this.active?.roundId ?? null
    }

    get bindingVersion(): number | null {
        return this.lastVersion
    }

    /** A message that carries a round. Returns false when the message must be dropped (a repeat). */
    accept(round: InjectRound | undefined): boolean {
        if (!round) return true
        const ledger = this.ledger()
        const prev = ledger.receive(round, this.now())
        if (prev === 'running' && ledger.leftOver(round.roundId)) {
            // An earlier CLI process started it and died: tools may have run. Settle as failed, never rerun (R4).
            ledger.mark(round.roundId, 'failed', this.now())
            this.send({ type: 'ready', roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'failed' })
            return false
        }
        // An earlier process wrote "received" and died before acting: run it now instead of only answering (R4).
        if (prev !== null && !(prev === 'received' && ledger.leftOver(round.roundId))) {
            if (prev === 'failed') this.send({ type: 'ready', roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'failed' })
            else this.send({ type: 'round-ack', roundId: round.roundId, bindingVersion: round.bindingVersion, state: prev === 'unknown' ? 'received' : prev })
            return false
        }
        this.active = { roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'success' }
        this.lastVersion = round.bindingVersion
        this.ledger().mark(round.roundId, 'running', this.now())
        this.send({ type: 'round-ack', roundId: round.roundId, bindingVersion: round.bindingVersion, state: 'running' })
        return true
    }

    /**
     * The account refused the turn (quota, login) and another one may take it over: the round is not over. Until
     * release(), every ready is held back: the hook of the refused turn, the end of the old process.
     */
    hold(): void {
        this.held = true
    }

    /** True when it was held. */
    release(): boolean {
        const was = this.held
        this.held = false
        return was
    }

    /** Called with every outgoing ready: the first one after a round gets the round's identity. Null: not to be sent. */
    readyEvent<E extends { type: string; roundId?: string; outcome?: string; quota?: { resetsAt: number | null } }>(event: E): E | RoundEvent | null {
        if (event.type !== 'ready' || event.roundId) return event
        if (this.held) return null
        if (!this.active) return event
        const r = this.active
        this.active = null
        // The turn's own outcome counts too: a turn that reports failed is never recorded done.
        if (r.outcome === 'success' && (event.outcome === 'failed' || event.outcome === 'aborted')) r.outcome = event.outcome
        // Only a turn that finished is done. An aborted turn is recorded as failed, so a lost ready can never be
        // read back from the ledger as success.
        this.ledger().mark(r.roundId, r.outcome === 'success' ? 'done' : 'failed', this.now())
        return { type: 'ready', roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: r.outcome, ...(r.outcome === 'failed' && event.quota ? { quota: event.quota } : {}) }
    }

    /** RPC round-abort: only the matching round. The CLI then aborts its turn; the ready says aborted. */
    abort(roundId: string | undefined, bindingVersion: number | undefined): boolean {
        const r = this.active
        const matched = !!r && r.roundId === roundId && r.bindingVersion === bindingVersion
        if (matched) r!.outcome = 'aborted'
        return matched
    }

    /**
     * The turn was broken off and its process is gone. Normally a hook of the dying Claude sent the ready already;
     * a Claude that no longer answers sends none, and the hub would wait for this round forever.
     * Only a round that was told to stop: the next one may have arrived in the meantime.
     */
    stoppedWithoutReady(): boolean {
        return this.active?.outcome === 'aborted'
    }

    /** RPC round-query. */
    query(roundId: string | undefined): RoundLedgerState {
        if (!roundId) return 'unknown'
        const ledger = this.ledger()
        // An earlier CLI process left it running and died: tools may have run, nobody is working on it.
        // Answer failed (and record it) instead of running, so the hub does not wait on a dead turn.
        if (ledger.get(roundId) === 'running' && ledger.leftOver(roundId)) {
            ledger.mark(roundId, 'failed', this.now())
            return 'failed'
        }
        return ledger.get(roundId)
    }
}
