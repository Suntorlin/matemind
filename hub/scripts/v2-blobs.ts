#!/usr/bin/env bun
/**
 * Large pictures of the database in files (hub/src/blobs).
 *
 *   bun hub/scripts/v2-blobs.ts <move|restore|check|gc> --db <matemind.db> [--blobs <folder>] [--apply]
 *       [--only messages|pages] [--batch-mb 4] [--pause-ms 100] [--limit <rows>] [--json]
 *
 * move     pictures of old rows into files. Ctrl-C ends it after the batch; run it again to go on.
 * restore  the way back: pictures from the files into the rows. Stop the hub first: it can wait for seconds.
 * check    are the files of all rows there and whole? Exit 1 when not.
 * gc       files that no row names: aside for 7 days, then deleted.
 *
 * Without --apply nothing is written. --blobs: default <folder of the db>/v2-attachments/blobs.
 */
import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BLOBS_FOLDER, BlobStore } from '../src/blobs/blobStore'
import { BLOB_TABLES, check, moveOld, putBack, sweep, type BlobTable } from '../src/blobs/maintain'

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: {
    db: { type: 'string' }, blobs: { type: 'string' }, apply: { type: 'boolean', default: false }, only: { type: 'string' },
    'batch-mb': { type: 'string', default: '4' }, 'pause-ms': { type: 'string', default: '100' }, limit: { type: 'string' }, json: { type: 'boolean', default: false },
} })
const command = positionals[0]
const usage = (why: string): never => { console.error(`${why}\nusage: v2-blobs.ts <move|restore|check|gc> --db <matemind.db> [--blobs <folder>] [--apply] [--only messages|pages] [--batch-mb 4] [--pause-ms 100] [--limit <rows>] [--json]`); process.exit(2) }
const number = (name: string, v: string): number => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : usage(`--${name} is not a number`) }

if (!command || !['move', 'restore', 'check', 'gc'].includes(command)) usage('which command?')
if (!o.db || !existsSync(o.db)) usage('--db: no such file')
if (o.only && !BLOB_TABLES.includes(o.only as BlobTable)) usage('--only: messages or pages')

const path = resolve(o.db!), writes = o.apply && (command === 'move' || command === 'restore')
// Not readonly: a database whose hub was stopped has no -shm file, and SQLite cannot open it that way.
const db = new Database(path, { readwrite: true, create: false })
if (!writes) db.exec('PRAGMA query_only = ON')
db.exec('PRAGMA busy_timeout = 10000')
const blobs = new BlobStore(resolve(o.blobs ?? process.env.MATEMIND_V2_ATTACHMENTS_DIR ?? join(dirname(path), 'v2-attachments'), ...(o.blobs ? [] : [BLOBS_FOLDER])))
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`
const say = (line: string) => { if (!o.json) console.log(line) }

let stop = false
process.on('SIGINT', () => { stop = true })
process.on('SIGTERM', () => { stop = true })

let ok = true
if (command === 'move' || command === 'restore') {
    const result = await (command === 'move' ? moveOld : putBack)(db, blobs, {
        apply: o.apply!, tables: o.only ? [o.only as BlobTable] : BLOB_TABLES, batchBytes: number('batch-mb', o['batch-mb']!) * 1024 * 1024,
        pauseMs: number('pause-ms', o['pause-ms']!), limit: o.limit ? number('limit', o.limit) : undefined, stop: () => stop, log: (l) => console.error(l),
    })
    for (const r of result) {
        const locks = [...r.lockMs].sort((a, b) => a - b)
        say(o.apply
            ? `${r.table}: ${r.changed} rows changed, ${mb(r.before)} → ${mb(r.after)}; ${r.unchanged} had nothing to move, ${r.skipped} skipped; ${r.batches} transactions, lock median ${(locks[locks.length >> 1] ?? 0).toFixed(1)} ms, longest ${(locks.at(-1) ?? 0).toFixed(1)} ms; ${(r.ms / 1000).toFixed(1)} s${r.stopped ? '; stopped early, run it again to go on' : ''}`
            : `${r.table}: ${r.looked} rows (${mb(r.before)}) to look at. Nothing written; add --apply.`)
        ok &&= r.skipped === 0
    }
    if (o.json) console.log(JSON.stringify(result))
} else if (command === 'check') {
    const r = check(db, blobs)
    ok = r.missing.length === 0 && r.damaged.length === 0
    say(`${r.used} pictures named by rows, ${r.files} files (${mb(r.bytes)}); missing ${r.missing.length}, damaged ${r.damaged.length}, not named by any row ${r.unused}`)
    for (const h of [...r.missing, ...r.damaged].slice(0, 20)) say(`  ${h}`)
    if (o.json) console.log(JSON.stringify(r))
} else {
    const r = sweep(db, blobs, { apply: o.apply! })
    say(`${o.apply ? '' : 'would be: '}${r.aside} files aside (${mb(r.bytes)}), ${r.deleted} deleted from the trash, ${r.back} taken back`)
    if (o.json) console.log(JSON.stringify(r))
}
db.close()
process.exit(ok ? 0 : 1)
