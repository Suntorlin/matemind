/** When a kept answer goes, and when it stays. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { Store } from '../../store'
import { createCompressionMiddleware } from '../../web/compression'
import { V2Router } from '../api/router'
import { bootV2 } from '../boot'
import { Changes, changesOf } from './changes'

let dir: string, db: Database, changes: Changes, made: number
const SCHEMA = `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
    CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE, name TEXT);
    CREATE TABLE grandchild (id INTEGER PRIMARY KEY, child_id INTEGER REFERENCES child(id) ON DELETE SET NULL);
    CREATE TABLE other (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
    INSERT INTO parent VALUES (1, 'a'), (2, 'b'); INSERT INTO child VALUES (1, 1, 'x'), (2, 2, 'y'); INSERT INTO grandchild VALUES (1, 1);`

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'changes-'))
    db = new Database(join(dir, 'a.db'), { create: true })
    db.exec(SCHEMA)
    changes = changesOf(db)
    made = 0
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

const read = (sql: string, now = 0, key = sql) => changes.cached(key, now, () => { made++; return db.query(sql).all() })
/** How often it is made for: once, the step, once more. */
const again = (sql: string, step: () => void) => { read(sql); step(); const value = read(sql); return { made, value } }

describe('it stays', () => {
    test('while nothing changes, and when another table is written', () => {
        expect(again('SELECT * FROM parent', () => db.query(`INSERT INTO other (name) VALUES ('n')`).run()).made).toBe(1)
        expect(changes.stats).toMatchObject({ hits: 1, lost: 0 })
    })
    test('a write that changes no row counts as a write', () => expect(again('SELECT * FROM parent', () => db.query('UPDATE parent SET name = 1 WHERE id = 99').run()).made).toBe(2))
    test('reading, and a transaction without a write', () => expect(again('SELECT * FROM parent', () => db.transaction(() => { db.query('WITH a AS (SELECT 1) SELECT * FROM a, parent').all() })()).made).toBe(1))
})

describe('it goes', () => {
    const steps: [string, string, () => void][] = [
        ['query().run()', 'parent', () => db.query(`INSERT INTO parent (name) VALUES ('c')`).run()],
        ['prepare().run(), as the v1 stores do', 'parent', () => db.prepare('UPDATE parent SET name = ? WHERE id = 1').run('z')],
        ['RETURNING, read with get()', 'parent', () => db.query('DELETE FROM parent WHERE id = 2 RETURNING id').get()],
        ['db.run()', 'parent', () => db.run('UPDATE parent SET name = ?', ['q'])],
        ['db.exec() with several statements', 'parent', () => db.exec(`SELECT 1; UPDATE parent SET name = 'q'; SELECT 2`)],
        ['a WITH in front of the write', 'parent', () => db.query('WITH a AS (SELECT 1 AS id) UPDATE parent SET name = 9 WHERE id IN (SELECT id FROM a)').run()],
        ['an upsert', 'other', () => db.query(`INSERT INTO other (id, name) VALUES (1, 'o') ON CONFLICT (id) DO UPDATE SET name = 'p'`).run()],
        ['rows that go by a foreign key', 'child', () => db.query('DELETE FROM parent WHERE id = 1').run()],
        ['and the ones behind them', 'grandchild', () => db.query('DELETE FROM parent WHERE id = 1').run()],
        ['a row that is replaced', 'child', () => db.query(`INSERT OR REPLACE INTO parent VALUES (1, 'new')`).run()],
        ['a new column', 'parent', () => db.exec('ALTER TABLE parent ADD COLUMN age INTEGER DEFAULT 3')],
        ['a write of another connection', 'parent', () => { const b = new Database(join(dir, 'a.db')); b.run(`UPDATE parent SET name = 'theirs'`); b.close() }],
        // The class method, as code would call it that got hold of the database in another way.
        ['a write that came past the watch', 'parent', () => Database.prototype.run.call(db, `UPDATE parent SET name = 'past'`)],
        ['a statement that failed half way', 'parent', () => { try { db.query(`INSERT OR FAIL INTO parent SELECT 7, 'x' UNION ALL SELECT 1, 'x'`).run() } catch { /* expected */ } }],
    ]
    for (const [name, table, step] of steps) test(name, () => {
        const { value } = again(`SELECT * FROM ${table} ORDER BY id`, step)
        expect(made).toBe(2)
        expect(value).toEqual(db.query(`SELECT * FROM ${table} ORDER BY id`).all())
    })

    test('when its time is over, or the clock goes back', () => {
        const at = (now: number) => changes.cached('k', now, () => { changes.until(100); changes.until(200); return ++made })
        expect([at(10), at(99), at(100), at(50)]).toEqual([1, 1, 2, 3])
    })
})

test('a transaction: its writes are seen inside, nothing is kept from it, and after it is taken back the old rows are there', () => {
    const names = () => (read('SELECT name FROM parent ORDER BY id') as { name: string }[]).map((r) => r.name)
    expect(names()).toEqual(['a', 'b'])
    expect(() => db.transaction(() => {
        db.query(`UPDATE parent SET name = 'tmp'`).run()
        expect(names()).toEqual(['tmp', 'tmp'])
        throw new Error('back')
    })()).toThrow('back')
    expect(names()).toEqual(['a', 'b'])
})

test('an answer inside another: what the inner one read counts for the outer one too, also when the inner one was kept', () => {
    const inner = () => changes.cached('inner', 0, () => { changes.until(500); return db.query('SELECT count(*) AS n FROM child').get() as { n: number } })
    const outer = (now: number) => changes.cached('outer', now, () => { made++; return inner().n })
    inner()
    expect([outer(0), outer(1)]).toEqual([2, 2])
    expect(made).toBe(1)
    db.query('DELETE FROM child WHERE id = 1').run()
    expect(outer(2)).toBe(1)
    outer(600)
    expect(made).toBe(3)
})

test('a maker that fails keeps nothing; a maker that writes to what it read is made again', () => {
    expect(() => changes.cached('f', 0, () => { throw new Error('no') })).toThrow('no')
    expect(changes.cached('f', 0, () => 5)).toBe(5)
    const both = () => changes.cached('w', 0, () => { made++; const n = db.query('SELECT count(*) AS n FROM other').get(); db.query('INSERT INTO other (name) VALUES (?)').run(`w${made}`); return n })
    expect([both(), both()]).toEqual([{ n: 0 }, { n: 1 }])
})

test('what lies in memory: reads and wrote', () => {
    let seen = 1
    const get = () => changes.cached('m', 0, () => { changes.reads('seen'); return seen })
    get(); seen = 2
    expect(get()).toBe(1)
    changes.wrote('seen')
    expect(get()).toBe(2)
})

test('who looks every second reads only when there is something: the stream of a page', async () => {
    const mem = new Store(':memory:').database, { kernel, router } = await bootV2({ db: mem }), web = new Hono()
    router.mount(web)
    let reads = 0
    const readAfter = kernel.events.readAfter.bind(kernel.events)
    kernel.events.readAfter = (cursor, limit) => { reads++; return readAfter(cursor, limit) }
    const stop = new AbortController(), res = await web.request(new Request('http://x/api/v2/stream', { signal: stop.signal })), reader = res.body!.getReader()
    const next = async () => new TextDecoder().decode((await reader.read()).value)
    expect(await next()).toContain('hello')
    await Bun.sleep(2300)
    expect(reads).toBe(1)
    kernel.events.append({ type: 'line_status', lineId: 'L1' as never, data: {} as never, actor: 'x' })
    expect(await next()).toContain('L1')
    expect(reads).toBe(2)
    mem.query(`INSERT INTO reports (id, title, created_at, updated_at) VALUES ('rep', 't', ?1, ?1)`).run(Date.now() + 5)
    while (!(await next()).includes('rep')) { /* the ops hint of the event comes first */ }
    stop.abort()
}, 10_000)

test('a statement is compiled once, also with prepare()', () => {
    expect(db.prepare('SELECT * FROM parent WHERE id = ?')).toBe(db.prepare('SELECT * FROM parent WHERE id = ?'))
    expect([1, 2].map((id) => db.prepare('SELECT name FROM parent WHERE id = ?').get(id))).toEqual([{ name: 'a' }, { name: 'b' }])
})

test('only so much is kept', () => {
    for (let i = 0; i < 1000; i++) changes.cached(`n${i}`, 0, () => i, () => 1)
    let again = 0
    for (let i = 0; i < 1000; i++) changes.cached(`n${i}`, 0, () => { again++; return i })
    expect(again).toBeGreaterThan(600)
    changes.cached('big', 0, () => 1, () => 1e9)
    expect(changes.cached('big', 0, () => 2)).toBe(2)
})

test('run() still says how many rows changed: every compare-and-set of the scheduler stands on it', () => {
    expect(db.query('UPDATE parent SET name = 1 WHERE id = 1').run().changes).toBe(1)
    expect(db.query('UPDATE parent SET name = 1 WHERE id = 99').run().changes).toBe(0)
})

test('the real schema has no triggers and no views: a write by one of them would not be seen', async () => {
    const store = new Store(':memory:').database
    await bootV2({ db: store })
    expect(store.query(`SELECT name FROM sqlite_master WHERE type IN ('trigger','view')`).all()).toEqual([])
    expect((store.query(`SELECT count(*) AS n FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) k WHERE m.type = 'table' AND k.on_update <> 'NO ACTION'`).get() as { n: number }).n).toBe(0)
})

describe('a read route', () => {
    const app = () => {
        const router = new V2Router({ changes, now: () => 0 }), web = new Hono()
        router.read('itemMarks', () => { made++; return { items: db.query('SELECT * FROM parent').all() } as never })
        web.use('*', createCompressionMiddleware())
        router.mount(web)
        return (headers: Record<string, string> = {}) => web.request('/api/v2/item-marks', { headers })
    }
    test('304 is said without making the answer again, and not after a change', async () => {
        const get = app(), first = await get(), etag = first.headers.get('etag')!
        expect(first.headers.get('cache-control')).toBe('private, no-cache')
        const same = await get({ 'if-none-match': etag })
        expect([same.status, made, await same.text()]).toEqual([304, 1, ''])
        db.query(`UPDATE parent SET name = 'new'`).run()
        const news = await get({ 'if-none-match': etag })
        expect([news.status, made]).toEqual([200, 2])
        // Written, but the answer is the same: still 304.
        db.query('UPDATE parent SET name = name').run()
        expect((await get({ 'if-none-match': news.headers.get('etag')! })).status).toBe(304)
        expect(made).toBe(3)
    })
    test('packed for who takes gzip, plain for who does not, the same words', async () => {
        for (let i = 0; i < 200; i++) db.query('INSERT INTO parent (name) VALUES (?)').run(`name ${i}`)
        const get = app(), plain = await get(), packed = await get({ 'accept-encoding': 'gzip, br' })
        expect(packed.headers.get('content-encoding')).toBe('gzip')
        expect(plain.headers.get('content-encoding')).toBeNull()
        expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await packed.arrayBuffer())))).toBe(await plain.text())
        expect(made).toBe(1)
    })
    test('of a large answer only the etag is kept: the pages of reports filled the memory of the hub', async () => {
        db.query('INSERT INTO parent (name) VALUES (?)').run('x'.repeat(2_000_000))
        const get = app(), kept: unknown[] = [], cached = changes.cached.bind(changes)
        changes.cached = ((...args: Parameters<typeof cached>) => { const value = cached(...args); kept.push(value); return value }) as typeof changes.cached
        const first = await get({ 'accept-encoding': 'gzip' }), etag = first.headers.get('etag')!, words = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await first.arrayBuffer())))
        expect(kept).toEqual([{ bytes: null, etag }])
        // 304 at once; who has no copy gets the same words, made again.
        expect([(await get({ 'if-none-match': etag })).status, made]).toEqual([304, 1])
        const again = await get()
        expect([again.status, again.headers.get('etag'), await again.text() === words, made]).toEqual([200, etag, true, 2])
        expect(kept.at(-1)).toEqual({ bytes: null, etag })
        db.query(`UPDATE parent SET name = 'small'`).run()
        expect((await get({ 'if-none-match': etag })).status).toBe(200)
    })
})
