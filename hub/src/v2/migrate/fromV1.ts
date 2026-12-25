/**
 * v1 → v2 data migration.
 * Reads a COPY of the v1 matemind.db read-only and writes into a v2 database.
 * Rules (ARCHITECTURE §8 / AD-13 / AD-14): idempotent (ids and legacy_ref are stable, writes are
 * upserts), re-runnable from scratch, the verification report lists every diff with its reason.
 * Schedules are migrated with enabled=0; migrated open work is paused.
 */
import type { Database } from 'bun:sqlite'
import type { MigrateOptions, MigrationStep, StepStats, StepVerify } from './context'
import { accountsStep, employeesStep, identityStep, issuesStep } from './steps/employees'
import { domainsStep } from './steps/memory'
import { memoryDelegateStep } from './steps/memoryDelegate'
import { reportsStep } from './steps/reports'
import { ownersStep, rolesStep } from './steps/roles'
import { historyStep } from './steps/history'
import { legacySessionsStep, openWorkStep, schedulesStep } from './steps/work'

export type { MigrateOptions, MigrationStep } from './context'

/** Steps run in order. Each step is its own transaction on dst. */
export const STEPS: MigrationStep[] = [
    employeesStep, // employees + main lines (needed by schedules and open work)
    identityStep,
    rolesStep, // AD-35: 小哈 = overseer, create 主管 = supervisor
    issuesStep,
    domainsStep,
    memoryDelegateStep, // memory context's migrateLegacyMemory
    schedulesStep,
    reportsStep,
    openWorkStep,
    ownersStep, // AD-35 / L10: every line has an owner
    legacySessionsStep,
    historyStep, // reports → deliveries, read-only conversation history on item and task lines
    accountsStep,
]

/** Steps that need no v1 snapshot (CLI --only can run them on an existing database). */
export const STANDALONE_STEPS: ReadonlySet<string> = new Set(['roles', 'owners'])

export type StepResult = { step: string; label: string; ms: number } & StepStats & StepVerify

export function runMigration(src: Database, dst: Database, opts: MigrateOptions, steps: MigrationStep[] = STEPS): StepResult[] {
    const results: StepResult[] = []
    for (const step of steps) {
        const t0 = performance.now()
        const s = dst.transaction(() => step.run(src, dst, opts))()
        const v = step.verify(src, dst, opts)
        results.push({ step: step.name, label: step.label, ms: Math.round(performance.now() - t0), ...s, ...v })
    }
    return results
}
