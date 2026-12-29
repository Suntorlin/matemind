import { describe, expect, test } from 'bun:test'
import { bootMonitor, count, line, MIN, T0 } from '../monitor/fixtures.test-util'
import { act, listItems } from './store'
import { healthOf, maybeDigest } from '../monitor/health'

const caller = { kind: 'line' as const, lineId: 'L' as never, sessionId: 's1' as never, bindingVersion: 1 }
const ask = { question: '先做哪块？', options: [{ id: 'a', label: '体检', recommended: true }, { id: 'b', label: '等重构' }], request_id: 'req-1' }

describe('ask_user → inbox decision → answer', () => {
    test('ask_user is idempotent on request_id, also after the item is done', async () => {
        const { app, db } = await bootMonitor()
        line(db, 'L', { kind: 'clone', employee: 'emp1' })
        const r1 = await app.mcp.call('ask_user', caller, ask)
        const r2 = await app.mcp.call('ask_user', caller, ask)
        expect(r1.status).toBe(200)
        const id = (r1.body as { inbox_item_id: string }).inbox_item_id
        expect((r2.body as { inbox_item_id: string }).inbox_item_id).toBe(id)
        expect(act(app.kernel, id, { action: 'answer', choice: 'a' }).ok).toBe(true)
        const r3 = await app.mcp.call('ask_user', caller, ask)
        expect((r3.body as { inbox_item_id: string }).inbox_item_id).toBe(id)
        expect(count(db, 'SELECT COUNT(*) AS n FROM inbox_items')).toBe(1)
        expect(db.query('SELECT employee_id FROM inbox_items').get()).toEqual({ employee_id: 'emp1' })
    })

    test('answer writes user_decision and an outbox row for the waiting line', async () => {
        const { app, db } = await bootMonitor()
        line(db, 'L', { kind: 'clone' })
        const id = ((await app.mcp.call('ask_user', caller, ask)).body as { inbox_item_id: string }).inbox_item_id
        const bad = act(app.kernel, id, { action: 'answer', choice: 'zzz' })
        expect(bad.ok).toBe(false)
        const res = act(app.kernel, id, { action: 'answer', choice: 'b', note: '先补测试' })
        expect(res.ok && res.item.status).toBe('done')
        expect(res.ok && res.item.kind === 'decision' && res.item.payload.answer).toBe('b：先补测试')
        expect(count(db, "SELECT COUNT(*) AS n FROM line_events WHERE type = 'user_decision' AND line_id = 'L'")).toBe(1)
        const ob = db.query("SELECT payload FROM outbox WHERE topic = 'inbox.answered'").get() as { payload: string }
        expect(JSON.parse(ob.payload)).toMatchObject({ inboxItemId: id, lineId: 'L', choice: 'b', source: 'line:L' })
        expect(act(app.kernel, id, { action: 'answer', choice: 'a' }).ok).toBe(false)
    })
})

describe('inbox gate', () => {
    test('same dedupe key while open adds to count; state machine; reopen conflict', async () => {
        const { app } = await bootMonitor()
        const put = () => app.kernel.inbox.put({ kind: 'fault', title: 't', lineId: null, employeeId: null, dedupeKey: 'k', payload: { ruleKey: 'r', target: 'x', detail: 'd' } })
        const a = put()
        expect(put()).toBe(a)
        expect(listItems(app.kernel, { status: 'open', limit: 10 }).items[0]!.count).toBe(2)
        expect(act(app.kernel, a, { action: 'done' }).ok).toBe(true)
        const b = put()
        expect(b).not.toBe(a)
        const re = act(app.kernel, a, { action: 'reopen' })
        expect(!re.ok && re.code).toBe('conflict')
        expect(act(app.kernel, b, { action: 'seen' }).ok).toBe(true)
        expect(act(app.kernel, b, { action: 'dismiss' }).ok).toBe(true)
        expect(act(app.kernel, a, { action: 'reopen' }).ok).toBe(true)
        expect(act(app.kernel, 'nope', { action: 'done' }).ok).toBe(false)
    })

    test('list pages newest first with a cursor', async () => {
        const { app, clock } = await bootMonitor()
        for (let i = 0; i < 5; i++) {
            clock.advance(1000)
            app.kernel.inbox.put({ kind: 'fault', title: `t${i}`, lineId: null, employeeId: null, dedupeKey: `k${i}`, payload: { ruleKey: 'r', target: 'x', detail: 'd' } })
        }
        const p1 = listItems(app.kernel, { status: 'open', limit: 2 })
        expect(p1.items.map((i) => i.title)).toEqual(['t4', 't3'])
        const p2 = listItems(app.kernel, { status: 'open', limit: 2, cursor: p1.nextCursor! })
        expect(p2.items.map((i) => i.title)).toEqual(['t2', 't1'])
        const p3 = listItems(app.kernel, { status: 'open', limit: 2, cursor: p2.nextCursor! })
        expect(p3.items.map((i) => i.title)).toEqual(['t0'])
        expect(p3.nextCursor).toBeNull()
    })
})

describe('daily health', () => {
    test('5 metrics for a day and one digest item the next morning', async () => {
        const { app, db, clock } = await bootMonitor()
        const k = app.kernel
        line(db, 'A', { kind: 'clone' })
        k.inbox.put({ kind: 'fault', title: 'x', lineId: null, employeeId: null, dedupeKey: 'f1', payload: { ruleKey: 'r', target: 'x', detail: 'd' } })
        k.events.append({ type: 'line_status', lineId: 'A' as never, data: { from: 'delivered', to: 'running', transition: 'rework' }, actor: 'user' })
        k.events.append({ type: 'heal', lineId: null, data: { ruleKey: 'r', action: 'a', target: 't', ok: true }, actor: 'rule:r' })
        db.query("INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at) VALUES ('r1', 'default', 'A', 's', 1, 'chat:x', 'completed', ?)").run(T0 + 2 * MIN)
        db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES ('c1', 'default', 'user', 'post', 'c1', 'h', 0)").run()
        db.query(
            "INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, scope, kind, text, status, round_id, created_at, updated_at) VALUES ('q1', 'default', 'c1', 'A', 'A', 'A', 'chat:x', 'message', 't', 'completed', 'r1', ?, ?)",
        ).run(T0, T0)
        expect(healthOf(db, 'default', '2026-12-22')).toEqual({ day: '2026-12-22', interruptions: 1, reworks: 1, queueWaitP95Ms: 2 * MIN, stuck: 0, heals: 1 })
        const state = { lastDay: null as string | null }
        clock.set(T0 + 86_400_000 + 7 * 60 * MIN)
        expect(maybeDigest(k, clock.now(), state)).toBeNull()
        clock.set(T0 + 86_400_000 + 8 * 60 * MIN)
        const id = maybeDigest(k, clock.now(), state)
        expect(id).toBeTruthy()
        expect(maybeDigest(k, clock.now() + MIN, { lastDay: null })).toBeNull()
        const item = listItems(k, { status: 'open', limit: 10 }).items.find((i) => i.kind === 'digest')!
        expect(item.title).toContain('2026-12-22')
        expect(item.kind === 'digest' && item.payload.stats.interruptions).toBe(1)
        const api = (await app.router['handlers'].get('healthDaily')!({ query: { days: 2 } } as never)) as { items: { day: string }[] }
        expect(api.items.map((d) => d.day)).toEqual(['2026-12-22', '2026-12-23'])
    })
})

describe('log tool', () => {
    test('run log lines go to a day file; issues open once, count repeats, close by prefix', async () => {
        const { mkdtempSync, readFileSync } = await import('node:fs')
        const { tmpdir } = await import('node:os')
        const { join } = await import('node:path')
        const { writeLog } = await import('./log')
        const { app, db } = await bootMonitor()
        line(db, 'L', { kind: 'clone', employee: 'emp1' })
        const dir = mkdtempSync(join(tmpdir(), 'v2-log-'))
        expect(writeLog(app.kernel, caller, { kind: 'goal', text: '做事件流', request_id: 'r1' }, dir)).toEqual({ ok: true })
        expect(readFileSync(join(dir, '2026-12-22', 'emp1.md'), 'utf8')).toBe('- 00:00 goal: 做事件流 <!-- line:L -->\n')
        const a = writeLog(app.kernel, caller, { kind: 'issue_open', text: 'vm 内存不足会杀 runner', request_id: 'r2' }, dir)
        const b = writeLog(app.kernel, caller, { kind: 'issue_open', text: 'vm  内存不足会杀 runner', request_id: 'r3' }, dir)
        expect(a.ok && b.ok && a.issue_id === b.issue_id).toBe(true)
        expect(db.query('SELECT count, employee_id FROM issues').get()).toEqual({ count: 2, employee_id: 'emp1' })
        expect(writeLog(app.kernel, caller, { kind: 'issue_open', text: 'x'.repeat(121), request_id: 'r4' }, dir).ok).toBe(false)
        const id = (a as { issue_id: string }).issue_id
        expect(writeLog(app.kernel, caller, { kind: 'issue_close', text: id.slice(0, 12), request_id: 'r5' }, dir)).toEqual({ ok: true, issue_id: id })
        expect(writeLog(app.kernel, caller, { kind: 'issue_close', text: id.slice(0, 12), request_id: 'r6' }, dir).ok).toBe(false)
        const viaMcp = await app.mcp.call('log', caller, { kind: 'note', text: 'hi', request_id: 'r7' })
        expect(viaMcp.status).toBe(200)
    })
})

describe('inboxList over HTTP', () => {
    test('?kind=decision returns only decisions', async () => {
        const { Hono } = await import('hono')
        const { app } = await bootMonitor()
        app.kernel.inbox.put({ kind: 'digest', title: 'd', lineId: null, employeeId: null, dedupeKey: 'h1', payload: { digest: 'health', reportId: null, stats: {} } })
        app.kernel.inbox.put({ kind: 'decision', title: 'q', lineId: null, employeeId: null, dedupeKey: 'q1', payload: { question: 'q', options: [], source: 'user' } })
        const web = new Hono()
        app.router.mount(web)
        const res = (await (await web.request('/api/v2/inbox?kind=decision')).json()) as { items: { kind: string }[] }
        expect(res.items.map((i) => i.kind)).toEqual(['decision'])
        const all = (await (await web.request('/api/v2/inbox')).json()) as { items: { kind: string }[] }
        expect(all.items).toHaveLength(2)
    })

    test('a row that does not fit its schema shows as unreadable; the others still come, and it can be put away', async () => {
        const { Hono } = await import('hono')
        const { app, db } = await bootMonitor()
        const put = (k: string) => app.kernel.inbox.put({ kind: 'fault', title: k, lineId: null, employeeId: null, dedupeKey: k, payload: { ruleKey: 'r', target: k, detail: 'd' } })
        const bad = put('bad')
        const broken = put('broken')
        const good = put('good')
        const raw = JSON.stringify({ failures: 3, lastError: 'runner lost it', holdId: null, next: 'x' })
        db.query('UPDATE inbox_items SET payload = ? WHERE id = ?').run(raw, bad)
        db.query("UPDATE inbox_items SET kind = 'decision', payload = '{' WHERE id = ?").run(broken)
        const web = new Hono()
        app.router.mount(web)
        type Got = { id: string; kind: string; title: string; status: string; payload: { ruleKey: string; detail: string } }
        for (const status of ['open', 'all']) {
            const res = await web.request(`/api/v2/inbox?status=${status}`)
            expect(res.status).toBe(200)
            const items = ((await res.json()) as { items: Got[] }).items
            expect(items.map((i) => i.id).sort()).toEqual([bad, broken, good].sort())
            expect(items.find((i) => i.id === good)!.title).toBe('good')
            expect(items.find((i) => i.id === bad)).toMatchObject({ kind: 'fault', title: '这条读不出来：bad', payload: { ruleKey: 'inbox.unreadable' } })
            expect(items.find((i) => i.id === bad)!.payload.detail).toContain('runner lost it')
        }
        const act = async (id: string, body: unknown) => {
            const res = await web.request(`/api/v2/inbox/${id}/act`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
            return { status: res.status, body: (await res.json()) as { item?: Got; code?: string } }
        }
        for (const id of [bad, broken]) {
            for (const [action, status] of [['seen', 'seen'], ['dismiss', 'dismissed'], ['reopen', 'open'], ['done', 'done']] as const) {
                const r = await act(id, { action })
                expect(r.status).toBe(200)
                expect(r.body.item!.status).toBe(status)
            }
        }
        expect((await act(broken, { action: 'answer', choice: 'a' })).body.code).toBe('invalid_input')
        // Putting it away changed only the status: the row keeps what was written.
        expect(db.query('SELECT payload FROM inbox_items WHERE id = ?').get(bad)).toEqual({ payload: raw })
    })
})

describe('inbox.put checks what it writes', () => {
    test('a payload that does not fit is kept as a fault, on the insert and on the repeat; nothing throws', async () => {
        const { app, db } = await bootMonitor()
        const { inbox } = app.kernel
        const wrong = { kind: 'fault', title: 'Line x could not start', lineId: 'L', employeeId: 'emp1', dedupeKey: 'k', payload: { failures: 3, lastError: 'runner lost it' } } as never
        const id = inbox.put(wrong)
        const shown = () => listItems(app.kernel, { status: 'open', limit: 10 }).items
        expect(shown()).toMatchObject([{ id, kind: 'fault', lineId: 'L', employeeId: 'emp1', count: 1, payload: { ruleKey: 'inbox.bad_payload', target: 'k' } }])
        expect((shown()[0]!.payload as { detail: string }).detail).toContain('runner lost it')
        expect(inbox.put(wrong)).toBe(id)
        expect(shown()).toMatchObject([{ id, count: 2 }])
        // A bad repeat leaves the good open question alone.
        const q = { kind: 'decision' as const, title: 'q', lineId: null, employeeId: null, dedupeKey: 'q', payload: { question: 'q', options: [], source: 'user' } }
        const good = inbox.put(q)
        const bad = inbox.put({ ...q, payload: { question: 'q' } } as never)
        expect(bad).not.toBe(good)
        expect(listItems(app.kernel, { status: 'open', limit: 10, kind: 'decision' }).items).toMatchObject([{ id: good, count: 1, payload: { question: 'q', options: [] } }])
        // Not even JSON, and no title.
        const loop: Record<string, unknown> = {}
        loop.self = loop
        expect(() => inbox.put({ kind: 'nope', payload: loop } as never)).not.toThrow()
        // What the thing reported is fixed: both go.
        expect(inbox.settle!('q')).toBe(true)
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE status = 'open' AND dedupe_key LIKE '%q'")).toBe(0)
    })
})

describe('reopen a decision', () => {
    test('answer → reopen → the answer is gone, status open; answering again works', async () => {
        const { app, db } = await bootMonitor()
        line(db, 'L', { kind: 'clone' })
        const id = ((await app.mcp.call('ask_user', caller, ask)).body as { inbox_item_id: string }).inbox_item_id
        expect(act(app.kernel, id, { action: 'answer', choice: 'a' }).ok).toBe(true)
        const re = act(app.kernel, id, { action: 'reopen' })
        expect(re.ok && re.item.status).toBe('open')
        const item = listItems(app.kernel, { status: 'open', limit: 10 }).items.find((i) => i.id === id)!
        expect(item.kind === 'decision' && item.payload.answer).toBeUndefined()
        const again = act(app.kernel, id, { action: 'answer', choice: 'b' })
        expect(again.ok && again.item.kind === 'decision' && again.item.payload.answer).toBe('b')
    })
})

describe('inbox.answered carries the question and the chosen label', () => {
    test('known option → its label; own answer → null label', async () => {
        const { app, db } = await bootMonitor()
        line(db, 'L', { kind: 'clone' })
        const id = ((await app.mcp.call('ask_user', caller, ask)).body as { inbox_item_id: string }).inbox_item_id
        act(app.kernel, id, { action: 'answer', choice: 'a' })
        const p1 = JSON.parse((db.query("SELECT payload FROM outbox WHERE topic = 'inbox.answered' ORDER BY created_at, id LIMIT 1").get() as { payload: string }).payload)
        expect(p1).toMatchObject({ inboxItemId: id, choice: 'a', question: '先做哪块？', choiceLabel: '体检' })
        act(app.kernel, id, { action: 'reopen' })
        act(app.kernel, id, { action: 'answer', choice: 'own', note: '先补测试' })
        const rows = (db.query("SELECT payload FROM outbox WHERE topic = 'inbox.answered'").all() as { payload: string }[]).map((r) => JSON.parse(r.payload))
        expect(rows.find((r) => r.choice === 'own')).toMatchObject({ question: '先做哪块？', choiceLabel: null, note: '先补测试' })
    })
})

describe('what 收件箱 reads: each kind with its own limit', () => {
    test('120 leftovers do not push out a hand-in, a question or an alert; the limit holds for each kind', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'M', { kind: 'main' }); line(db, 'I', { kind: 'clone', parent: 'M' }); line(db, 'H', { kind: 'clone', parent: 'I' })
        const put = (x: object) => { clock.advance(1); app.kernel.inbox.put({ lineId: null, employeeId: null, dedupeKey: null, ...x } as never) }
        put({ kind: 'delivery', title: '交了', lineId: 'I', payload: { deliveryId: 'd', reportId: null, excerpt: '' } })
        put({ kind: 'decision', title: '问', lineId: 'H', payload: { question: '?', options: [], source: 'line:H' } })
        put({ kind: 'fault', title: '出错了', lineId: 'M', payload: { ruleKey: 'watch.flood', target: 'line:M', detail: '' } })
        for (let i = 0; i < 120; i++) put({ kind: 'fault', title: `遗留 ${i}`, payload: { ruleKey: 'patrol.issue_escalate', target: `issue:${i}`, detail: '' } })
        const q = { status: 'open' as const, limit: 100 }, old = listItems(app.kernel, q).items
        expect(old.filter((i) => !i.title.startsWith('遗留'))).toEqual([]) // what the page got until now
        const now = listItems(app.kernel, { ...q, per: 'kind' })
        expect(now.items.filter((i) => !i.title.startsWith('遗留')).map((i) => i.title)).toEqual(['出错了', '问', '交了'])
        expect(now.items.length).toBe(103)
        // The card of a helper belongs to its item; an item and a dialogue of an employee to themselves.
        expect(now.itemOf).toEqual({ H: 'I' })
        expect(listItems(app.kernel, { ...q, per: 'kind', kind: 'delivery' }).items.map((i) => i.title)).toEqual(['交了'])
    })
    test('危险命令 is a record: not in what the page reads, nor an interruption; asked for by its rule it is all there, also put away and of closed things', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'M', { kind: 'main' }); line(db, 'I', { kind: 'clone', parent: 'M' }); line(db, 'H', { kind: 'clone', parent: 'I' }); line(db, 'X', { kind: 'clone', parent: 'M', status: 'closed' })
        const run = async (lineId: string) => { app.kernel.events.append({ type: 'tool_call', lineId: lineId as never, data: { sessionId: 's', tool: 'Bash', command: 'git push' }, actor: `line:${lineId}` }); await app.tick(clock.advance(1000)) }
        for (const id of ['M', 'I', 'H', 'X']) await run(id)
        db.query("UPDATE inbox_items SET status = 'dismissed' WHERE line_id = 'I'").run()
        expect(listItems(app.kernel, { status: 'open', limit: 100, per: 'kind' }).items).toEqual([])
        expect(healthOf(db, 'default', '2026-12-22').interruptions).toBe(0)
        const record = (under?: string) => listItems(app.kernel, { status: 'all', limit: 100, per: 'kind', rule: 'guard.danger_command', under })
        expect(record().items.map((i) => i.lineId as string)).toEqual(['X', 'H', 'I', 'M'])
        expect(record().itemOf).toEqual({ H: 'I' })
        // The page of an item: its own and those of its helpers.
        expect(record('I').items.map((i) => i.lineId as string)).toEqual(['H', 'I'])
        // Run just before the item was closed: written down, but no open card is left on it.
        expect(db.query("SELECT status FROM inbox_items WHERE line_id = 'X'").get()).toEqual({ status: 'done' })
    })
})
