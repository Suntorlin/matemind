/** Shared helpers for scenarios. */
import type { Drill } from '../lib/harness'

export const MIN = 60_000
export const HOUR = 60 * MIN


export async function twoMains(d: Drill) {
    const A = await d.bootstrapMain('A')
    const B = await d.bootstrapMain('B')
    return { A, B }
}
export const execOf = (d: Drill, msg: string, ev: string) => d.ledgers.readExec().filter((e) => e.msg === msg && e.ev === ev).length
export const resultsOf = (d: Drill, msg: string, kind?: string) => d.ledgers.readResult().filter((r) => r.msg === msg && (!kind || r.kind === kind)).length

