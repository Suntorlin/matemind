/**
 * Archive of old events: rows older than the retention go to NDJSON.gz files, then leave the table.
 *
 * Range rule (plan §11, G-R18/N-R10): fix archive_cutoff_id first, then export and delete only
 * ids <= min(cutoff, every consumer cursor). Export and delete use the same range, so a row is
 * never deleted unexported, and no consumer loses an event it has not read yet.
 *
 * The work runs in a child process (archiveWorker.ts) started by the 04:30 tick, so streaming
 * I/O never blocks the scheduler. `runArchive` is the same work in-process, for the worker and tests.
 */
import type { Database } from 'bun:sqlite'
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createGzip } from 'node:zlib'
import { createHash } from 'node:crypto'

export const EVENT_RETAIN_MS = 90 * 86_400_000
const PAGE = 5000
const DELETE_CHUNK = 10_000

export type ArchiveRange = { fromId: number; toId: number }

/** The id range that may be archived now, or null when nothing qualifies. */
export function archiveRange(db: Database, now: number, retainMs = EVENT_RETAIN_MS): ArchiveRange | null {
    const cutoff = db.query('SELECT MAX(id) AS id FROM line_events WHERE at < ?').get(now - retainMs) as { id: number | null }
    if (!cutoff?.id) return null
    const cursors = db.query('SELECT MIN(cursor) AS c FROM event_cursors').get() as { c: number | null }
    const toId = Math.min(cutoff.id, cursors?.c ?? 0)
    const from = db.query('SELECT MIN(id) AS id FROM line_events').get() as { id: number | null }
    if (!from?.id || toId < from.id) return null
    return { fromId: from.id, toId }
}

export type ArchiveResult = { range: ArchiveRange; path: string; rows: number; sha256: string } | null

/** Export the range to `<dir>/events-<from>-<to>.ndjson.gz`, record it, delete the rows. */
export async function runArchive(db: Database, dir: string, now: number, retainMs = EVENT_RETAIN_MS): Promise<ArchiveResult> {
    const range = archiveRange(db, now, retainMs)
    if (!range) return null
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, `events-${range.fromId}-${range.toId}.ndjson.gz`)
    const gzip = createGzip()
    const out = createWriteStream(path, { mode: 0o600 })
    const done = new Promise<void>((resolve, reject) => {
        out.on('finish', () => resolve())
        out.on('error', reject)
        gzip.on('error', reject)
    })
    gzip.pipe(out)
    let rows = 0
    let after = range.fromId - 1
    const page = db.query('SELECT id, namespace, type, line_id, actor, at, data, dedupe_key FROM line_events WHERE id > ? AND id <= ? ORDER BY id LIMIT ?')
    for (;;) {
        const batch = page.all(after, range.toId, PAGE) as { id: number }[]
        if (batch.length === 0) break
        for (const r of batch) {
            if (!gzip.write(JSON.stringify(r) + '\n')) await new Promise<void>((res) => gzip.once('drain', () => res()))
        }
        rows += batch.length
        after = batch[batch.length - 1]!.id
    }
    gzip.end()
    await done
    const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex')
    db.query('INSERT INTO event_archives (from_id, to_id, path, sha256, rows, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(range.fromId, range.toId, path, sha256, rows, now)
    // Delete in chunks so writers are never locked out for long.
    const del = db.query('DELETE FROM line_events WHERE id IN (SELECT id FROM line_events WHERE id <= ? ORDER BY id LIMIT ?)')
    for (;;) {
        const res = db.transaction(() => del.run(range.toId, DELETE_CHUNK))()
        if (res.changes < DELETE_CHUNK) break
    }
    return { range, path, rows, sha256 }
}

/** Default archive folder next to the database file. */
export function archiveDirFor(dbPath: string): string {
    return join(dirname(dbPath), 'event-archives')
}

/**
 * Start the archive in a child process. Resolves when the child exits.
 * Skipped for in-memory databases (a child cannot open them).
 */
export async function spawnArchive(dbPath: string, now: number): Promise<{ ok: boolean; output: string }> {
    if (!dbPath || dbPath === ':memory:' || dbPath.startsWith('file::memory:')) return { ok: true, output: 'skipped: in-memory database' }
    const worker = join(import.meta.dir, 'archiveWorker.ts')
    const child = Bun.spawn([process.execPath, worker, dbPath, archiveDirFor(dbPath), String(now)], { stdout: 'pipe', stderr: 'pipe' })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    return { ok: code === 0, output: (stdout + stderr).trim().slice(0, 500) }
}
