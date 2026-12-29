import type { MiddlewareHandler } from 'hono'
import { statSync } from 'node:fs'
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib'

export const MIN_COMPRESS_BYTES = 1024
const STATIC_CACHE_MAX_ENTRIES = 256

const COMPRESSIBLE_CONTENT_TYPES = [
    'application/json',
    'application/javascript',
    'text/javascript',
    'text/html',
    'text/css',
    'text/plain',
    'text/markdown',
    'image/svg+xml',
    'application/manifest+json',
    'application/xml'
]

type EncodedAssetEntry = {
    mtimeMs: number
    size: number
    contentType: string
    etag: string
    raw: Uint8Array
    gzip: Uint8Array | null
    br: Uint8Array | null
}

const staticAssetCache = new Map<string, EncodedAssetEntry>()

function isCompressibleType(contentType: string | null): boolean {
    if (!contentType) return false
    const lower = contentType.toLowerCase()
    if (lower.includes('text/event-stream')) return false
    return COMPRESSIBLE_CONTENT_TYPES.some((prefix) => lower.startsWith(prefix))
}

export function weakEtag(bytes: Uint8Array): string {
    const hash = Bun.hash(bytes).toString(16)
    return `W/"${bytes.byteLength.toString(16)}-${hash}"`
}

export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
    if (!ifNoneMatch) return false
    const trimmed = ifNoneMatch.trim()
    if (trimmed === '*') return true
    const normalize = (value: string) => value.trim().replace(/^W\//, '')
    const target = normalize(etag)
    return trimmed.split(',').some((candidate) => normalize(candidate) === target)
}

export function negotiateEncoding(acceptEncoding: string | null, allowBrotli: boolean): 'br' | 'gzip' | null {
    if (!acceptEncoding) return null
    const lower = acceptEncoding.toLowerCase()
    if (allowBrotli && /\bbr\b/.test(lower)) return 'br'
    if (/\bgzip\b/.test(lower)) return 'gzip'
    return null
}

function appendVaryAcceptEncoding(headers: Headers): void {
    const current = headers.get('Vary')
    if (!current) {
        headers.set('Vary', 'Accept-Encoding')
        return
    }
    if (!current.toLowerCase().includes('accept-encoding')) {
        headers.set('Vary', `${current}, Accept-Encoding`)
    }
}

function compressBrotli(raw: Uint8Array): Uint8Array {
    const compressed = brotliCompressSync(raw, {
        params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength
        }
    })
    return new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength)
}

function setStaticCacheEntry(key: string, entry: EncodedAssetEntry): void {
    if (staticAssetCache.size >= STATIC_CACHE_MAX_ENTRIES) {
        const oldestKey = staticAssetCache.keys().next().value
        if (oldestKey) staticAssetCache.delete(oldestKey)
    }
    staticAssetCache.set(key, entry)
}

async function getOrLoadStaticEntry(filePath: string, mimeType?: string): Promise<EncodedAssetEntry | null> {
    let stat: ReturnType<typeof statSync>
    try {
        stat = statSync(filePath)
        if (!stat.isFile()) return null
    } catch {
        return null
    }

    const cached = staticAssetCache.get(filePath)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached
    }

    const file = Bun.file(filePath)
    const raw = new Uint8Array(await file.arrayBuffer())
    const contentType = mimeType || file.type || 'application/octet-stream'
    const compressible = raw.byteLength >= MIN_COMPRESS_BYTES && isCompressibleType(contentType)
    const gzip = compressible ? Bun.gzipSync(raw, { level: 6 }) : null
    const br = compressible ? compressBrotli(raw) : null
    const entry: EncodedAssetEntry = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        contentType,
        etag: weakEtag(raw),
        raw,
        gzip: gzip && gzip.byteLength < raw.byteLength ? gzip : null,
        br: br && br.byteLength < raw.byteLength ? br : null
    }
    setStaticCacheEntry(filePath, entry)
    return entry
}

export async function serveCompressedStaticFile(options: {
    filePath: string
    cacheControl: string | null
    reqHeaders: Headers
    method: string
    mimeType?: string
}): Promise<Response | null> {
    const entry = await getOrLoadStaticEntry(options.filePath, options.mimeType)
    if (!entry) return null

    const headers = new Headers()
    headers.set('Content-Type', entry.contentType)
    headers.set('ETag', entry.etag)
    if (options.cacheControl) {
        headers.set('Cache-Control', options.cacheControl)
    }
    if (entry.gzip || entry.br) {
        appendVaryAcceptEncoding(headers)
    }

    if (etagMatches(options.reqHeaders.get('if-none-match'), entry.etag)) {
        return new Response(null, { status: 304, headers })
    }

    const encoding = negotiateEncoding(options.reqHeaders.get('accept-encoding'), Boolean(entry.br))
    let body = entry.raw
    if (encoding === 'br' && entry.br) {
        body = entry.br
        headers.set('Content-Encoding', 'br')
    } else if (encoding === 'gzip' && entry.gzip) {
        body = entry.gzip
        headers.set('Content-Encoding', 'gzip')
    }
    headers.set('Content-Length', String(body.byteLength))

    if (options.method === 'HEAD') {
        return new Response(null, { status: 200, headers })
    }
    return new Response(body, { status: 200, headers })
}

/**
 * Dynamic response compression + ETag/304 middleware for API JSON and HTML pages.
 * Skips SSE streams, already-compressed static assets, range responses, and tiny payloads.
 */
export function createCompressionMiddleware(): MiddlewareHandler {
    return async (c, next) => {
        await next()

        const res = c.res
        if (!res || res.status === 204 || res.status === 206 || res.status === 304) {
            return
        }
        if (res.headers.has('Content-Encoding')) {
            return
        }

        const contentType = res.headers.get('Content-Type')
        if (!isCompressibleType(contentType)) {
            return
        }

        const raw = new Uint8Array(await res.arrayBuffer())
        const headers = new Headers(res.headers)
        headers.delete('Content-Length')

        const isGetOrHead = c.req.method === 'GET' || c.req.method === 'HEAD'
        if (isGetOrHead && res.status === 200) {
            const etag = headers.get('ETag') ?? weakEtag(raw)
            headers.set('ETag', etag)
            if (c.req.path.startsWith('/api/') && !headers.has('Cache-Control')) {
                headers.set('Cache-Control', 'private, no-cache')
            }
            if (etagMatches(c.req.header('if-none-match') ?? null, etag)) {
                appendVaryAcceptEncoding(headers)
                c.res = new Response(null, { status: 304, headers })
                return
            }
        }

        const encoding = raw.byteLength >= MIN_COMPRESS_BYTES
            ? negotiateEncoding(c.req.header('accept-encoding') ?? null, false)
            : null

        let body = raw
        if (encoding === 'gzip') {
            const compressed = Bun.gzipSync(raw, { level: 5 })
            if (compressed.byteLength < raw.byteLength) {
                body = compressed
                headers.set('Content-Encoding', 'gzip')
                appendVaryAcceptEncoding(headers)
            }
        }
        headers.set('Content-Length', String(body.byteLength))

        c.res = new Response(c.req.method === 'HEAD' ? null : body, {
            status: res.status,
            statusText: res.statusText,
            headers
        })
    }
}
