/** Identity context: routes validate against the V2_ROUTES contract. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { MCP_V2_TOOLS, ROLE_MAX, V2_ROUTES } from '@matemind/protocol/v2'
import { applyV2Migrations } from '../db/migrate'
import { V2Router } from '../api/router'
import { McpRouter } from '../api/mcp'
import type { V2Kernel, V2Wiring } from '../kernel/ports'
import { createIdentityModule } from './module'
import { decodeCursor, encodeCursor, roleLine } from './queries'

const NOW = Date.UTC(2026, 11, 22, 3)
let db: Database
let app: Hono
let mcp: McpRouter

function seed(db: Database) {
    db.exec(`
        CREATE TABLE employees (id TEXT PRIMARY KEY, namespace TEXT NOT NULL DEFAULT 'default', name TEXT NOT NULL, emoji TEXT, status TEXT NOT NULL DEFAULT 'active',
            home_path TEXT NOT NULL, machine_id TEXT NOT NULL, directory TEXT NOT NULL, agent TEXT NOT NULL, model TEXT, timezone TEXT NOT NULL,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sort_order INTEGER, pinned INTEGER);
        CREATE TABLE reports (id TEXT PRIMARY KEY, namespace TEXT NOT NULL DEFAULT 'default', session_id TEXT, task_id TEXT, title TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'unknown', markdown TEXT NOT NULL DEFAULT '', metadata TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE report_shares (id TEXT PRIMARY KEY, report_id TEXT NOT NULL, namespace TEXT NOT NULL DEFAULT 'default', token TEXT NOT NULL UNIQUE,
            created_by TEXT, created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER);
        CREATE TABLE report_pages (report_id TEXT PRIMARY KEY, namespace TEXT NOT NULL DEFAULT 'default', html TEXT NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE machines (id TEXT PRIMARY KEY, namespace TEXT NOT NULL DEFAULT 'default', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            metadata TEXT, active INTEGER DEFAULT 0, active_at INTEGER);
    `)
    applyV2Migrations(db)
    db.exec(`
        INSERT INTO employees (id, name, emoji, home_path, machine_id, directory, agent, timezone, created_at, updated_at) VALUES
            ('e1', 'Matemind', '🛠️', 'Matemind/员工/Matemind', 'm1', '/tmp', 'claude', 'Asia/Shanghai', 1, 1),
            ('e2', 'Other', NULL, 'Matemind/员工/Other', 'm1', '/tmp', 'claude', 'Asia/Shanghai', 2, 2);
        INSERT INTO work_lines (id, namespace, kind, root_id, upstream, status, created_at, updated_at) VALUES
            ('L-main', 'default', 'main', 'L-main', 'system', 'opening', 1, 1);
        INSERT INTO line_specs (line_id, namespace, employee_id, lifetime, coordinates) VALUES ('L-main', 'default', 'e1', 'resident', '{"employee":"e1"}');
        INSERT INTO line_slots (namespace, employee_id, slot_key, line_id, claimed_at) VALUES ('default', 'e1', 'main', 'L-main', 1);
        INSERT INTO work_lines (id, namespace, kind, parent_id, root_id, depth, upstream, status, created_at, updated_at) VALUES
            ('L-task', 'default', 'task', 'L-main', 'L-main', 1, 'line', 'opening', 5, 5);
        INSERT INTO line_specs (line_id, namespace, employee_id, title, lifetime, coordinates) VALUES ('L-task', 'default', 'e1', '修投递', 'once', '{"employee":"e1","domain":"matemind"}');
        INSERT INTO line_pause_holds (id, line_id, reason, by_actor, started_at) VALUES ('h1', 'L-task', 'migrated', 'system', 5);
        INSERT INTO memory_entries (id, namespace, chain_id, text, coordinates, maturity, origin, valid_from, status, tier, created_at, updated_at) VALUES
            ('m1', 'default', 'm1', '部署用 anchor 重启', '{"employee":"e1"}', 'fact', 'agent', 1, 'active', 'resident', 1, 9);
        INSERT INTO memory_entry_tags (memory_id, kind, key, value) VALUES ('m1', 'coord', 'employee', 'e1'), ('m1', 'facet', 'maturity', 'fact');
        INSERT INTO issues (id, namespace, employee_id, text, count, status, created_at, updated_at) VALUES ('i1', 'default', 'e1', 'vm 内存', 2, 'open', 1, 3);
        INSERT INTO reports (id, title, markdown, metadata, created_at, updated_at) VALUES
            ('r1', '报告一', '# a', '{"v1":{"sessionId":"s","employeeId":"e1"}}', 1, 10),
            ('r2', '报告二', '# b', NULL, 1, 20),
            ('r4', '资料', '# d', '{"reportKind":"material","kind":"dashboard"}', 1, 5),
            ('r3', '报告三', '# c', 'not json', 1, 30);
        INSERT INTO report_shares (id, report_id, token, created_at) VALUES ('sh1', 'r1', 'tok-old', 1), ('sh2', 'r1', 'tok-new', 2);
        INSERT INTO report_pages (report_id, html, updated_at) VALUES ('r1', '<p>a</p>', 1);
    `)
    db.exec("INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'e1', 'supervisor', 1)")
    // Machines: v1 never resets active to 0; online comes from the newest machine_state event, else a fresh active_at.
    const m = db.query('INSERT INTO machines (id, created_at, updated_at, metadata, active, active_at) VALUES (?, 1, 1, ?, ?, ?)')
    m.run('m-gone', '{"displayName":"laptop"}', 1, NOW - 3 * 3600_000) // active=1 forever, newest event: offline
    m.run('m-fresh', '{"displayName":"Mini"}', 1, NOW - 30_000) // no event, touched 30 s ago
    m.run('m-stale', '{"displayName":"Old"}', 1, NOW - 10 * 60_000) // no event, touched 10 min ago
    m.run('m-back', '{"displayName":"VM"}', 0, null) // newest event: online
    const ev = db.query("INSERT INTO line_events (namespace, type, line_id, actor, at, data) VALUES ('default', 'machine_state', NULL, 'system:v1', ?, ?)")
    ev.run(NOW - 3 * 3600_000, '{"machineId":"m-gone","online":true}')
    ev.run(NOW - 3600_000, '{"machineId":"m-gone","online":false}')
    ev.run(NOW - 3600_000, '{"machineId":"m-back","online":false}')
    ev.run(NOW - 60_000, '{"machineId":"m-back","online":true}')
}

beforeAll(async () => {
    db = new Database(':memory:')
    seed(db)
    const router = new V2Router()
    mcp = new McpRouter()
    const store = new Map<string, string>([['Matemind/员工/Matemind/SOUL.md', '# Matemind\n\n- 我是谁：我负责 Matemind 的迭代。（我猜：没写职责）\n']])
    const files = { read: (home: string, f: string) => store.get(`${home}/${f}`) ?? null, write: (home: string, f: string, c: string) => void store.set(`${home}/${f}`, c) }
    await createIdentityModule({ files, instance: 'test', owner: 'owner' }).install({ db, namespace: 'default', clock: { now: () => NOW } } as unknown as V2Kernel, { router, mcp, provide: () => {}, onTick: () => {} } as unknown as V2Wiring)
    app = new Hono()
    router.mount(app)
})

afterAll(() => db.close())

const get = async (path: string) => {
    const r = await app.request(`/api/v2${path}`)
    return { status: r.status, body: (await r.json()) as Record<string, unknown> & { items?: Record<string, unknown>[] } }
}

describe('identity routes', () => {
    test('employeeList builds cards from lines, memory and SOUL', async () => {
        const { status, body } = await get('/employees')
        expect(status).toBe(200)
        expect(V2_ROUTES.employeeList.response.safeParse(body).success).toBe(true)
        expect(body.items![0]).toMatchObject({ id: 'e1', avatar: '🛠️', role: '我负责 Matemind 的迭代。', mainLineId: 'L-main', state: 'offline', domains: ['matemind'], residentUsed: 1, residentLimit: 20, latestMemory: '部署用 anchor 重启', openItems: 1 })
        expect(body.items![1]).toMatchObject({ id: 'e2', role: null, mainLineId: null, openItems: 0, position: 'staff' })
        // A helper that handed in stays open for a day; it is no work of the employee any more.
        db.exec("INSERT INTO work_lines (id, namespace, kind, parent_id, root_id, depth, upstream, status, created_at, updated_at) VALUES ('L-done', 'default', 'clone', 'L-task', 'L-main', 2, 'line', 'delivered', 6, 6); INSERT INTO line_specs (line_id, namespace, employee_id, title) VALUES ('L-done', 'default', 'e1', '交了的帮手')")
        const again = await get('/employees')
        db.exec("DELETE FROM line_specs WHERE line_id = 'L-done'; DELETE FROM work_lines WHERE id = 'L-done'")
        expect(again.body.items![0]).toMatchObject({ openItems: 1 })
        expect(body.items![0]).toMatchObject({ position: 'supervisor' })
    })
    test('employeeList follows the user: pinned first, then the dragged order, then the rest', async () => {
        const seen = async () => (await get('/employees')).body.items!.map((e) => [e.id, e.pinned, e.sortOrder])
        expect(await seen()).toEqual([['e1', false, null], ['e2', false, null]])
        try {
            db.query("UPDATE employees SET sort_order = 0 WHERE id = 'e2'").run()
            expect(await seen()).toEqual([['e2', false, 0], ['e1', false, null]])
            db.query("UPDATE employees SET pinned = 1 WHERE id = 'e1'").run()
            expect(await seen()).toEqual([['e1', true, null], ['e2', false, 0]])
            expect(V2_ROUTES.employeeList.response.safeParse((await get('/employees')).body).success).toBe(true)
        } finally {
            db.query('UPDATE employees SET sort_order = NULL, pinned = NULL').run()
        }
    })
    test('a paused employee card carries the main line hold reason; otherwise pauseReason is null', async () => {
        expect((await get('/employees')).body.items![0]).toMatchObject({ state: 'offline', pauseReason: null })
        db.query("INSERT INTO line_pause_holds (id, line_id, reason, by_actor, started_at) VALUES ('h-old', 'L-main', 'draft', 'system', 6), ('h-trial', 'L-main', 'trial', 'system', 7)").run()
        db.query("INSERT INTO line_pause_holds (id, line_id, reason, by_actor, started_at, released_at) VALUES ('h-done', 'L-main', 'user', 'user', 9, 10)").run()
        try {
            const { body } = await get('/employees')
            expect(V2_ROUTES.employeeList.response.safeParse(body).success).toBe(true)
            // the newest active hold wins; a released one does not count
            expect(body.items![0]).toMatchObject({ state: 'paused', pauseReason: 'trial' })
        } finally {
            db.query("DELETE FROM line_pause_holds WHERE id IN ('h-old', 'h-trial', 'h-done')").run()
        }
    })

    test('an employee waits for the user while a question is open, not while it is put off or closed', async () => {
        const state = async () => (await get('/employees')).body.items!.map((e) => (e as { id: string; state: string }).state)[1], before = await state()
        db.exec(`INSERT INTO inbox_items (id, namespace, kind, title, employee_id, status, payload, created_at, updated_at) VALUES ('q1', 'default', 'decision', '用哪个？', 'e2', 'open', '{"question":"用哪个？","options":[],"source":"line:x"}', 1, 1)`)
        try {
            expect(await state()).toBe('waiting_user')
            db.query("INSERT INTO ask_marks (namespace, ask_id, question, title, snoozed_until) VALUES ('default', 'inbox:q1', '用哪个？', '', ?)").run(NOW + 1000)
            expect(await state()).toBe(before)
            db.query("UPDATE ask_marks SET snoozed_until = ? WHERE ask_id = 'inbox:q1'").run(NOW - 1)
            expect(await state()).toBe('waiting_user')
            db.exec("UPDATE inbox_items SET status = 'dismissed' WHERE id = 'q1'")
            expect(await state()).toBe(before)
        } finally { db.exec("DELETE FROM inbox_items WHERE id = 'q1'; DELETE FROM ask_marks") }
    })

    test('employeeGet returns identity, items with pause state, memories and issues; 404 otherwise', async () => {
        const { status, body } = await get('/employees/e1')
        expect(status).toBe(200)
        expect(V2_ROUTES.employeeGet.response.safeParse(body).success).toBe(true)
        expect((body.card as { position: string }).position).toBe('supervisor')
        const items = body.items as unknown as { title: string; paused: boolean; employeeId: string }[]
        expect(items).toHaveLength(1)
        expect(items[0]).toMatchObject({ title: '修投递', paused: true, employeeId: 'e1' })
        expect((body.issues as unknown[]).length).toBe(1)
        expect((await get('/employees/nope')).status).toBe(404)
    })
    test('reportList pages by cursor, filters by employee via metadata.v1, newest share token wins', async () => {
        const p1 = await get('/reports?limit=2')
        expect(V2_ROUTES.reportList.response.safeParse(p1.body).success).toBe(true)
        expect(p1.body.items!.map((r) => r.id)).toEqual(['r3', 'r2'])
        const p2 = await get(`/reports?limit=2&cursor=${p1.body.nextCursor}`)
        expect(p2.body.items!.map((r) => r.id)).toEqual(['r1', 'r4'])
        expect(p2.body.nextCursor).toBeNull()
        const byEmp = await get('/reports?employeeId=e1')
        expect(byEmp.body.items).toEqual([{ id: 'r1', title: '报告一', kind: 'delivery', lineId: null, employeeId: 'e1', shareToken: 'tok-new', status: 'unknown', updatedAt: 10 }])
        expect((await get('/reports?q=二')).body.items!.map((r) => r.id)).toEqual(['r2'])
        // kind rule: explicit reportKind wins; v1 session → delivery; no line source → material
        expect((await get('/reports?kind=delivery')).body.items!.map((r) => r.id)).toEqual(['r1'])
        expect((await get('/reports?kind=material')).body.items!.map((r) => r.id)).toEqual(['r3', 'r2', 'r4'])
    })
    test('reportGet and me', async () => {
        const r = await get('/reports/r1')
        expect(V2_ROUTES.reportGet.response.safeParse(r.body).success).toBe(true)
        expect(r.body).toMatchObject({ markdown: '# a', html: '<p>a</p>' })
        expect((await get('/reports/x')).status).toBe(404)
        expect((await get('/me')).body).toEqual({ name: 'owner', namespace: 'default', instance: 'test', version: '2.0.0-alpha' })
    })
    test('a report says which item it is a part of, also when a helper handed it in; the dialogue of an employee is no item', async () => {
        const item = async (id: string) => ((await get(`/reports/${id}`)).body as { itemId?: string }).itemId
        db.exec("INSERT INTO work_lines (id, namespace, kind, parent_id, root_id, depth, upstream, status, created_at, updated_at) VALUES ('L-help', 'default', 'clone', 'L-task', 'L-main', 2, 'line', 'opening', 6, 6); INSERT INTO line_specs (line_id, namespace, employee_id, title) VALUES ('L-help', 'default', 'e1', '帮手')")
        const give = (id: string, line: string, report: string) => db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, report_id, created_at) VALUES (?, 'default', ?, 'result', 'x', ?, 7)").run(id, line, report)
        try {
            expect(await item('r2')).toBeUndefined()
            give('dh', 'L-help', 'r2'); give('dm', 'L-main', 'r3')
            expect((await get('/reports/r2')).body).toMatchObject({ summary: { lineId: 'L-help' }, itemId: 'L-task' }); expect(await item('r3')).toBeUndefined()
        } finally { db.exec("DELETE FROM deliveries WHERE id IN ('dh','dm'); DELETE FROM line_specs WHERE line_id = 'L-help'; DELETE FROM work_lines WHERE id = 'L-help'") }
    })
    test('reportGet and reportList?q= also take a share token, revoked ones too', async () => {
        db.query("UPDATE report_shares SET revoked_at = 5 WHERE token = 'tok-old'").run()
        try {
            for (const tok of ['tok-new', 'tok-old']) {
                const r = await get(`/reports/${tok}`)
                expect(r.status).toBe(200)
                expect(V2_ROUTES.reportGet.response.safeParse(r.body).success).toBe(true)
                expect(r.body).toMatchObject({ summary: { id: 'r1', shareToken: 'tok-new' }, markdown: '# a' })
                expect((await get(`/reports?q=${tok}`)).body.items!.map((x) => x.id)).toEqual(['r1'])
            }
            expect((await get('/reports/tok-none')).status).toBe(404)
            expect((await get('/reports?q=tok-none')).body.items).toEqual([])
        } finally {
            db.query("UPDATE report_shares SET revoked_at = NULL WHERE token = 'tok-old'").run()
        }
    })
})

describe('reportList?refs=', () => {
    test('says which of the asked reports are here, by id or any share token; one that is asked twice comes once', async () => {
        const r = await get('/reports?refs=tok-new,tok-none,r1,r3')
        expect(V2_ROUTES.reportList.response.safeParse(r.body).success).toBe(true)
        expect(r.body.items!.map((x) => [x.id, x.refs])).toEqual([['r3', ['r3']], ['r1', ['tok-new', 'r1']]])
        expect((await get('/reports?refs=')).body.items).toEqual([])
    })
})

describe('employeePatch, find, get', () => {
    test('employeePatch rewrites the role line in SOUL.md, or adds one', async () => {
        const r = await app.request('/api/v2/employees/e1', { method: 'PATCH', body: JSON.stringify({ role: '维护 Matemind v2' }), headers: { 'content-type': 'application/json' } })
        const body = (await r.json()) as { card: { role: string } }
        expect(r.status).toBe(200)
        expect(V2_ROUTES.employeePatch.response.safeParse(body).success).toBe(true)
        expect(body.card.role).toBe('维护 Matemind v2')
        const r2 = await app.request('/api/v2/employees/e2', { method: 'PATCH', body: JSON.stringify({ role: '新人' }), headers: { 'content-type': 'application/json' } })
        expect(((await r2.json()) as { card: { role: string } }).card.role).toBe('新人')
        expect((await app.request('/api/v2/employees/x', { method: 'PATCH', body: JSON.stringify({ role: 'a' }), headers: { 'content-type': 'application/json' } })).status).toBe(404)
    })
    test('a long 职责 is saved whole, up to ROLE_MAX; one more is refused with the limit', async () => {
        const patch = (role: string) => app.request('/api/v2/employees/e2', { method: 'PATCH', body: JSON.stringify({ role }), headers: { 'content-type': 'application/json' } })
        const whole = async () => ((await (await app.request('/api/v2/employees/e2')).json()) as { identity: { soul: string } }).identity.soul
        const role = `管这几件事：${'产品和工程，'.repeat(400)}`.slice(0, ROLE_MAX)
        expect((await patch(role)).status).toBe(200)
        expect(await whole()).toContain(`- 我是谁：${role}`)
        const long = await patch(`${role}多`)
        expect(long.status).toBe(400)
        expect(((await long.json()) as { message: string }).message).toContain(`"maximum": ${ROLE_MAX}`)
        expect((await patch('新人')).status).toBe(200)
    })
    test('.26.17: employeePatch sets model, directory, timezone and effort; null clears; the card shows them; a folder outside the allowlist is refused', async () => {
        const patch = (body: unknown) => app.request('/api/v2/employees/e1', { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
        const before = process.env.MATEMIND_ALLOWED_WORKDIRS
        process.env.MATEMIND_ALLOWED_WORKDIRS = '/trial'
        try {
            const r = await patch({ model: 'opus', directory: '/trial/app', timezone: 'Asia/Tokyo', effort: 'high' })
            const body = (await r.json()) as { card: { settings: unknown } }
            expect(r.status).toBe(200)
            expect(V2_ROUTES.employeePatch.response.safeParse(body).success).toBe(true)
            expect(body.card.settings).toEqual({ model: 'opus', directory: '/trial/app', timezone: 'Asia/Tokyo', effort: 'high' })
            const bad = await patch({ directory: '/srv/other' })
            expect(bad.status).toBe(400)
            expect(((await bad.json()) as { message: string }).message).toContain('/srv/other')
            const cleared = (await (await patch({ model: null, effort: null, timezone: null })).json()) as { card: { settings: { model: unknown; effort: unknown; directory: unknown } } }
            expect(cleared.card.settings).toMatchObject({ model: null, effort: null, timezone: null, directory: '/trial/app' })
            expect((await patch({})).status).toBe(400)
        } finally {
            if (before === undefined) delete process.env.MATEMIND_ALLOWED_WORKDIRS
            else process.env.MATEMIND_ALLOWED_WORKDIRS = before
        }
    })

    test('find lists each kind; get resolves refs and refuses unknown ones', async () => {
        const caller = { kind: 'user' } as const
        const call = async (tool: string, input: unknown) => mcp.call(tool, caller, input)
        const lines = await call('find', { kind: 'line', query: '修' })
        expect(lines.body).toEqual({ items: [{ ref: 'line/L-task', title: '修投递', state: 'opening' }] })
        expect(MCP_V2_TOOLS.find.output.safeParse(lines.body).success).toBe(true)
        expect(((await call('find', { kind: 'employee' })).body as { items: unknown[] }).items).toHaveLength(2)
        expect(((await call('find', { kind: 'report', query: '二' })).body as { items: { ref: string }[] }).items.map((i) => i.ref)).toEqual(['report/r2'])
        expect(((await call('find', { kind: 'schedule' })).body as { items: unknown[] }).items).toEqual([])
        const line = await call('get', { ref: 'line/L-task' })
        expect(line.status).toBe(200)
        expect(MCP_V2_TOOLS.get.output.safeParse(line.body).success).toBe(true)
        expect((line.body as { detail: { holds: unknown[]; title: string } }).detail).toMatchObject({ title: '修投递', holds: [{ id: 'h1', reason: 'migrated' }] })
        expect(((await call('get', { ref: 'employee/e1' })).body as { detail: { card: { id: string } } }).detail.card.id).toBe('e1')
        expect(((await call('get', { ref: 'report/r1' })).body as { detail: { markdown: string } }).detail.markdown).toBe('# a')
        expect((await call('get', { ref: 'line/none' })).status).toBe(404)
        expect((await call('get', { ref: 'bogus' })).status).toBe(404)
    })
})

describe('machine online state', () => {
    test('find and get read the newest machine_state event, else a fresh active_at; active=1 alone is not online', async () => {
        const res = await mcp.call('find', { kind: 'user' }, { kind: 'machine' })
        const items = (res.body as { items: { ref: string; state: string }[] }).items
        expect(Object.fromEntries(items.map((i) => [i.ref, i.state]))).toEqual({
            'machine/m-gone': 'offline', 'machine/m-fresh': 'online', 'machine/m-stale': 'offline', 'machine/m-back': 'online',
        })
        expect(items.slice(0, 2).every((i) => i.state === 'online')).toBe(true) // online first
        const gone = await mcp.call('get', { kind: 'user' }, { ref: 'machine/m-gone' })
        expect((gone.body as { detail: { online: boolean; displayName: string } }).detail).toMatchObject({ online: false, displayName: 'laptop' })
        const back = await mcp.call('get', { kind: 'user' }, { ref: 'machine/m-back' })
        expect((back.body as { detail: { online: boolean } }).detail.online).toBe(true)
    })
})

describe('supervisor at boot (AD-35)', () => {
    const snapshot = (d: Database) => JSON.stringify([
        d.query('SELECT * FROM employees ORDER BY id').all(),
        d.query('SELECT * FROM employee_roles ORDER BY employee_id').all(),
    ])
    const boot = async (d: Database, files: { read: (h: string, f: string) => string | null; write: (h: string, f: string, c: string) => void }) =>
        createIdentityModule({ files }).install({ db: d, namespace: 'default', clock: { now: () => NOW } } as unknown as V2Kernel, { router: new V2Router(), mcp: new McpRouter(), provide: () => {}, onTick: () => {} } as unknown as V2Wiring)

    test('no supervisor: boot adds one (row, role, SOUL/AGENTS); a second boot changes nothing', async () => {
        const d = new Database(':memory:')
        seed(d)
        d.exec("DELETE FROM employee_roles")
        const store = new Map<string, string>()
        const files = { read: (h: string, f: string) => store.get(`${h}/${f}`) ?? null, write: (h: string, f: string, c: string) => void store.set(`${h}/${f}`, c) }
        await boot(d, files)
        const { supervisorId } = await import('./roles')
        const sup = supervisorId('default')
        expect(d.query('SELECT name, status, machine_id FROM employees WHERE id = ?').get(sup)).toEqual({ name: '主管', status: 'active', machine_id: 'm1' })
        expect(d.query("SELECT employee_id FROM employee_roles WHERE position = 'supervisor'").all()).toEqual([{ employee_id: sup }])
        expect(store.get('Matemind/员工/主管/SOUL.md')).toContain('没有指定员工的杂活都由我做')
        expect(store.get('Matemind/员工/主管/AGENTS.md')).toContain('line_open')
        const before = snapshot(d)
        const filesBefore = JSON.stringify([...store])
        await boot(d, files)
        expect(snapshot(d)).toBe(before)
        expect(JSON.stringify([...store])).toBe(filesBefore)
        d.close()
    })

    test('a supervisor already set (another employee): boot changes nothing, writes no files', async () => {
        const d = new Database(':memory:')
        seed(d) // e1 is supervisor
        const before = snapshot(d)
        const writes: string[] = []
        await boot(d, { read: () => null, write: (h, f) => void writes.push(`${h}/${f}`) })
        expect(snapshot(d)).toBe(before)
        expect(writes).toEqual([])
        d.close()
    })

    test('a failing file write does not stop boot; the employee row and role are still there', async () => {
        const d = new Database(':memory:')
        seed(d)
        d.exec('DELETE FROM employee_roles')
        await boot(d, { read: () => null, write: () => { throw new Error('vault not mounted') } })
        const { supervisorId } = await import('./roles')
        expect(d.query("SELECT employee_id FROM employee_roles WHERE position = 'supervisor'").get()).toEqual({ employee_id: supervisorId('default') })
        d.close()
    })

    test('an empty instance (a machine, no employee): the supervisor works under MATEMIND_V2_WORK_DIR, never in a relative folder', async () => {
        const d = new Database(':memory:')
        seed(d)
        d.exec('DELETE FROM employees; DELETE FROM employee_roles')
        const saved = process.env.MATEMIND_V2_WORK_DIR
        process.env.MATEMIND_V2_WORK_DIR = '/tmp/matemind-test-work-does-not-exist'
        try {
            await boot(d, { read: () => null, write: () => {} })
        } finally {
            if (saved === undefined) delete process.env.MATEMIND_V2_WORK_DIR
            else process.env.MATEMIND_V2_WORK_DIR = saved
        }
        const { supervisorId } = await import('./roles')
        expect(d.query('SELECT directory FROM employees WHERE id = ?').get(supervisorId('default'))).toEqual({ directory: '/tmp/matemind-test-work-does-not-exist/主管' })
        d.close()
    })

    test('no employees and no machines: boot creates nothing', async () => {
        const d = new Database(':memory:')
        seed(d)
        d.exec('DELETE FROM employees; DELETE FROM machines; DELETE FROM employee_roles')
        await boot(d, { read: () => null, write: () => {} })
        expect(d.query('SELECT count(*) AS n FROM employees').get()).toEqual({ n: 0 })
        d.close()
    })
})

describe('helpers', () => {
    test('roleLine and cursor', () => {
        expect(roleLine(null)).toBeNull()
        expect(roleLine('# X\n\n普通一句话')).toBe('普通一句话')
        expect(decodeCursor(encodeCursor(5, 'a'))).toEqual([5, 'a'])
        expect(decodeCursor('garbage')[0]).toBe(Number.MAX_SAFE_INTEGER)
    })
})
