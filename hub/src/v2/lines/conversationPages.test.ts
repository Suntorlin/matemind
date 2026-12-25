/** The conversation route: pages of a long dialogue, what the model did not answer, and one message for one request id. */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { V2_ROUTES } from '@matemind/protocol/v2'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { linesModule, getLinesRuntime } from './module'
import { toConversation } from './routes'
import { FakeRunner } from './testkit'

type Msg = { id: string; text: string; role: string; waiting?: boolean }
type Page = { items: Msg[]; hasMore: boolean; before: string | null; busy?: boolean }

async function talk() {
    const db = new Database(':memory:')
    const v2 = await bootV2({ db, clock: new VirtualClock(Date.UTC(2026, 11, 22, 1)), modules: [linesModule] })
    db.query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    db.run('CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT, content TEXT, created_at INTEGER)')
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const rt = getLinesRuntime(v2.kernel), hono = new Hono()
    v2.router.mount(hono)
    const main = runner.add()
    runner.presence = (id: string) => rt.presence.presence(id)
    await rt.sessionOnline(main.id)
    const lineId = await rt.usages.ensureEmployeeMain('A', main.id, 'Alice')
    const say = (id: string, at: number, content: unknown) => db.query('INSERT INTO messages (id, session_id, content, created_at) VALUES (?, ?, ?, ?)').run(id, main.id, JSON.stringify(content), at)
    const read = async (q: string) => (await (await hono.request(`/api/v2/lines/${lineId}/messages?${q}`)).json()) as Page
    const post = async (requestId: string) => hono.request('/api/v2/compose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '断网时写的', attachmentIds: [], to: { kind: 'line', lineId }, requestId }) })
    return { db, lineId, say, read, post, rt }
}

describe('conversation, page by page', () => {
    test('walking back with `before` gives every message once, also when several share one moment or a page has no words', async () => {
        const t = await talk()
        for (let i = 0; i < 5; i++) t.say(`m${i}`, 100, { role: 'user', content: `第 ${i} 句` })
        // Tool calls: rows without words. They fill a whole page.
        for (let i = 0; i < 4; i++) t.say(`tool${i}`, 200 + i, { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { content: [{ type: 'tool_use' }] } } } })
        t.say('last', 300, { role: 'agent', content: '好了' })
        const seen: string[] = []
        let q = 'limit=2', pages = 0
        for (; pages < 20; pages++) {
            const p = await t.read(q)
            expect(V2_ROUTES.conversation.response.safeParse(p).success).toBe(true)
            seen.unshift(...p.items.map((m) => m.id))
            if (!p.hasMore) { expect(p.before).toBeNull(); break }
            q = `limit=2&before=${p.before}`
        }
        expect(seen).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'last'])
        expect(pages).toBe(4)
    })

    test('busy while a round runs, with words on the page, also when the line has handed in its work', async () => {
        const t = await talk()
        t.say('a', 100, { role: 'user', content: '改一处' })
        t.db.query("UPDATE work_lines SET status = 'delivered' WHERE id = ?").run(t.lineId)
        expect((await t.read('limit=50')).busy).toBe(false)
        t.db.query("INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at) VALUES ('r1', 'default', ?, 's', 1, 'x', 'running', 1)").run(t.lineId)
        const page = await t.read('limit=50')
        expect(page).toMatchObject({ busy: true, items: [{ id: 'a' }] })
        t.db.query("UPDATE line_rounds SET status = 'completed'").run()
        expect((await t.read('limit=50')).busy).toBe(false)
    })

    test('a plain moment still works as `before`', async () => {
        const t = await talk()
        t.say('a', 100, { role: 'user', content: '一' }); t.say('b', 200, { role: 'user', content: '二' })
        expect((await t.read('before=200')).items.map((m) => m.id)).toEqual(['a'])
    })

    test('the same request id posts one message, however often it is sent', async () => {
        const t = await talk()
        await t.rt.scheduler.update({ kind: 'user' }, { requestId: 'p', lineId: t.lineId, action: 'pause', reason: 'user' })
        for (let i = 0; i < 3; i++) expect((await t.post('out-1')).status).toBe(200)
        expect((await t.read('limit=50')).items.filter((m) => m.waiting).map((m) => m.text)).toEqual(['断网时写的'])
    })
})

describe('what the model did not answer', () => {
    const agent = (model: string, text: string) => toConversation('l', { id: 'x', session_id: 's', created_at: 1, content: JSON.stringify({ role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { model, content: [{ type: 'text', text }] } } } }) })
    test('is marked failed; an answer and 「No response requested」 are not', () => {
        expect(agent('<synthetic>', 'Failed to authenticate: this login reached its time limit').failed).toBe(true)
        expect(agent('<synthetic>', 'No response requested.').failed).toBeUndefined()
        expect(agent('claude-opus', 'Failed to authenticate is what the log says').failed).toBeUndefined()
    })
})
