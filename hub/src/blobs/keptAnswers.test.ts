/**
 * The hub keeps finished answers until a table they were read from changes (v2/kernel/changes.ts). The tool that moves old pictures
 * into files and back is a process of its own: here it runs for real, next to an open hub database.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { Store } from '../store'
import { bootV2 } from '../v2/boot'
import { changesOf } from '../v2/kernel/changes'
import { VirtualClock } from '../v2/kernel/clock'
import { BLOBS_FOLDER, BlobStore, bindBlobs, sha256 } from './blobStore'

const T0 = Date.UTC(2026, 11, 26, 1), MIN = 60_000, TOOL = join(import.meta.dir, '../../scripts/v2-blobs.ts')
const picture = randomBytes(60_000), text = picture.toString('base64')
let dir: string, store: Store, clock: VirtualClock, web: Hono, blobs: BlobStore

const agent = (content: unknown) => JSON.stringify({ role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { content } } } })
const get = async (path: string) => { const r = await web.request(`/api/v2${path}`); return { status: r.status, etag: r.headers.get('etag'), text: await r.text() } }
const PATHS = ['/items?status=all', '/items/L', '/lines/L/messages', '/reports/R', '/employees', '/asks']
const all = async () => Object.fromEntries(await Promise.all(PATHS.map(async (p) => [p, await get(p)] as const)))
/** What is given is what would be made now. */
const expectFresh = async () => { const given = await all(); changesOf(store.database).forget(); expect(given).toEqual(await all()); return given }
async function outside(...args: string[]) {
    const p = Bun.spawn([process.execPath, ...args], { stdout: 'pipe', stderr: 'pipe' }), code = await p.exited
    if (code) throw new Error(await new Response(p.stderr).text() + await new Response(p.stdout).text())
    return new Response(p.stdout).text()
}
const tool = (command: string) => outside(TOOL, command, '--db', join(dir, 'matemind.db'), '--apply', '--pause-ms', '0')
const refs = () => (store.database.query(`SELECT (SELECT count(*) FROM messages WHERE instr(content, 'sha256:')) + (SELECT count(*) FROM report_pages WHERE instr(html, 'sha256:')) AS n`).get() as { n: number }).n

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'kept-'))
    store = new Store(join(dir, 'matemind.db'))
    clock = new VirtualClock(T0)
    const db = store.database, run = (sql: string, ...p: unknown[]) => db.query(sql).run(...p as never[])
    blobs = new BlobStore(join(dir, 'v2-attachments', BLOBS_FOLDER))
    run(`INSERT INTO sessions (id, created_at, updated_at) VALUES ('S', 0, 0)`)
    const { router } = await bootV2({ db, clock })
    web = new Hono()
    router.mount(web)
    run(`INSERT INTO work_lines (id, kind, root_id, upstream, current_session_id, status, created_at, updated_at) VALUES ('L', 'clone', 'L', 'user', 'S', 'running', ?1, ?1)`, T0 - 30 * MIN)
    run(`INSERT INTO line_specs (line_id, namespace, title) VALUES ('L', 'default', '事项')`)
    run(`INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at) VALUES ('B', 'L', 'S', 1, 'open', 0)`)
    run(`INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at, finished_at) VALUES ('RO', 'default', 'L', 'S', 1, 'x', 'completed', ?, ?)`, T0 - 20 * MIN, T0 - 10 * MIN)
    const say = (n: number, content: string) => run('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, ?)', `m${n}`, 'S', content, T0 - 20 * MIN + n, n)
    say(1, agent([{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/a/b.png' } }]))
    say(2, JSON.stringify({ role: 'agent', content: { type: 'output', data: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: text } }] }] } } } }))
    say(3, agent([{ type: 'text', text: '原来的结论在这里。' }]))
    run(`INSERT INTO reports (id, title, markdown, created_at, updated_at) VALUES ('R', '报告', 'x', ?1, ?1)`, T0)
    run(`INSERT INTO report_pages (report_id, namespace, html, updated_at) VALUES ('R', 'default', ?, ?)`, `<img src="data:image/png;base64,${text}">`, T0)
    bindBlobs(db, blobs)
})
afterEach(() => { store.database.close(); rmSync(dir, { recursive: true, force: true }) })

test('pictures go into files and back next to the open hub: every answer stays right, word for word', async () => {
    const before = await expectFresh()
    expect(before['/items?status=all']!.text).toContain('原来的结论在这里')
    expect(before['/lines/L/messages']!.text).toContain('b.png')
    expect(before['/reports/R']!.text).toContain(text)
    const lost = () => changesOf(store.database).stats.lost
    let was = lost()
    await tool('move')
    expect(refs()).toBe(2)
    expect(await expectFresh()).toEqual(before)
    expect(lost()).toBeGreaterThan(was)
    was = lost()
    await tool('restore')
    expect(refs()).toBe(0)
    expect(await expectFresh()).toEqual(before)
    expect(lost()).toBeGreaterThan(was)
}, 60_000)

test('words of an old message changed by another process, and by the hub itself', async () => {
    await all()
    await outside('-e', `const db = new (require('bun:sqlite').Database)(${JSON.stringify(join(dir, 'matemind.db'))}); db.query("UPDATE messages SET content = replace(content, '原来的', '外面改的') WHERE id = 'm3'").run(); db.query("UPDATE messages SET content = replace(content, 'b.png', 'c.png') WHERE id = 'm1'").run()`)
    let now = await expectFresh()
    expect(now['/items?status=all']!.text).toContain('外面改的结论')
    expect(now['/lines/L/messages']!.text).toContain('外面改的结论')
    expect(now['/lines/L/messages']!.text).toContain('c.png')
    store.database.query(`UPDATE messages SET content = replace(content, '外面改的', '里面改的') WHERE id = 'm3'`).run()
    now = await expectFresh()
    expect(now['/items?status=all']!.text).toContain('里面改的结论')
}, 60_000)

test('a new message leaves what is known of old rounds, a changed one does not', () => {
    const { database: db } = store, memory = () => changesOf(db).memory<number>('t', 'messages', 10)
    memory().set('a', 1)
    db.query(`INSERT INTO messages (id, session_id, content, created_at, seq) VALUES ('m9', 'S', '{}', 1, 9)`).run()
    expect(memory().get('a')).toBe(1)
    db.query(`UPDATE messages SET content = '[]' WHERE id = 'm9'`).run()
    expect(memory().size).toBe(0)
    memory().set('a', 1)
    db.query(`DELETE FROM sessions WHERE id = 'S'`).run()
    expect(memory().size).toBe(0)
})

test('a page with a picture whose file is gone gets it back once the file is there again', async () => {
    await tool('move')
    const file = blobs.pathOf(sha256(picture))
    renameSync(file, `${file}.away`)
    changesOf(store.database).forget()
    expect((await get('/reports/R')).text).toContain('matemind-blob,sha256:')
    renameSync(`${file}.away`, file)
    clock.advance(5_001)
    expect((await get('/reports/R')).text).toContain(text)
}, 60_000)

test('whoever was asked for last stays, also next to large pages', () => {
    const c = changesOf(store.database), big = 13 * 1024 * 1024
    c.forget()
    c.cached('list', 0, () => 1, () => 1000)
    for (let i = 0; i < 20; i++) { c.cached(`page ${i}`, 0, () => i, () => big); expect(c.cached('list', 0, () => 2)).toBe(1) }
    expect(c.cached('page 0', 0, () => -1)).toBe(-1)
})
