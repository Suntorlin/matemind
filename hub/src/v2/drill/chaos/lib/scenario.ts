import type { Drill } from './harness'
import type { Check, InvariantSpec } from './invariants'

export type ScenarioStatus = 'core' | 'todo'

export interface ScenarioCtx {
    /** Scenario-specific assertion. Recorded as a check, never throws. */
    expect(name: string, ok: boolean, detail?: string): void
}

export interface ScenarioOutcome {
    spec?: InvariantSpec
}

export interface Scenario {
    id: number
    title: string
    /** What must hold (plan §1 / §14 wording). */
    verifies: string
    status: ScenarioStatus
    /** Which v2 owner fixes it when it fails. */
    owner: 'lines' | 'events' | 'memory' | 'migrate' | 'deploy'
    run?: (d: Drill, ctx: ScenarioCtx) => Promise<ScenarioOutcome | void>
    /** Optional: build a v2 database file to start from (e.g. migrate a v1 fixture). Called once per run, before the hub starts. */
    seedDb?: () => Promise<string> | string
    /** Targets this scenario supports. Default both. Scenarios needing v2-only features say ['v2']. */
    targets?: ('refhub' | 'v2')[]
}

export interface ScenarioResult {
    id: number
    title: string
    status: ScenarioStatus
    pass: boolean | null // null = todo / skipped
    checks: Check[]
    error?: string
    hubRestarts: number
    ms: number
    signature: string
    log: string[]
    dir?: string
}
