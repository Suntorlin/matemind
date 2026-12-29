/**
 * Pictures in a message. An agent's tool result carries them as { type: 'base64', media_type, data }. In the row the large
 * ones are { type: 'base64', media_type, data: '', blob: 'sha256:…', bytes }. Rows from before keep their data; both are read.
 */
import { bytesOf, isHash, MIN_BLOB_BASE64, sha256, type BlobStore } from './blobStore'

const MAX_DEPTH = 24
/** A block smaller than this counts as no picture: it goes to the page as it is. */
const MIN_MEDIA_BASE64 = 1024
const PREFIX = 'sha256:'

type Block = Record<string, unknown> & { type: 'base64'; data: string }

const blobHash = (block: Record<string, unknown>): string | null => {
    const hash = typeof block.blob === 'string' && block.blob.startsWith(PREFIX) ? block.blob.slice(PREFIX.length) : null
    return isHash(hash) ? hash : null
}
const isMedia = (v: Record<string, unknown>): v is Block =>
    v.type === 'base64' && typeof v.data === 'string' && (v.data.length >= MIN_MEDIA_BASE64 || (v.data === '' && blobHash(v) !== null))

/** Every picture of the value goes through fn, with its number. The input is not changed; without a change it is given back as it is. */
function mapMedia<T>(value: T, fn: (block: Block, n: number) => unknown): T {
    let n = 0
    const walk = (v: unknown, depth: number): unknown => {
        if (depth > MAX_DEPTH || v === null || typeof v !== 'object') return v
        if (Array.isArray(v)) {
            let next: unknown[] | null = null
            for (let i = 0; i < v.length; i += 1) {
                const walked = walk(v[i], depth + 1)
                if (walked !== v[i]) (next ??= v.slice())[i] = walked
            }
            return next ?? v
        }
        const record = v as Record<string, unknown>
        if (isMedia(record)) return fn(record, n++)
        let next: Record<string, unknown> | null = null
        for (const key of Object.keys(record)) {
            const walked = walk(record[key], depth + 1)
            if (walked !== record[key]) (next ??= { ...record })[key] = walked
        }
        return next ?? record
    }
    return walk(value, 0) as T
}

/** Puts the large pictures into files. One that cannot be written stays in the message: words are never lost for a picture. */
export function storeMedia<T>(content: T, blobs: BlobStore, opts: { durable?: boolean; strict?: boolean } = {}): T {
    return mapMedia(content, (block) => {
        if (block.data.length < MIN_BLOB_BASE64) return block
        const bytes = bytesOf(block.data)
        if (!bytes) return block
        try {
            return { ...block, data: '', blob: `${PREFIX}${blobs.put(bytes, opts)}`, bytes: bytes.byteLength }
        } catch (error) {
            if (opts.strict) throw error
            console.error('[blobs] a picture stays in its message:', error instanceof Error ? error.message : error)
            return block
        }
    })
}

/** The other way: the pictures back in the message. Throws when a file is gone. */
export function restoreMedia<T>(content: T, blobs: BlobStore): T {
    return mapMedia(content, (block) => {
        const hash = blobHash(block)
        if (!hash || block.data) return block
        const bytes = blobs.read(hash)
        if (!bytes || sha256(bytes) !== hash) throw new Error(`blob ${hash} is missing or damaged`)
        const { blob: _blob, bytes: _bytes, ...rest } = block
        return { ...rest, data: bytes.toString('base64') }
    })
}

/** What a page gets: no bytes, how many there are, and where to ask for them (urlOf). Rows from before and new ones look the same. */
export function omitMedia<T>(value: T, urlOf?: (n: number) => string): T {
    return mapMedia(value, (block, n) => {
        const { blob: _blob, bytes, ...rest } = block
        return { ...rest, data: '', omittedBytes: block.data ? Buffer.byteLength(block.data, 'base64') : typeof bytes === 'number' ? bytes : 0, ...(urlOf ? { url: urlOf(n) } : {}) }
    })
}

export type FoundMedia = { mediaType: string; hash: string } & ({ bytes: Buffer } | { path: string } | { missing: true })

/** Picture n of a message, from its file or from the row. null: the message has no such picture. */
export function mediaAt(content: unknown, at: number, blobs: BlobStore | null): FoundMedia | null {
    let found: Block | null = null
    mapMedia(content, (block, n) => { if (n === at) found = block; return block })
    const block = found as Block | null
    if (!block) return null
    const mediaType = typeof block.media_type === 'string' ? block.media_type : 'application/octet-stream'
    if (block.data) {
        const bytes = Buffer.from(block.data, 'base64')
        return { mediaType, hash: sha256(bytes), bytes }
    }
    const hash = blobHash(block)!, path = blobs?.find(hash) ?? null
    return path ? { mediaType, hash, path } : { mediaType, hash, missing: true }
}
