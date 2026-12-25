/**
 * Shared state of one migration run.
 */
import type { Database } from 'bun:sqlite'

export interface MigrateOptions {
    /** v1 vault root; employee home_path is relative to it. */
    vaultSrc: string | null
    /** v2 vault root; identity files are copied here, never written in vaultSrc. */
    vaultDst: string | null
    /** v1 Matemind data dir (~/.matemind): reports/, claude-accounts.json. */
    dataSrc: string | null
    /** v2 Matemind data dir. */
    dataDst: string | null
    /** Base URL of the old instance, used for read-only session links. */
    legacyBaseUrl: string
    /** Fixed clock so a re-run writes identical rows. */
    now: number
    /** Leave an existing claude-accounts.json in dataDst alone (the new instance has its own pool). */
    keepAccounts?: boolean
    /** Working directory root for employees the migration creates (主管). Default: the overseer's parent folder. */
    workRoot?: string | null
}

export interface StepStats {
    read: number
    written: number
    skipped: number
    notes: string[]
}

export interface StepVerify {
    ok: boolean
    diffs: string[]
    /** Expected differences with reason: counted, explained, not failures. */
    explained: string[]
    samples: SampleCheck[]
}

export interface SampleCheck {
    object: string
    id: string
    fields: { field: string; src: unknown; dst: unknown; ok: boolean; why?: string }[]
}

export interface MigrationStep {
    name: string
    label: string
    run(src: Database, dst: Database, opts: MigrateOptions): StepStats
    verify(src: Database, dst: Database, opts: MigrateOptions): StepVerify
}

export function stats(read = 0, written = 0, skipped = 0, notes: string[] = []): StepStats {
    return { read, written, skipped, notes }
}

/** Deterministic sample: rows whose id sorts first after hashing, so re-runs pick the same rows. */
export function sampleIds(ids: string[], n: number): string[] {
    const h = (s: string) => {
        let x = 2166136261
        for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619) >>> 0
        return x
    }
    return [...ids].sort((a, b) => h(a) - h(b) || a.localeCompare(b)).slice(0, n)
}

export function field(fieldName: string, src: unknown, dst: unknown, why?: string): SampleCheck['fields'][number] {
    const norm = (v: unknown) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)
    const ok = why !== undefined ? true : JSON.stringify(norm(src)) === JSON.stringify(norm(dst))
    return { field: fieldName, src, dst, ok, why }
}
