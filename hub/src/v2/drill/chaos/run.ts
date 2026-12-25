#!/usr/bin/env bun
/**
 * bun run chaos [--target refhub|v2] [--only 1,3,5] [--repeat 3] [--bug <mutant>] [--keep] [--verbose] [--out dir]
 *
 * Runs the drill scenarios, checks the 3-ledger invariants, prints a result table and writes
 * results.json + results.md. --repeat N runs each scenario N times and requires identical signatures.
 * Exit code 0 only when every core scenario passed in every repeat.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Drill, type Target } from './lib/harness'
import { readJsonl } from './lib/ledger'
import { checkInvariants, type Check } from './lib/invariants'
import type { Scenario, ScenarioResult } from './lib/scenario'
import { readdirSync } from 'node:fs'
import { CATALOG } from './scenarios/catalog'

const argv = process.argv.slice(2)
const flag = (n: string) => argv.includes(`--${n}`)
const opt = (n: string) => {
    const i = argv.indexOf(`--${n}`)
    return i >= 0 ? argv[i + 1] : undefined
}
const target = (opt('target') ?? process.env.MATEMIND_CHAOS_TARGET ?? 'refhub') as Target
const only = opt('only')?.split(',').map(Number)
const repeat = Number(opt('repeat') ?? 1)
const bugs = opt('bug')?.split(',') ?? []
const outDir = resolve(opt('out') ?? resolve(import.meta.dir, 'out'))
const keep = flag('keep')
/** eager (default): dispatch right after a write, like production. tick: claims only in tick (for reproducing races). */
const dispatch = opt('dispatch') ?? 'eager'
process.env.MATEMIND_DRILL_DISPATCH = dispatch
const verbose = flag('verbose')

/** Scenario files sNN-*.ts override catalog entries; the rest stay todo. */
async function loadScenarios(): Promise<Scenario[]> {
    const byId = new Map<number, Scenario>(CATALOG.map((s) => [s.id, s]))
    const dir = resolve(import.meta.dir, 'scenarios')
    for (const f of readdirSync(dir).filter((f) => /^s\d\d-.*\.ts$/.test(f) && !f.endsWith('.test.ts')).sort()) {
        const mod = (await import(resolve(dir, f))) as { scenario?: Scenario }
        if (mod.scenario) byId.set(mod.scenario.id, mod.scenario)
    }
    return [...byId.values()].sort((a, b) => a.id - b.id)
}
const ALL: Scenario[] = await loadScenarios()
const selected = ALL.filter((s) => !only || only.includes(s.id))

const GRACE_MS = 10 * 60_000
const SCENARIO_TIMEOUT_MS = Number(opt('timeout') ?? 90) * 1000

async function runOne(s: Scenario): Promise<ScenarioResult> {
    const t0 = Date.now()
    if (s.status === 'todo' || !s.run) return { id: s.id, title: s.title, status: s.status, pass: null, checks: [], hubRestarts: 0, ms: 0, signature: 'todo', log: [] }
    if (s.targets && !s.targets.includes(target)) return { id: s.id, title: s.title, status: s.status, pass: null, checks: [], hubRestarts: 0, ms: 0, signature: `skip:${target}`, log: [`not for target ${target}`] }
    // A failing seed or a hub that will not start fails this scenario only, never the whole run.
    let seedDb: string | undefined
    let d: Drill
    try {
        seedDb = s.seedDb ? await s.seedDb() : undefined
        d = await Drill.start(`s${String(s.id).padStart(2, '0')}`, { target, bugs, keep, verbose, seedDb })
    } catch (e) {
        const error = `setup failed: ${e instanceof Error ? e.message : String(e)}`
        return { id: s.id, title: s.title, status: s.status, pass: false, checks: [], error, hubRestarts: 0, ms: Date.now() - t0, signature: JSON.stringify({ setup: error }), log: [] }
    }
    const checks: Check[] = []
    let error: string | undefined
    let spec = {}
    try {
        const body = async () => {
            const out = await s.run!(d, { expect: (name, ok, detail) => checks.push({ name, ok, detail: ok ? undefined : detail }) })
            spec = out?.spec ?? {}
            // grace period: let leases, resends and late callbacks settle in virtual time
            await d.flush().catch(() => {})
            await d.passTime(GRACE_MS, 60_000)
            await d.settle()
        }
        // A hung hub call must fail the scenario, not block the whole run.
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
            body(),
            new Promise<never>((_, rej) => {
                timer = setTimeout(() => rej(new Error(`scenario timed out after ${SCENARIO_TIMEOUT_MS / 1000}s (wall clock)`)), SCENARIO_TIMEOUT_MS)
            }),
        ]).finally(() => clearTimeout(timer))
    } catch (e) {
        error = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    }
    let hub: any = null
    try {
        hub = d.hubAlive() ? await d.hubState() : null
    } catch {}
    const runner = await d.runnerState().catch(() => ({ sessions: {} }))
    await d.collectResults().catch(() => {})
    const inv = checkInvariants(d.ledgers, hub, runner, { ...spec, skipConsistency: !hub })
    if (!hub) inv.push({ name: '最终一致', ok: false, detail: 'hub 不可达，无法核对' })
    // No false green: every kill point the scenario armed must have killed the hub (kill ledger written by the hook).
    const kills = d.readKills()
    const unfired = d.armed.filter((k) => !kills.includes(k))
    if (d.armed.length) inv.push({ name: '故障点都触发', ok: unfired.length === 0, detail: unfired.length ? `没触发: ${unfired.join(', ')}` : undefined })
    // Drills never call outside hosts (paid APIs). The drill hub logs every blocked attempt.
    if (target === 'v2') {
        const ext = readJsonl<{ host: string; path: string }>(`${d.dir}/ledgers/external.jsonl`)
        inv.push({ name: '没有外部调用', ok: ext.length === 0, detail: ext.length ? [...new Set(ext.map((e) => e.host + e.path))].join(', ') : undefined })
    }
    const all = [...inv, ...checks]
    const pass = !error && all.every((c) => c.ok)
    // signature: scenario-level facts only (no hub-generated ids), so repeats are comparable
    const ex = d.ledgers.readExec().map((e) => `${e.msg}:${e.ev}`)
    const rs = d.ledgers.readResult().map((r) => `${r.msg}:${r.kind}`)
    // Check names may embed generated ids (round, line, session); they are not part of the outcome.
    const stripIds = (t: string) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>').replace(/\b(r|q|s\d+)[-_][A-Za-z0-9_-]{6,}/g, '<id>')
    const signature = JSON.stringify({ checks: all.map((c) => `${stripIds(c.name)}=${c.ok}`).sort(), ex: ex.sort(), rs: rs.sort(), error: !!error })
    const res: ScenarioResult = { id: s.id, title: s.title, status: s.status, pass, checks: all, error, hubRestarts: d.hubRestarts, ms: Date.now() - t0, signature, log: d.log, dir: keep ? d.dir : undefined }
    await d.stop()
    return res
}

function mdTable(results: ScenarioResult[][]) {
    const lines = ['| # | 场景 | 结果 | 一致 | hub 重启 | 失败的检查 |', '|---|---|---|---|---|---|']
    for (const runs of results) {
        const r = runs[0]!
        const same = runs.every((x) => x.signature === r.signature)
        const status = r.pass === null ? '未开始' : runs.every((x) => x.pass) ? '通过' : '失败'
        const failed = runs
            .flatMap((x) => [...(x.error ? [`错误: ${x.error}`] : []), ...x.checks.filter((c) => !c.ok).map((c) => `${c.name}${c.detail ? `（${c.detail}）` : ''}`)])
            .filter((v, i, a) => a.indexOf(v) === i)
            .join('；')
            .replace(/\|/g, '/')
        lines.push(`| ${r.id} | ${r.title} | ${status} | ${r.pass === null ? '—' : same ? `${runs.length}/${runs.length}` : '不一致'} | ${r.pass === null ? '—' : r.hubRestarts} | ${failed || '—'} |`)
    }
    return lines.join('\n')
}

const results: ScenarioResult[][] = []
console.log(`chaos target=${target} dispatch=${dispatch} scenarios=${selected.map((s) => s.id).join(',')} repeat=${repeat}${bugs.length ? ` bugs=${bugs}` : ''}`)
for (const s of selected) {
    const runs: ScenarioResult[] = []
    for (let i = 0; i < (s.status === 'todo' ? 1 : repeat); i++) {
        const r = await runOne(s)
        runs.push(r)
        const tag = r.pass === null ? 'TODO' : r.pass ? 'PASS' : 'FAIL'
        console.log(`${tag.padEnd(4)} #${String(s.id).padStart(2)} ${s.title}${repeat > 1 && r.pass !== null ? ` (run ${i + 1})` : ''} ${r.pass === null ? '' : `${r.ms}ms`}`)
        if (r.pass === false) {
            if (r.error) console.log(`       error: ${r.error}`)
            for (const c of r.checks.filter((c) => !c.ok)) console.log(`       ✗ ${c.name}${c.detail ? `: ${c.detail}` : ''}`)
        }
    }
    results.push(runs)
}
mkdirSync(outDir, { recursive: true })
const md = mdTable(results)
writeFileSync(`${outDir}/results.json`, JSON.stringify({ target, repeat, bugs, at: new Date().toISOString(), results }, null, 2))
writeFileSync(`${outDir}/results.md`, md + '\n')
console.log('\n' + md)
// Core scenarios skipped for this target (targets excludes it) do not count.
const coreRuns = results.filter((r) => r[0]!.status === 'core' && r[0]!.pass !== null)
const skipped = results.filter((r) => r[0]!.status === 'core' && r[0]!.pass === null).map((r) => r[0]!.id)
if (skipped.length) console.log(`skipped for target ${target}: ${skipped.join(',')}`)
const deterministic = coreRuns.every((runs) => runs.every((x) => x.signature === runs[0]!.signature))
const ok = deterministic && coreRuns.every((runs) => runs.every((x) => x.pass))
console.log(`\ncore: ${coreRuns.filter((runs) => runs.every((x) => x.pass)).length}/${coreRuns.length} passed${repeat > 1 ? `, deterministic=${deterministic}` : ''}`)
process.exit(ok ? 0 : 1)
