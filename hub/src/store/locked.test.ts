import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './index'
import { registerSessionHandlers } from '../socket/handlers/cli/sessionHandlers'

let dir: string, store: Store, sid: string
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'matemind-locked-'))
    store = new Store(join(dir, 'matemind.db'))
    sid = store.sessions.getOrCreateSession('t', { path: '/tmp', host: 'mac' }, null, 'default').id
})
afterEach(() => { store.database.close(); rmSync(dir, { recursive: true, force: true }) })
const texts = () => (store.database.query('SELECT content FROM messages ORDER BY seq').all() as { content: string }[]).map((r) => JSON.parse(r.content) as unknown)

test('another process writes all the time (the picture move): messages and transactions wait for their turn', async () => {
    const script = `import { Database } from 'bun:sqlite'
        const db = new Database(${JSON.stringify(join(dir, 'matemind.db'))}); db.exec('PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS other (n)'); console.log('ready')
        for (;;) { db.exec('BEGIN IMMEDIATE'); db.exec('INSERT INTO other VALUES (1)'); Bun.sleepSync(3); db.exec('COMMIT'); Bun.sleepSync(1) }`
    const other = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe' })
    try {
        await other.stdout.getReader().read()
        const count = store.database.transaction(() => {
            const { n } = store.database.query('SELECT count(*) AS n FROM messages').get() as { n: number }
            Bun.sleepSync(1)
            store.database.query('UPDATE sessions SET seq = seq + 1').run()
            return n
        })
        for (let i = 0; i < 150; i++) { store.messages.addMessage(sid, { i }); expect(count()).toBe(i + 1) }
    } finally { other.kill(); await other.exited }
    expect(texts()).toEqual(Array.from({ length: 150 }, (_, i) => ({ i })))
}, 20_000)

test('locked for longer than a write waits: no message is lost, their order stays, and nothing is thrown', async () => {
    const heard: unknown[] = [], on = new Map<string, (...args: unknown[]) => void>(), session = store.sessions.getSession(sid)!
    const socket = { on: (name: string, fn: (...args: unknown[]) => void) => on.set(name, fn), to: () => ({ emit: () => {} }), emit: () => {} }
    registerSessionHandlers(socket as never, { store, resolveSessionAccess: () => ({ ok: true, value: session }), emitAccessError: () => {}, onWebappEvent: (e: { type: string; message: { content: unknown } }) => { if (e.type === 'message-received') heard.push(e.message.content) } } as never)
    const say = (n: number) => on.get('message')!({ sid, message: { n } }), state = (cb: (a: unknown) => void) => on.get('update-state')!({ sid, agentState: {}, expectedVersion: session.agentStateVersion }, cb)
    store.database.exec('PRAGMA busy_timeout = 0')
    const other = new Database(join(dir, 'matemind.db'))
    say(1)
    other.exec('BEGIN IMMEDIATE')
    say(2); say(3)
    const answer = await new Promise(state)
    expect([store.writes.size, texts(), answer]).toEqual([2, [{ n: 1 }], { result: 'error' }])
    other.exec('ROLLBACK')
    // It does not pass the ones that wait.
    say(4)
    expect(texts()).toHaveLength(1)
    await Bun.sleep(300)
    expect([store.writes.size, texts(), heard]).toEqual([0, [1, 2, 3, 4].map((n) => ({ n })), [1, 2, 3, 4].map((n) => ({ n }))])
    expect(await new Promise(state)).toMatchObject({ result: 'success' })
    // Only a lock is waited for.
    expect(() => store.writes.run(() => { throw new Error('something else') })).toThrow('something else')
    other.close()
})

test('no transaction takes the lock late', () => {
    const src = join(import.meta.dir, '..'), late = (readdirSync(src, { recursive: true }) as string[])
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && /exec\(\s*['"`]BEGIN['"`]|\.deferred\(/.test(readFileSync(join(src, f), 'utf8')))
    expect(late).toEqual([])
})
