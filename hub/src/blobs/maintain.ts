/**
 * Work on the stored pictures outside the hub: move the ones of old rows into files, put them back, check, clean up.
 * It runs next to a running hub: reads take no lock, each write is a short transaction of its own.
 */
import type { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { MIN_BLOB_BASE64, sha256, TRASH_FOLDER, type BlobStore } from './blobStore'
import { restoreMedia, storeMedia } from './messageMedia'
import { restorePage, storePage } from './pageMedia'

export type BlobTable = 'messages' | 'pages'
export const BLOB_TABLES: readonly BlobTable[] = ['messages', 'pages']

interface Shape { table: string; column: string; /** Rows worth a look, for move and for restore. */ old: string; moved: string; store: (v: string, b: BlobStore) => string; restore: (v: string, b: BlobStore) => string }
const SHAPES: Record<BlobTable, Shape> = {
    messages: {
        table: 'messages', column: 'content',
        old: `instr(content, '"type":"base64"') > 0`, moved: `instr(content, '"blob":"sha256:') > 0`,
        store: (v, b) => JSON.stringify(storeMedia(JSON.parse(v), b, { durable: true, strict: true })),
        restore: (v, b) => JSON.stringify(restoreMedia(JSON.parse(v), b)),
    },
    pages: {
        table: 'report_pages', column: 'html',
        old: `instr(html, ';base64,') > 0`, moved: `instr(html, ';matemind-blob,sha256:') > 0`,
        store: (v, b) => storePage(v, b, { durable: true, strict: true }),
        restore: (v, b) => restorePage(v, b, { strict: true }),
    },
}

export interface RunOptions {
    tables?: readonly BlobTable[]
    /** false: only counts. */ apply: boolean
    /** Text of the rows that go into one transaction, at most (one row can be more). */ batchBytes?: number
    /** Rest between two transactions, so the hub gets its turn. */ pauseMs?: number
    /** Stop after this many changed rows. */ limit?: number
    /** Asked before each batch: true ends the run. The rows done stay done; the next run goes on with the rest. */ stop?: () => boolean
    log?: (line: string) => void
}
export interface TableResult { table: BlobTable; looked: number; changed: number; unchanged: number; skipped: number; before: number; after: number; batches: number; lockMs: number[]; ms: number; stopped: boolean }

async function run(db: Database, blobs: BlobStore, direction: 'move' | 'restore', opts: RunOptions): Promise<TableResult[]> {
    const out: TableResult[] = [], batchBytes = opts.batchBytes ?? 4 * 1024 * 1024
    let left = opts.limit ?? Number.POSITIVE_INFINITY
    for (const name of opts.tables ?? BLOB_TABLES) {
        const s = SHAPES[name], started = performance.now()
        const r: TableResult = { table: name, looked: 0, changed: 0, unchanged: 0, skipped: 0, before: 0, after: 0, batches: 0, lockMs: [], ms: 0, stopped: false }
        const where = direction === 'move' ? `length(${s.column}) >= ${MIN_BLOB_BASE64} AND ${s.old}` : s.moved
        const ids = (db.query(`SELECT rowid AS n FROM ${s.table} WHERE ${where} ORDER BY rowid`).all() as { n: number }[]).map((x) => x.n)
        const read = db.query(`SELECT ${s.column} AS v FROM ${s.table} WHERE rowid = ?`)
        // Only the text that was read and checked is replaced: a row that changed in the meantime is left for the next run.
        const write = db.query(`UPDATE ${s.table} SET ${s.column} = ? WHERE rowid = ? AND ${s.column} = ?`)
        let batch: { n: number; was: string; now: string }[] = [], size = 0
        const flush = async () => {
            if (!batch.length) return
            const t = performance.now()
            db.exec('BEGIN IMMEDIATE')
            const held = performance.now()
            let changed = 0
            try {
                for (const b of batch) {
                    if (write.run(b.now, b.n, b.was).changes) { changed += 1; r.before += Buffer.byteLength(b.was); r.after += Buffer.byteLength(b.now) } else r.skipped += 1
                }
                db.exec('COMMIT')
            } catch (error) {
                db.exec('ROLLBACK')
                throw error
            }
            r.lockMs.push(performance.now() - held)
            r.changed += changed; r.batches += 1
            batch = []; size = 0
            if (r.batches % 20 === 0) opts.log?.(`${name}: ${r.looked}/${ids.length} rows looked at, ${r.changed} changed, waited ${Math.round(held - t)} ms for the lock`)
            await Bun.sleep(opts.pauseMs ?? 100)
        }
        for (const n of ids) {
            if (left <= 0 || opts.stop?.()) { r.stopped = true; break }
            const was = (read.get(n) as { v: string } | null)?.v
            r.looked += 1
            if (was === undefined) { r.skipped += 1; continue }
            if (!opts.apply) { r.before += Buffer.byteLength(was); continue }
            let now: string
            try {
                // move: the files are written and on the disk, and read back from there they give the same text, letter for letter.
                now = direction === 'move' ? s.store(was, blobs) : s.restore(was, blobs)
                if (now === was) { r.unchanged += 1; continue }
                if (direction === 'move' && s.restore(now, blobs) !== was) throw new Error('read back from the files the text is not the same')
            } catch (error) {
                r.skipped += 1
                opts.log?.(`${name} row ${n} stays as it is: ${error instanceof Error ? error.message : error}`)
                // A full disk does not get better with the next row.
                if ((error as { code?: string }).code === 'ENOSPC') throw error
                continue
            }
            // The larger side counts: a restore writes large texts over small ones, and the hub waits for the lock.
            const weight = Math.max(was.length, now.length)
            if (batch.length && size + weight > batchBytes) await flush()
            batch.push({ n, was, now }); size += weight; left -= 1
        }
        await flush()
        r.ms = performance.now() - started
        out.push(r)
        if (r.stopped) break
    }
    return out
}

export const moveOld = (db: Database, blobs: BlobStore, opts: RunOptions) => run(db, blobs, 'move', opts)
export const putBack = (db: Database, blobs: BlobStore, opts: RunOptions) => run(db, blobs, 'restore', opts)

/** Every hash that a row names, with the rows that name it. */
export function usedHashes(db: Database): Map<string, number> {
    const used = new Map<string, number>()
    for (const s of Object.values(SHAPES)) {
        for (const { v } of db.query(`SELECT ${s.column} AS v FROM ${s.table} WHERE ${s.moved}`).iterate() as Iterable<{ v: string }>) {
            for (const [, hash] of v.matchAll(/(?:"blob":"|;matemind-blob,)sha256:([0-9a-f]{64})/g)) used.set(hash!, (used.get(hash!) ?? 0) + 1)
        }
    }
    return used
}

const files = (dir: string): string[] => existsSync(dir) ? readdirSync(dir) : []
export function storedHashes(blobs: BlobStore): string[] {
    return files(blobs.dir).filter((d) => /^[0-9a-f]{2}$/.test(d)).flatMap((d) => files(join(blobs.dir, d)).filter((f) => /^[0-9a-f]{64}$/.test(f)))
}

/** Are the files of all rows there and whole? For a backup, and before and after a move. */
export function check(db: Database, blobs: BlobStore): { used: number; files: number; bytes: number; missing: string[]; damaged: string[]; unused: number } {
    const used = usedHashes(db), stored = new Set(storedHashes(blobs)), missing: string[] = [], damaged: string[] = []
    let bytes = 0
    for (const hash of used.keys()) {
        const b = blobs.read(hash)
        if (!b) missing.push(hash)
        else if (sha256(b) !== hash) damaged.push(hash)
    }
    for (const hash of stored) bytes += statSync(blobs.pathOf(hash)).size
    return { used: used.size, files: stored.size, bytes, missing, damaged, unused: [...stored].filter((h) => !used.has(h)).length }
}

/**
 * Files that no row names any more (their session was deleted, their report changed): first aside into .trash, gone for good
 * after trashMs. A young file is left alone, its row may be on the way. find() takes a file back out of .trash.
 */
export function sweep(db: Database, blobs: BlobStore, opts: { apply: boolean; now?: number; graceMs?: number; trashMs?: number }): { aside: number; bytes: number; deleted: number; back: number } {
    const now = opts.now ?? Date.now(), grace = opts.graceMs ?? 24 * 3_600_000, keep = opts.trashMs ?? 7 * 86_400_000
    const out = { aside: 0, bytes: 0, deleted: 0, back: 0 }, trash = join(blobs.dir, TRASH_FOLDER)
    // The list of files first and the rows after it: a row written in between is seen.
    const old = storedHashes(blobs).filter((h) => now - statSync(blobs.pathOf(h)).mtimeMs > grace), used = usedHashes(db)
    for (const hash of old) {
        if (used.has(hash)) continue
        const path = blobs.pathOf(hash), st = statSync(path)
        if (now - st.mtimeMs <= grace) continue // used again since the list was made
        out.aside += 1; out.bytes += st.size
        if (!opts.apply) continue
        mkdirSync(trash, { recursive: true, mode: 0o700 })
        renameSync(path, blobs.trashPathOf(hash))
        utimesSync(blobs.trashPathOf(hash), new Date(now), new Date(now))
    }
    for (const hash of files(trash)) {
        if (!/^[0-9a-f]{64}$/.test(hash)) continue
        if (used.has(hash)) { out.back += 1; if (opts.apply) blobs.find(hash) } else if (now - statSync(join(trash, hash)).mtimeMs > keep) { out.deleted += 1; if (opts.apply) rmSync(join(trash, hash)) }
    }
    return out
}
