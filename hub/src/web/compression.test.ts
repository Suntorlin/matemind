import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { createCompressionMiddleware, serveCompressedStaticFile } from './compression'

const tempDirs: string[] = []

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()
        if (dir) rmSync(dir, { recursive: true, force: true })
    }
})

describe('createCompressionMiddleware', () => {
    it('compresses large JSON responses with gzip and supports ETag 304', async () => {
        const app = new Hono()
        app.use('*', createCompressionMiddleware())
        const payload = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, text: 'hello world '.repeat(5) })) }
        app.get('/api/items', (c) => c.json(payload))

        const res1 = await app.request('/api/items', { headers: { 'Accept-Encoding': 'gzip, br' } })
        expect(res1.status).toBe(200)
        expect(res1.headers.get('content-encoding')).toBe('gzip')
        expect(res1.headers.get('vary')).toContain('Accept-Encoding')
        expect(res1.headers.get('cache-control')).toBe('private, no-cache')
        const etag = res1.headers.get('etag')
        expect(etag).toBeTruthy()

        const raw = Buffer.from(await res1.arrayBuffer())
        const decoded = JSON.parse(gunzipSync(raw).toString('utf8'))
        expect(decoded.items.length).toBe(200)
        expect(raw.byteLength).toBeLessThan(JSON.stringify(payload).length / 4)

        const res2 = await app.request('/api/items', {
            headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': etag! }
        })
        expect(res2.status).toBe(304)
        expect((await res2.arrayBuffer()).byteLength).toBe(0)
    })

    it('skips SSE responses', async () => {
        const app = new Hono()
        app.use('*', createCompressionMiddleware())
        app.get('/api/events', () => new Response('data: ok\n\n'.repeat(200), {
            headers: { 'Content-Type': 'text/event-stream' }
        }))

        const res = await app.request('/api/events', { headers: { 'Accept-Encoding': 'gzip' } })
        expect(res.status).toBe(200)
        expect(res.headers.get('content-encoding')).toBeNull()
    })
})

describe('serveCompressedStaticFile', () => {
    it('serves brotli, gzip, and 304 for cached static files', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'matemind-comp-'))
        tempDirs.push(dir)
        const filePath = join(dir, 'bundle.js')
        const source = 'export const value = "' + 'abcdef0123456789'.repeat(300) + '";\n'
        writeFileSync(filePath, source)

        const resBr = await serveCompressedStaticFile({
            filePath,
            cacheControl: 'public, max-age=31536000, immutable',
            reqHeaders: new Headers({ 'Accept-Encoding': 'gzip, br' }),
            method: 'GET'
        })
        expect(resBr?.status).toBe(200)
        expect(resBr?.headers.get('content-encoding')).toBe('br')
        const etag = resBr?.headers.get('etag')
        expect(etag).toBeTruthy()
        const brBody = Buffer.from(await resBr!.arrayBuffer())
        expect(brotliDecompressSync(brBody).toString('utf8')).toBe(source)

        const res304 = await serveCompressedStaticFile({
            filePath,
            cacheControl: 'public, max-age=31536000, immutable',
            reqHeaders: new Headers({ 'Accept-Encoding': 'br', 'If-None-Match': etag! }),
            method: 'GET'
        })
        expect(res304?.status).toBe(304)
    })
})
