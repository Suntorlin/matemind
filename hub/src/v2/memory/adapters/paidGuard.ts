import { paidCallsFrozen } from '../../kernel/flags'

/**
 * No paid API is called in two cases: a drill (MATEMIND_DRILL=1, no real key is read either) and a frozen instance
 * (kernel/flags.ts paidCallsFrozen). The memory module wires no paid adapter then; these guards are the second
 * line, inside every paid adapter. Callers treat a refusal like a judge that is down: rules, keywords, ask the user.
 */
export class PaidCallRefused extends Error {}
export class DrillPaidCallError extends PaidCallRefused {}
export class FrozenPaidCallError extends PaidCallRefused {}

export const DRILL_REFUSAL = '演练模式禁止付费调用'
export const FROZEN_REFUSAL = '冻结期禁止付费调用'

export function isDrill(): boolean {
    return process.env.MATEMIND_DRILL === '1'
}

let schedulerSays: () => boolean = () => false
/**
 * The one answer to 「is this instance frozen」 (kernel.scheduler.instanceFrozen): it also knows an instance
 * whose main lines are all on trial hold without the switch. Asked at each call, because holds come and go while it runs.
 */
export function askFrozen(fn: () => boolean): void { schedulerSays = fn }

/** Throws in drill mode and on a frozen instance, before any request leaves the process. */
export function assertPaidAllowed(what: string): void {
    if (isDrill()) throw new DrillPaidCallError(`${DRILL_REFUSAL}（${what}）`)
    if (paidCallsFrozen() || schedulerSays()) throw new FrozenPaidCallError(`${FROZEN_REFUSAL}（${what}）`)
}
