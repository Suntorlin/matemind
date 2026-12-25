/**
 * drill context module (§11). Installed last, only when MATEMIND_DRILL=1.
 * - registers the 'drill' executor (fake runner over HTTP)
 * - replaces kernel.drillHook: an armed hook point kills the process with SIGKILL
 * - hands the fake runner's session presence to the scheduler when it accepts one
 * Production boots never load it.
 */
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync } from 'node:fs'
import type { DrillHookName, DrillPhase } from '@matemind/protocol/v2'
import type { V2Kernel, V2Module, V2Wiring } from '../kernel/ports'
import { DrillExecutor, DrillLiveness } from './executor'
import { drillEmbeddings, drillJudge } from './fakes'

/** Armed kill points: `${name}:${phase}`. In memory on purpose: a restart disarms them. */
export const killpoints = new Map<string, { once: boolean }>()
/** Hook points actually reached since boot (the drill reports which ones the scheduler calls). */
export const firedHooks = new Set<string>()

export function drillHook(name: DrillHookName, phase: DrillPhase): void {
    const k = `${name}:${phase}`
    firedHooks.add(k)
    const kp = killpoints.get(k)
    if (!kp) return
    if (kp.once) killpoints.delete(k)
    console.log(`[drill] killpoint ${k} → SIGKILL`)
    recordKill(k)
    process.kill(process.pid, 'SIGKILL')
}

/** Kill ledger: written and fsynced before SIGKILL, so the harness can prove which hook killed the hub. */
function recordKill(k: string) {
    const dir = process.env.MATEMIND_DRILL_DIR
    if (!dir) return
    mkdirSync(`${dir}/ledgers`, { recursive: true })
    const path = `${dir}/ledgers/kills.jsonl`
    appendFileSync(path, JSON.stringify({ hook: k, pid: process.pid, at: Date.now() }) + '\n')
    const fd = openSync(path, 'r')
    try {
        fsyncSync(fd)
    } finally {
        closeSync(fd)
    }
}

export const DRILL_SUPERVISOR = 'drill-supervisor'

export interface DrillRuntime {
    kernel: V2Kernel
    executor: DrillExecutor
    liveness: DrillLiveness
}
export let drillRuntime: DrillRuntime | null = null

export const drillModule: V2Module = {
    name: 'drill',
    install(kernel: V2Kernel, wiring: V2Wiring) {
        // No runner (unit tests booting with drill: true): calls fail as unreachable, which is harmless.
        const runnerUrl = process.env.MATEMIND_DRILL_RUNNER_URL ?? 'http://127.0.0.1:9'
        const executor = new DrillExecutor(runnerUrl)
        const liveness = new DrillLiveness(runnerUrl)
        // Every session in a drill runs on the fake runner, whatever agent its placement names
        // (migrated lines say claude or codex). The v1 glue that registers real agents is not loaded here.
        for (const agent of ['drill', 'claude', 'codex', 'gemini', 'default']) {
            if (!kernel.executors.has(agent)) kernel.executors.register(agent, executor)
        }
        wiring.provide('drillHook', drillHook)
        // No paid model calls in drills: deterministic judge and embeddings for kernel-level callers.
        // (serve.ts also boots memory offline, which keeps its own service off the paid APIs.)
        wiring.provide('judge', drillJudge)
        wiring.provide('embeddings', drillEmbeddings)
        // Installed last: overrides the lines default with the fake runner's view.
        wiring.provide('liveness', liveness)
        // AD-35: every line has an owner; lines opened without an employee go to the supervisor.
        // Every drill boot gets one, unless the database already has one (a migrated seed keeps its own:
        // the unique index on position makes OR IGNORE skip it).
        try {
            kernel.db
                .query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES (?, ?, 'supervisor', ?)`)
                .run(kernel.namespace, DRILL_SUPERVISOR, kernel.clock.now())
        } catch (e) {
            console.error('[drill] could not seed the supervisor', e)
        }
        drillRuntime = { kernel, executor, liveness }
    },
}
