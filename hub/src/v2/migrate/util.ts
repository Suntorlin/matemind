/**
 * Small helpers shared by the v1 → v2 migration steps.
 */
import type { Database } from 'bun:sqlite'

export const NS = 'default'

/** legacy_ref value for a v1 row. Unique per (table, id), so re-runs upsert instead of duplicating. */
export function legacyRef(table: string, id: string): string {
    return `v1:${table}:${id}`
}

export function tableExists(db: Database, name: string): boolean {
    return !!db.query("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(name)
}

export function columns(db: Database, table: string): string[] {
    return (db.query(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[]).map((r) => r.name)
}

export function quoteIdent(name: string): string {
    return `"${name.replaceAll('"', '""')}"`
}

export function count(db: Database, sql: string, ...params: unknown[]): number {
    const row = db.query(sql).get(...(params as never[])) as Record<string, number> | null
    return row ? Number(Object.values(row)[0] ?? 0) : 0
}

/**
 * Upsert one row. Never uses INSERT OR REPLACE: REPLACE deletes the old row first and fires
 * ON DELETE CASCADE on child tables. ON CONFLICT DO UPDATE keeps children intact.
 */
export function upsert(db: Database, table: string, row: Record<string, unknown>, conflict: string[]): void {
    const cols = Object.keys(row)
    const placeholders = cols.map(() => '?').join(', ')
    const updates = cols.filter((c) => !conflict.includes(c)).map((c) => `${quoteIdent(c)} = excluded.${quoteIdent(c)}`)
    const sql = `INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders}) ON CONFLICT(${conflict.map(quoteIdent).join(', ')}) DO ${updates.length ? `UPDATE SET ${updates.join(', ')}` : 'NOTHING'}`
    db.query(sql).run(...(cols.map((c) => normalize(row[c])) as never[]))
}

function normalize(v: unknown): unknown {
    if (v === undefined) return null
    if (typeof v === 'boolean') return v ? 1 : 0
    return v
}

/** Copy rows of a table that has the same name in v1 and v2, over the shared columns, keyed by pk. */
export function copySameTable(src: Database, dst: Database, table: string, pk: string[], override: (row: Record<string, unknown>) => Record<string, unknown> = (r) => r, where = ''): number {
    const dstCols = new Set(columns(dst, table))
    const shared = columns(src, table).filter((c) => dstCols.has(c))
    const rows = src.query(`SELECT ${shared.map(quoteIdent).join(', ')} FROM ${quoteIdent(table)} ${where}`).all() as Record<string, unknown>[]
    for (const r of rows) upsert(dst, table, override(r), pk)
    return rows.length
}

export function parseJson<T>(s: unknown, fallback: T): T {
    if (typeof s !== 'string' || !s) return fallback
    try {
        return JSON.parse(s) as T
    } catch {
        return fallback
    }
}

/** Stable short slug for ids derived from free text (domain names). */
export function slug(s: string): string {
    const base = s.trim().toLowerCase().replace(/[^a-z0-9一-鿿]+/g, '-').replace(/^-+|-+$/g, '')
    return base || 'x'
}
