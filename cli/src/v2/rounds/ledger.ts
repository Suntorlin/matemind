/**
 * CLI round ledger contract (injection protocol, ARCHITECTURE §4.2).
 * The CLI writes "received" to disk BEFORE it acts on a round. A repeated roundId gets
 * only roundAck(state), never a second execution. Entries are kept 7 days: longer than the hub's
 * 72-hour queue backstop, so an expired entry is never read as "never ran".
 *
 * An entry still "received" or "running" when the ledger is loaded was left by an earlier CLI process
 * that died before the round settled (leftOver). "received" means it never acted: run it now.
 * "running" means it may have run tools: answer failed, never run it again.
 */
import type { InjectRound, RoundLedgerState } from '@matemind/protocol/v2'

export const ROUND_LEDGER_TTL_MS = 7 * 24 * 3600 * 1000

export interface RoundLedger {
    /** Returns the previous state if this roundId was seen, else records "received" and returns null. */
    receive(round: InjectRound, now: number): RoundLedgerState | null
    mark(roundId: string, state: Exclude<RoundLedgerState, 'unknown' | 'received'>, now: number): void
    get(roundId: string): RoundLedgerState
    /** True when an earlier CLI process left this round received or running, and this process has not settled it. */
    leftOver(roundId: string): boolean
    prune(now: number): number
}
