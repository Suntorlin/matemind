/**
 * Command line for the v1 → v2 migration.
 *
 *   bun hub/scripts/v2-migrate.ts --dst <v2.db> [--snapshot <snap.db> | --snapshot-from <live matemind.db>]
 *       [--vault-src <dir>] [--vault-dst <dir>] [--data-src <~/.matemind>] [--data-dst <v2 data dir>]
 *       [--keep-accounts] [--legacy-url <old instance URL, or env MATEMIND_V1_URL>] [--report <out.md>] [--twice] [--fresh] [--now <ms>]
 *
 * The live database is only read through createSnapshot (mode=ro, one read transaction).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Database } from 'bun:sqlite'
import { V2_TABLES } from '../db/schema'
import type { MigrateOptions } from './context'
import { runMigration, STANDALONE_STEPS, STEPS, type StepResult } from './fromV1'
import { createSnapshot, filesInUse, KEPT_V1_TABLES, openSnapshot, openTarget } from './io'
import { grepRemovedNames, renderReport } from './report'
import { columns, quoteIdent, tableExists } from './util'

type Args = Record<string, string | true>

function parseArgs(argv: string[]): Args {
    const out: Args = {}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]!
        if (!a.startsWith('--')) continue
        const next = argv[i + 1]
        if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true
        else { out[a.slice(2)] = next; i++ }
    }
    return out
}

const str = (a: Args, k: string): string | null => (typeof a[k] === 'string' ? (a[k] as string) : null)

/** Content fingerprint of everything the migration writes (row order independent). */
export function fingerprint(db: Database): string {
    const h = createHash('sha256')
    const skip = new Set(['memory_fts', 'v2_migrations'])
    for (const t of [...V2_TABLES, ...KEPT_V1_TABLES].filter((t) => !skip.has(t)).sort()) {
        if (!tableExists(db, t)) continue
        const cols = columns(db, t).map(quoteIdent).join(', ')
        const rows = db.query(`SELECT ${cols} FROM ${quoteIdent(t)}`).values() as unknown[][]
        const lines = rows.map((r) => JSON.stringify(r, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v))).sort()
        h.update(`${t}\n${lines.join('\n')}\n`)
    }
    return h.digest('hex')
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
    const a = parseArgs(argv)
    const dstPath = str(a, 'dst')
    if (!dstPath || a.help) {
        console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0])
        return dstPath ? 0 : 2
    }
    // --only <steps>: run some steps on an existing database. roles and owners need no snapshot,
    // so AD-35 can be applied to a live instance's database (hub stopped) without a full swap.
    const only = str(a, 'only')?.split(',').map((x) => x.trim()).filter(Boolean) ?? null
    const steps = only ? STEPS.filter((s) => only.includes(s.name)) : STEPS
    if (only && steps.length !== only.length) { console.error(`unknown step in --only; steps: ${STEPS.map((s) => s.name).join(', ')}`); return 2 }
    if (only && a.fresh) { console.error('--fresh cannot be used with --only (it would delete the database)'); return 2 }
    const standalone = !!only && steps.every((s) => STANDALONE_STEPS.has(s.name))
    let snapPath = str(a, 'snapshot')
    const from = str(a, 'snapshot-from')
    if (from) {
        snapPath = snapPath ?? resolve(dirname2(dstPath), `v1-snapshot-${Date.now()}.db`)
        const r = createSnapshot(resolve(from), resolve(snapPath))
        console.log(`snapshot: ${r.path} (${r.tables} tables)`)
    }
    if (!snapPath && !standalone) { console.error('need --snapshot <file> or --snapshot-from <live matemind.db>'); return 2 }
    // Never write a database another process has open (a running hub): write a new file and swap it in while the hub is stopped.
    const busy = filesInUse(resolve(dstPath))
    if (busy.length) {
        console.error(`${dstPath} is open by pid ${busy.join(', ')} (a running hub?). Stop it, or write to a new file (e.g. <MATEMIND_HOME>/migrate/out-<time>.db) and swap it in while the hub is stopped.`)
        return 3
    }
    if (a.fresh) for (const s of ['', '-wal', '-shm']) rmSync(`${dstPath}${s}`, { force: true })

    const src = snapPath ? openSnapshot(resolve(snapPath)) : new Database(':memory:')
    const meta = snapPath ? (src.query('SELECT taken_at, source FROM _snapshot').get() as { taken_at: number; source: string } | null) : null
    const opts: MigrateOptions = {
        vaultSrc: str(a, 'vault-src'),
        vaultDst: str(a, 'vault-dst'),
        dataSrc: str(a, 'data-src'),
        dataDst: str(a, 'data-dst'),
        legacyBaseUrl: str(a, 'legacy-url') ?? process.env.MATEMIND_V1_URL ?? '',
        // Fixed clock: the snapshot time, so re-runs write identical rows.
        now: Number(str(a, 'now') ?? meta?.taken_at ?? Date.now()),
        workRoot: str(a, 'work-root'),
        keepAccounts: a['keep-accounts'] === true,
    }
    if (!opts.legacyBaseUrl && steps.some((s) => s.name === 'legacy_sessions')) { console.error('need --legacy-url <old instance URL> (or env MATEMIND_V1_URL) for read-only session links'); return 2 }
    if (opts.vaultSrc && opts.vaultDst && resolve(opts.vaultSrc) === resolve(opts.vaultDst)) { console.error('--vault-dst must differ from --vault-src (identity files are rewritten)'); return 2 }
    if (opts.dataSrc && opts.dataDst && resolve(opts.dataSrc) === resolve(opts.dataDst)) { console.error('--data-dst must differ from --data-src'); return 2 }

    const dst = openTarget(resolve(dstPath), src)
    let results: StepResult[] = runMigration(src, dst, opts, steps)
    let runs: { first: string; second: string } | null = null
    if (a.twice) {
        const first = fingerprint(dst)
        results = runMigration(src, dst, opts, steps)
        runs = { first, second: fingerprint(dst) }
    }
    const repoRoot = resolve(new URL('.', import.meta.url).pathname, '../../../..')
    const grep = existsSync(join(repoRoot, '.git')) ? grepRemovedNames(repoRoot) : null
    const md = renderReport({ results, snapshot: { path: snapPath ? resolve(snapPath) : '（无，只跑 --only 的步骤）', takenAt: meta?.taken_at ?? null, source: meta?.source ?? null }, target: resolve(dstPath), grep, runs })
    const reportPath = str(a, 'report')
    if (reportPath) writeFileSync(reportPath, md)
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'DIFF'} ${r.step.padEnd(16)} read=${r.read} written=${r.written} skipped=${r.skipped} diffs=${r.diffs.length} ${r.ms}ms`)
    if (runs) console.log(`idempotent: ${runs.first === runs.second}`)
    if (grep) console.log(`grep hits: ${grep.length}`)
    if (reportPath) console.log(`report: ${reportPath}`)
    dst.close()
    src.close()
    const diffs = results.reduce((n, r) => n + r.diffs.length, 0)
    return diffs === 0 && (!runs || runs.first === runs.second) ? 0 : 1
}

function dirname2(p: string): string {
    return resolve(p, '..')
}
