/**
 * Large pictures live in files, not in the database. A file is named by the SHA-256 of its bytes, so the same picture is
 * kept once however many messages or reports show it. The rows keep a reference (messageMedia.ts, pageMedia.ts).
 *
 * Folder: <MATEMIND_HOME>/v2-attachments/blobs/<first 2 hex>/<hash>. It is inside the attachments folder on purpose: one folder
 * to back up. Files never change. They go only through sweep() (hub/scripts/v2-blobs.ts gc), first to .trash.
 */
import type { Database } from 'bun:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const BLOBS_FOLDER = 'blobs'
export const TRASH_FOLDER = '.trash'
/** Base64 shorter than this stays in the row: a small file costs more than it saves. */
export const MIN_BLOB_BASE64 = 8 * 1024

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
export const isHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)

const sizeOf = (path: string): number | null => {
    try { return statSync(path).size } catch { return null }
}

export class BlobStore {
    constructor(readonly dir: string) {}

    pathOf(hash: string): string {
        if (!isHash(hash)) throw new Error('not a blob hash')
        return join(this.dir, hash.slice(0, 2), hash)
    }

    trashPathOf(hash: string): string {
        if (!isHash(hash)) throw new Error('not a blob hash')
        return join(this.dir, TRASH_FOLDER, hash)
    }

    /**
     * Keeps the bytes and gives their hash. Written to a file of its own first and then renamed, so nobody reads half a
     * file and two writers of one picture do not meet. durable: on the disk before this returns (for a move of old rows).
     */
    put(bytes: Uint8Array, opts: { durable?: boolean } = {}): string {
        const hash = sha256(bytes), path = this.pathOf(hash)
        // Another size: the file was cut short (power went before it was on the disk). Written again.
        if (sizeOf(path) === bytes.byteLength) {
            // The sweep leaves young files alone: one that is used again counts as young.
            const now = new Date()
            try {
                utimesSync(path, now, now)
                return hash
            } catch { /* the sweep took it this moment: write it again */ }
        }
        const folder = dirname(path), tmp = join(folder, `.${hash}.${randomUUID()}.tmp`)
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        try {
            const fd = openSync(tmp, 'wx', 0o600)
            try {
                for (let at = 0; at < bytes.byteLength;) at += writeSync(fd, bytes, at)
                if (opts.durable) fsyncSync(fd)
            } finally { closeSync(fd) }
            renameSync(tmp, path)
        } catch (error) {
            rmSync(tmp, { force: true })
            throw error
        }
        return hash
    }

    /** Where the file is, or null. One that the sweep put aside comes back. */
    find(hash: string): string | null {
        if (!isHash(hash)) return null
        const path = this.pathOf(hash)
        if (existsSync(path)) return path
        try {
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
            renameSync(this.trashPathOf(hash), path)
            return path
        } catch { return null }
    }

    read(hash: string): Buffer | null {
        const path = this.find(hash)
        if (!path) return null
        try { return readFileSync(path) } catch { return null }
    }
}

/** The bytes of a base64 text, or null when writing them out again would not give the same text. */
export function bytesOf(base64: string): Buffer | null {
    const bytes = Buffer.from(base64, 'base64')
    return bytes.toString('base64') === base64 ? bytes : null
}

/** Which folder belongs to a database. Without one (tests, tools) everything stays in the rows. */
const bound = new WeakMap<Database, BlobStore>()
export const bindBlobs = (db: Database, blobs: BlobStore): void => void bound.set(db, blobs)
export const blobsOf = (db: Database): BlobStore | null => bound.get(db) ?? null
