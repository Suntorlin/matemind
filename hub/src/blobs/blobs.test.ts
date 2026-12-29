import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { Store } from '../store'
import type { SyncEngine } from '../sync/syncEngine'
import { MessageService } from '../sync/messageService'
import { applyV2Migrations } from '../v2/db/migrate'
import { IdentityQueries } from '../v2/identity/queries'
import { createAuthMiddleware, type WebAppEnv } from '../web/middleware/auth'
import { createMessagesRoutes } from '../web/routes/messages'
import { BlobStore, bindBlobs, bytesOf, sha256 } from './blobStore'
import { check, moveOld, putBack, storedHashes, sweep, usedHashes } from './maintain'
import { mediaAt, omitMedia, restoreMedia, storeMedia } from './messageMedia'
import { restorePage, storePage } from './pageMedia'

const picture = (seed: number, size = 30_000) => Buffer.from(Uint8Array.from({ length: size }, (_, i) => (i * 31 + seed * 7 + (i >> 8)) & 255))
const block = (bytes: Buffer, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data: bytes.toString('base64') } })
const toolResult = (...blocks: unknown[]) => ({ role: 'agent', content: { type: 'output', data: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'shot saved' }, ...blocks] }] } } } })
const HOUR = 3_600_000

let dir: string, store: Store, blobs: BlobStore, session: string
const newSession = (tag: string, namespace = 'default') => store.sessions.getOrCreateSession(tag, { path: '/tmp' }, null, namespace).id
const rowOf = (id: string) => (store.database.query('SELECT content FROM messages WHERE id = ?').get(id) as { content: string }).content
/** A row as the hub wrote it before there were files. */
const oldRow = (sid: string, content: unknown) => { const id = crypto.randomUUID(); store.database.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, 1, (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE session_id = ?))').run(id, sid, JSON.stringify(content), sid); return id }

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'blobs-'))
    store = new Store(join(dir, 'matemind.db'))
    blobs = new BlobStore(join(dir, 'v2-attachments', 'blobs'))
    bindBlobs(store.database, blobs)
    session = newSession('a')
})
afterEach(() => { store.database.close(); rmSync(dir, { recursive: true, force: true }) })

describe('messages', () => {
    it('keeps a large picture in a file and its reference in the row', () => {
        const bytes = picture(1), m = store.messages.addMessage(session, toolResult(block(bytes)))
        expect(rowOf(m.id).length).toBeLessThan(500)
        expect(readFileSync(blobs.pathOf(sha256(bytes)))).toEqual(bytes)
        expect(statSync(blobs.pathOf(sha256(bytes))).mode & 0o777).toBe(0o600)
        expect(restoreMedia(store.messages.getMessages(session)[0]!.content, blobs)).toEqual(toolResult(block(bytes)))
    })

    it('keeps one file for the same picture, also when a session is copied', () => {
        const b = block(picture(2)), other = newSession('b')
        store.messages.addMessage(session, toolResult(b, b))
        store.messages.addMessage(session, toolResult(b))
        store.messages.copySessionMessages(session, other)
        expect(storedHashes(blobs)).toEqual([sha256(picture(2))])
        expect(usedHashes(store.database).get(sha256(picture(2)))).toBe(6)
    })

    it('leaves small ones, text and odd base64 in the row', () => {
        const odd = { type: 'base64', media_type: 'image/png', data: `${'A'.repeat(9001)}` }, content = toolResult(block(picture(3, 900)), { type: 'text', text: 'A'.repeat(20_000) }, { source: odd })
        expect(storeMedia(content, blobs)).toBe(content)
        expect(bytesOf('AAAA\n')).toBeNull()
    })

    it('keeps the picture in the row when the file cannot be written', () => {
        writeFileSync(join(dir, 'full'), '')
        bindBlobs(store.database, new BlobStore(join(dir, 'full')))
        const said = spyOn(console, 'error').mockImplementation(() => {})
        const m = store.messages.addMessage(session, toolResult(block(picture(4))))
        said.mockRestore()
        expect(JSON.parse(rowOf(m.id))).toEqual(toolResult(block(picture(4))))
    })

    it('gives a page old and new rows alike, without bytes', () => {
        const content = toolResult(block(picture(5)), block(picture(6)))
        const url = (n: number) => `/m/${n}`
        const old = omitMedia(content, url), now = omitMedia(storeMedia(content, blobs), url)
        expect(now).toEqual(old)
        expect((now.content.data.message.content[0]!.content[2] as { source: unknown }).source).toEqual({ type: 'base64', media_type: 'image/png', data: '', omittedBytes: 30_000, url: '/m/1' })
        const none = toolResult({ type: 'text', text: 'x' })
        expect(omitMedia(none, url)).toBe(none)
    })

    it('writes a file that was cut short again', () => {
        const hash = blobs.put(picture(7))
        truncateSync(blobs.pathOf(hash), 10)
        blobs.put(picture(7))
        expect(blobs.read(hash)).toEqual(picture(7))
    })

    it('takes the same picture from several processes at once', async () => {
        const code = `import { BlobStore } from ${JSON.stringify(join(import.meta.dir, 'blobStore.ts'))}
            const b = new BlobStore(process.argv[1]); for (let r = 0; r < 20; r++) for (let s = 0; s < 5; s++) b.put(new Uint8Array(200000).fill(s))`
        const all = Array.from({ length: 4 }, () => Bun.spawn(['bun', '-e', code, blobs.dir], { stderr: 'pipe' }))
        expect(await Promise.all(all.map((p) => p.exited))).toEqual([0, 0, 0, 0])
        const hashes = storedHashes(blobs)
        expect(hashes.length).toBe(5)
        for (const h of hashes) expect(sha256(blobs.read(h)!)).toBe(h)
        expect(readdirSync(blobs.dir).flatMap((d) => readdirSync(join(blobs.dir, d))).filter((f) => f.endsWith('.tmp'))).toEqual([])
    })
})

describe('the picture of a message over HTTP', () => {
    const secret = new TextEncoder().encode('test-secret')
    const token = (ns: string) => new SignJWT({ uid: 1, ns }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('1h').sign(secret)
    const api = () => {
        const service = new MessageService(store, null as never, null as never)
        const engine = {
            resolveSessionAccess: (id: string, ns: string) => {
                const s = store.sessions.getSession(id)
                return !s ? { ok: false, reason: 'not-found' } : s.namespace !== ns ? { ok: false, reason: 'access-denied' } : { ok: true, sessionId: id, session: s }
            },
            getMessagesPage: service.getMessagesPage.bind(service),
            getMessageMedia: store.messages.getMedia.bind(store.messages),
        } as unknown as SyncEngine
        const app = new Hono<WebAppEnv>()
        app.use('/api/*', createAuthMiddleware(secret))
        return app.route('/api', createMessagesRoutes(() => engine))
    }
    const get = async (path: string, ns: string | null = 'default', headers: Record<string, string> = {}) =>
        await api().request(path, { headers: { ...headers, ...(ns ? { authorization: `Bearer ${await token(ns)}` } : {}) } })
    const urlsOf = async (): Promise<string[]> => [...JSON.stringify(await (await get(`/api/sessions/${session}/messages`)).json()).matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]!)

    it('is found by the url in the list, from a file or from an old row, and is kept by the browser', async () => {
        oldRow(session, toolResult(block(picture(1))))
        store.messages.addMessage(session, toolResult(block(picture(2)), block(picture(3), 'image/jpeg')))
        const urls = await urlsOf()
        expect(urls.length).toBe(3)
        for (const [i, url] of urls.entries()) {
            const res = await get(url)
            expect(res.status).toBe(200)
            expect(Buffer.from(await res.arrayBuffer())).toEqual(picture(i + 1))
            expect(res.headers.get('content-type')).toBe(i === 2 ? 'image/jpeg' : 'image/png')
            expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
            expect((await get(url, 'default', { 'if-none-match': res.headers.get('etag')! })).status).toBe(304)
        }
    })

    it('is for those who may read the session, and only by its message', async () => {
        const m = store.messages.addMessage(session, toolResult(block(picture(1)))), mine = newSession('mine'), theirs = newSession('theirs', 'other')
        const url = `/api/sessions/${session}/messages/${m.id}/media/0`
        expect((await get(url, null)).status).toBe(401)
        expect((await get(url, 'other')).status).toBe(403)
        expect((await get(url.replace(session, theirs), 'other')).status).toBe(404)
        expect((await get(url.replace(session, mine))).status).toBe(404)
        expect((await get(url.replace(/0$/, '1'))).status).toBe(404)
        expect((await get(url.replace(/0$/, sha256(picture(1))))).status).toBe(404)
        expect((await get(url.replace(/0$/, '..%2F..%2Fmatemind.db'))).status).toBe(404)
    })

    it('is 404 when the file is gone, and the list still opens', async () => {
        store.messages.addMessage(session, toolResult(block(picture(1))))
        const [url] = await urlsOf()
        rmSync(blobs.pathOf(sha256(picture(1))))
        const res = await get(url!)
        expect(res.status).toBe(404)
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(await urlsOf()).toEqual([url!])
    })

    it('gives svg and html only as a download', async () => {
        store.messages.addMessage(session, toolResult(block(picture(1), 'image/svg+xml'), block(picture(2), 'text/html')))
        for (const url of await urlsOf()) {
            const res = await get(url)
            expect(res.headers.get('content-type')).toBe('application/octet-stream')
            expect(res.headers.get('content-disposition')).toBe('attachment')
        }
    })
})

describe('report pages', () => {
    const html = (...b: Buffer[]) => `<html><style>@font-face{src:url(data:font/woff2;charset=utf-8;base64,${picture(9).toString('base64')})}</style>${b.map((x) => `<img src="data:image/png;base64,${x.toString('base64')}">`).join('')}<img src="data:image/gif;base64,R0lGOD=="><p>x;base64,${'A'.repeat(9000)}</p></html>`

    it('come back letter for letter, with a small row', () => {
        const page = html(picture(1), picture(2), picture(1)), r = store.reports.createReport({ namespace: 'default', title: 't' })
        store.reports.setPage(r.id, 'default', page)
        expect(store.reports.getPageText(r.id)!.length).toBeLessThan(10_000)
        expect(storedHashes(blobs).length).toBe(3)
        expect(store.reports.getPage(r.id)!.html).toBe(page)
    })

    it('are whole for the app too', () => {
        applyV2Migrations(store.database)
        const r = store.reports.createReport({ namespace: 'default', title: 't', markdown: '# t' }), page = html(picture(1))
        store.reports.setPage(r.id, 'default', page)
        expect(new IdentityQueries(store.database, 'default', {} as never).reportGet(r.id)!.html).toBe(page)
    })

    it('open with a gap when a file is gone', () => {
        const stored = storePage(html(picture(1), picture(2)), blobs)
        rmSync(blobs.pathOf(sha256(picture(1))))
        const page = restorePage(stored, blobs)
        expect(page).toContain(`;matemind-blob,sha256:${sha256(picture(1))}`)
        expect(page).toContain(picture(2).toString('base64'))
        expect(() => restorePage(stored, blobs, { strict: true })).toThrow()
    })
})

describe('upkeep', () => {
    const quick = { apply: true, pauseMs: 0 }

    it('moves old rows, can be stopped and run again, and goes back letter for letter', async () => {
        const ids = [1, 2, 3, 4].map((n) => oldRow(session, toolResult(block(picture(n)), block(picture(1))))), before = ids.map(rowOf)
        expect((await moveOld(store.database, blobs, { apply: false }))[0]).toMatchObject({ looked: 4, changed: 0 })
        expect(existsSync(blobs.dir)).toBe(false)
        expect((await moveOld(store.database, blobs, { ...quick, limit: 1 }))[0]).toMatchObject({ changed: 1, stopped: true })
        let asked = 0
        expect((await moveOld(store.database, blobs, { ...quick, batchBytes: 1, stop: () => asked++ === 2 }))[0]).toMatchObject({ changed: 2, stopped: true })
        expect((await moveOld(store.database, blobs, quick))[0]).toMatchObject({ changed: 1, skipped: 0 })
        expect((await moveOld(store.database, blobs, quick))[0]).toMatchObject({ looked: 0, changed: 0 })
        expect(check(store.database, blobs)).toMatchObject({ used: 4, files: 4, missing: [], damaged: [], unused: 0 })
        expect(mediaAt(JSON.parse(rowOf(ids[1]!)), 0, blobs)).toMatchObject({ hash: sha256(picture(2)) })
        await putBack(store.database, blobs, quick)
        expect(ids.map(rowOf)).toEqual(before)
    })

    it('leaves a row alone that changed or went away while its files were written', async () => {
        const id = oldRow(session, toolResult(block(picture(1)))), gone = oldRow(session, toolResult(block(picture(2)))), put = blobs.put.bind(blobs)
        spyOn(blobs, 'put').mockImplementation((b, o) => {
            store.database.query(`UPDATE messages SET content = '"new"' WHERE id = ?`).run(id)
            store.database.query('DELETE FROM messages WHERE id = ?').run(gone)
            return put(b, o)
        })
        expect((await moveOld(store.database, blobs, quick))[0]).toMatchObject({ changed: 0, skipped: 2 })
        expect(rowOf(id)).toBe('"new"')
    })

    it('does not touch the row when the files cannot be written', async () => {
        const id = oldRow(session, toolResult(block(picture(1)))), before = rowOf(id)
        writeFileSync(join(dir, 'full'), '')
        expect((await moveOld(store.database, new BlobStore(join(dir, 'full')), quick))[0]).toMatchObject({ changed: 0, skipped: 1 })
        expect(rowOf(id)).toBe(before)
    })

    it('says which files are missing or damaged', async () => {
        store.messages.addMessage(session, toolResult(block(picture(1)), block(picture(2))))
        rmSync(blobs.pathOf(sha256(picture(1))))
        writeFileSync(blobs.pathOf(sha256(picture(2))), 'x')
        expect(check(store.database, blobs)).toMatchObject({ missing: [sha256(picture(1))], damaged: [sha256(picture(2))] })
        await putBack(store.database, blobs, quick)
        expect(store.database.query(`SELECT COUNT(*) AS n FROM messages WHERE instr(content, '"blob"') > 0`).get()).toEqual({ n: 1 })
    })

    it('after a session is deleted puts its files aside, not shared or young ones, and deletes them later', () => {
        const other = newSession('b'), hash = (n: number) => sha256(picture(n)), now = Date.now()
        store.messages.addMessage(session, toolResult(block(picture(1)), block(picture(2))))
        store.messages.addMessage(other, toolResult(block(picture(2))))
        store.sessions.deleteSession(session, 'default')
        expect(sweep(store.database, blobs, { apply: true, now })).toMatchObject({ aside: 0 })
        for (const h of storedHashes(blobs)) utimesSync(blobs.pathOf(h), new Date(now - 25 * HOUR), new Date(now - 25 * HOUR))
        expect(sweep(store.database, blobs, { apply: false, now })).toMatchObject({ aside: 1 })
        expect(sweep(store.database, blobs, { apply: true, now })).toMatchObject({ aside: 1, deleted: 0 })
        expect(storedHashes(blobs)).toEqual([hash(2)])
        // Asked for once more in that week: it comes back.
        expect(blobs.read(hash(1))).toEqual(picture(1))
        utimesSync(blobs.pathOf(hash(1)), new Date(now - 25 * HOUR), new Date(now - 25 * HOUR))
        sweep(store.database, blobs, { apply: true, now })
        expect(sweep(store.database, blobs, { apply: true, now: now + 8 * 24 * HOUR })).toMatchObject({ deleted: 1 })
        expect(blobs.read(hash(1))).toBeNull()
        expect(blobs.read(hash(2))).toEqual(picture(2))
    })
})
