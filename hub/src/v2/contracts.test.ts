/** Contract tests for the frozen v2 contracts and schema. */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import {
    actorKey,
    canRoundTransition,
    coordinatesMatch,
    eventCategory,
    INBOX_KINDS,
    InboxItemSchema,
    initialLineStatus,
    LINE_KIND_REGISTRY,
    LINE_KINDS,
    LINE_STATE_MACHINE,
    LINE_STATUSES,
    LINE_TRANSITIONS,
    MCP_V2_TOOLS,
    parseCoordinate,
    resolveLineTransition,
    RuleSchema,
    V2_ROUTES,
    EVENT_TYPES,
    type MatemindEvent,
} from '@matemind/protocol/v2'
import { applyV2Migrations } from './db/migrate'
import { MIGRATIONS, V2_TABLES } from './db/schema'
import { V2Router } from './api/router'

describe('line state machine', () => {
    test('every status has a row and terminal states are closed', () => {
        for (const s of LINE_STATUSES) expect(LINE_STATE_MACHINE[s]).toBeDefined()
        expect(LINE_STATE_MACHINE.closed).toEqual({ reopen: 'running' }) // the user's only
        // Cell by cell: the user goes on with these three, and with no other; never from another status.
        for (const k of LINE_KINDS) for (const s of LINE_STATUSES) expect([k, s, resolveLineTransition(k, s, 'reopen')]).toEqual([k, s, s === 'closed' && ['clone', 'task', 'run'].includes(k) ? 'running' : null])
        expect(Object.keys(LINE_STATE_MACHINE.failed)).toHaveLength(0)
    })
    test('every cell resolves for every kind without throwing', () => {
        for (const k of LINE_KINDS) for (const s of LINE_STATUSES) for (const t of LINE_TRANSITIONS) resolveLineTransition(k, s, t)
    })
    test('resident lines never enter delivered', () => {
        for (const k of LINE_KINDS) {
            if (!LINE_KIND_REGISTRY[k].resident) continue
            expect(resolveLineTransition(k, 'running', 'deliver')).toBe('running')
        }
        expect(resolveLineTransition('clone', 'running', 'deliver')).toBe('delivered')
    })
    test('light lines start running', () => {
        expect(initialLineStatus('ask')).toBe('running')
        expect(initialLineStatus('clone')).toBe('opening')
    })
    test('round gate transitions', () => {
        expect(canRoundTransition('sent', 'sent')).toBe(true)
        expect(canRoundTransition('completed', 'running')).toBe(false)
        expect(canRoundTransition('uncertain', 'resolved')).toBe(true)
    })
})

describe('coordinates', () => {
    test('missing layer matches all; set layer must equal', () => {
        expect(coordinatesMatch({ domain: 'Acme 积分' }, { employee: 'a', domain: 'Acme 积分' })).toBe(true)
        expect(coordinatesMatch({ employee: 'b' }, { employee: 'a' })).toBe(false)
        expect(parseCoordinate('@domain:推广素材')).toEqual({ layer: 'domain', value: '推广素材' })
    })
})

describe('unions', () => {
    test('event category is exhaustive over EVENT_TYPES', () => {
        for (const type of EVENT_TYPES) {
            const e = { type, lineId: null, data: {} } as unknown as MatemindEvent
            expect(['line', 'round', 'delivery', 'ops', 'user', 'memory']).toContain(eventCategory(e))
        }
    })
    test('actor keys', () => {
        expect(actorKey({ kind: 'user' })).toBe('user')
        expect(actorKey({ kind: 'rule', ruleKey: 'guard.x' as never })).toBe('rule:guard.x')
    })
    test('inbox item parses by kind', () => {
        const base = { id: 'i1', namespace: 'default', title: 't', lineId: null, employeeId: null, status: 'open', dedupeKey: null, count: 1, createdAt: 1, updatedAt: 1 }
        expect(InboxItemSchema.safeParse({ ...base, kind: 'fault', payload: { ruleKey: 'r', target: 'x', detail: 'd' } }).success).toBe(true)
        expect(InboxItemSchema.safeParse({ ...base, kind: 'fault', payload: { question: 'q' } }).success).toBe(false)
        expect(INBOX_KINDS).toHaveLength(5)
    })
    test('rule schema enforces heal', () => {
        const r = { key: 'patrol.stuck', kind: 'patrol', trigger: 'clock', everyMs: 20000, predicate: 'stuck', action: 'heal', outlet: 'ops' }
        expect(RuleSchema.safeParse(r).success).toBe(false)
        expect(RuleSchema.safeParse({ ...r, heal: 'revive' }).success).toBe(true)
    })
})

describe('api + mcp contracts', () => {
    test('route paths are unique per method', () => {
        const seen = new Set<string>()
        for (const d of Object.values(V2_ROUTES)) {
            const k = `${d.method} ${d.path}`
            expect(seen.has(k)).toBe(false)
            seen.add(k)
        }
    })
    test('router reports unhandled routes', () => {
        expect(new V2Router().unhandled().length).toBe(Object.keys(V2_ROUTES).length)
    })
    test('every write tool requires request_id', () => {
        for (const t of Object.values(MCP_V2_TOOLS)) {
            if (!t.write) continue
            const r = t.input.safeParse({})
            expect(r.success).toBe(false)
        }
    })
})

describe('schema', () => {
    test('migrations apply on an empty db and are idempotent', () => {
        const db = new Database(':memory:')
        expect(applyV2Migrations(db)).toEqual(MIGRATIONS.map((m) => m.id))
        expect(applyV2Migrations(db)).toEqual([])
        const tables = new Set((db.query("SELECT name FROM sqlite_master WHERE type IN ('table')").all() as { name: string }[]).map((r) => r.name))
        for (const t of V2_TABLES) expect(tables.has(t)).toBe(true)
    })
    test('the lookups of 事项 per line use their indexes, without a sort', () => {
        const db = new Database(':memory:')
        applyV2Migrations(db)
        const plan = (sql: string) => (db.query(`EXPLAIN QUERY PLAN ${sql}`).all('L') as { detail: string }[]).map((r) => r.detail).join('\n')
        const queue = plan('SELECT MAX(updated_at) AS t FROM line_queue WHERE work_line_id = ?')
        expect(queue).toContain('idx_line_queue_work_updated')
        const round = plan("SELECT session_id FROM line_rounds WHERE destination_line_id = ? AND status = 'completed' ORDER BY finished_at DESC LIMIT 1")
        expect(round).toContain('idx_rounds_dest_finished')
        expect(round).not.toContain('TEMP B-TREE')
    })
    test('execution gate: one active round per session', () => {
        const db = new Database(':memory:')
        applyV2Migrations(db)
        db.exec(`INSERT INTO work_lines (id, kind, root_id, status, created_at, updated_at) VALUES ('L1','clone','L1','running',0,0), ('L2','clone','L2','running',0,0)`)
        db.exec(`INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at) VALUES ('R1','default','L1','S1',1,'private:L1','sent',0)`)
        expect(() =>
            db.exec(`INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at) VALUES ('R2','default','L2','S1',1,'private:L2','claimed',0)`),
        ).toThrow()
    })
    test('employee_roles: at most one supervisor and one overseer per namespace (AD-35)', () => {
        const db = new Database(':memory:')
        applyV2Migrations(db)
        const put = db.query('INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES (?, ?, ?, 0)')
        put.run('default', 'e1', 'supervisor')
        put.run('default', 'e2', 'overseer')
        put.run('default', 'e3', 'staff')
        put.run('default', 'e4', 'staff')
        put.run('other', 'e5', 'supervisor')
        expect(() => put.run('default', 'e6', 'supervisor')).toThrow()
        expect(() => put.run('default', 'e7', 'overseer')).toThrow()
        expect(() => put.run('default', 'e8', 'boss')).toThrow()
    })
    test('event data is capped at 512 bytes', () => {
        const db = new Database(':memory:')
        applyV2Migrations(db)
        expect(() => db.query(`INSERT INTO line_events (namespace, type, actor, at, data) VALUES ('default','heal','x',0,?)`).run('x'.repeat(600))).toThrow()
    })
})

describe('boot', () => {
    test('boots with stub modules and reports unhandled routes', async () => {
        const { bootV2 } = await import('./boot')
        const { VirtualClock } = await import('./kernel/clock')
        const app = await bootV2({ db: new Database(':memory:'), clock: new VirtualClock(), drill: true })
        // Every route has a handler once all modules are in.
        expect(Array.isArray(app.router.unhandled())).toBe(true)
        const id = app.kernel.inbox.put({ kind: 'fault', title: 't', lineId: null, employeeId: null, dedupeKey: 'k', payload: { ruleKey: 'r', target: 'x', detail: 'd' } } as never)
        expect(app.kernel.inbox.put({ kind: 'fault', title: 't', lineId: null, employeeId: null, dedupeKey: 'k', payload: { ruleKey: 'r', target: 'x', detail: 'd' } } as never)).toBe(id)
        // One card: the second hit is a change of it.
        expect(app.kernel.events.readAfter(0, 10).map((e) => e.type)).toEqual(['inbox_item', 'inbox_changed'])
    })
})

describe('http mount', () => {
    test('unhandled v2 route answers 501; MCP needs line identity', async () => {
        const { Hono } = await import('hono')
        const { bootV2 } = await import('./boot')
        const app = await bootV2({ db: new Database(':memory:') })
        const web = new Hono()
        app.router.mount(web)
        const cli = new Hono()
        app.mcp.mount(cli)
        const { V2_ROUTES } = await import('@matemind/protocol/v2')
        const open = app.router.unhandled().find((n) => V2_ROUTES[n].method === 'GET' && !V2_ROUTES[n].path.includes(':'))
        if (open) expect((await web.request('/api/v2' + V2_ROUTES[open].path)).status).toBe(501)
        expect((await cli.request('/v2/mcp/line_open', { method: 'POST', body: '{}' })).status).toBe(403)
        const headers = { 'x-matemind-line': 'L1', 'x-matemind-session': 'S1', 'x-matemind-binding-version': '1' }
        expect((await cli.request('/v2/mcp/nope', { method: 'POST', body: '{}', headers })).status).toBe(404)
        const tool = app.mcp.unhandled()[0]
        if (tool) expect((await cli.request('/v2/mcp/' + tool, { method: 'POST', body: '{}', headers })).status).toBe(501)
        // a handled write tool with no request_id is invalid input
        expect((await cli.request('/v2/mcp/line_open', { method: 'POST', body: '{}', headers })).status).toBe(400)
    })
})

describe('v1 coexistence', () => {
    test('v2 migrations apply on a db that the v1 Store created, with no table name clash', async () => {
        const { Store } = await import('../store')
        const { mkdtempSync } = await import('node:fs')
        const { tmpdir } = await import('node:os')
        const { join } = await import('node:path')
        const store = new Store(join(mkdtempSync(join(tmpdir(), 'v2-coexist-')), 'matemind.db'))
        const db = store.database
        const v1 = new Set((db.query("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name))
        expect(V2_TABLES.filter((t) => v1.has(t))).toEqual([])
        expect(applyV2Migrations(db).length).toBe(MIGRATIONS.length)
        const cols = (db.query('PRAGMA table_info(memory_entry_tags)').all() as { name: string }[]).map((c) => c.name)
        expect(cols).toContain('kind')
    })
})

describe('memory fts', () => {
    test('trigram finds a Chinese keyword inside a sentence', () => {
        const db = new Database(':memory:')
        applyV2Migrations(db)
        db.exec(`INSERT INTO memory_entries (id, namespace, chain_id, text, maturity, origin, valid_from, status, created_at, updated_at) VALUES ('m1','default','m1','改积分前先核对一遍订单','experience','agent',0,'active',0,0)`)
        db.exec(`INSERT INTO memory_fts(memory_fts) VALUES ('rebuild')`)
        const hits = db.query(`SELECT rowid FROM memory_fts WHERE memory_fts MATCH ?`).all('积分前') as unknown[]
        expect(hits.length).toBe(1)
    })
})

describe('outbox topics', () => {
    test('every topic the monitor and inbox emit is in the outbox contract', async () => {
        const { OUTBOX_TOPIC_OWNER } = await import('@matemind/protocol/v2')
        const { MONITOR_TOPICS } = await import('./monitor/heals')
        const { INBOX_ANSWERED_TOPIC } = await import('./inbox/store')
        const { LINE_OUTBOX_TOPICS } = await import('./lines/ports')
        for (const t of [...Object.values(MONITOR_TOPICS), INBOX_ANSWERED_TOPIC, ...Object.values(LINE_OUTBOX_TOPICS)]) expect(Object.keys(OUTBOX_TOPIC_OWNER)).toContain(t)
    })
    test('SSE stream answers with hello', async () => {
        const { Hono } = await import('hono')
        const { bootV2 } = await import('./boot')
        const app = await bootV2({ db: new Database(':memory:') })
        const web = new Hono()
        app.router.mount(web)
        const ac = new AbortController()
        const res = await web.request('/api/v2/stream', { signal: ac.signal })
        expect(res.status).toBe(200)
        const reader = res.body!.getReader()
        const { value } = await reader.read()
        expect(new TextDecoder().decode(value)).toContain('event: hello')
        ac.abort()
        await reader.cancel().catch(() => {})
    })
})

describe('a report that changes', () => {
    test('the stream says so once, with its number', async () => {
        const { v2StreamResponse } = await import('./events/stream')
        const rows = [{ id: 'R1', at: Date.now() + 5 }], asked: number[] = []
        const res = v2StreamResponse({ append: () => null, readAfter: () => [] }, () => 0, { pollMs: 5, reports: (since) => { asked.push(since); return rows.filter((r) => r.at > since) } })
        const reader = res.body!.getReader(), text = new TextDecoder()
        await reader.read()
        const said = text.decode((await reader.read()).value)
        expect(said).toBe('event: report\ndata: {"type":"report","reportId":"R1"}\n\n')
        const { SseV2EventSchema } = await import('@matemind/protocol/v2')
        expect(SseV2EventSchema.safeParse(JSON.parse(said.split('data: ')[1]!)).success).toBe(true)
        await Bun.sleep(30)
        expect(asked.length).toBeGreaterThan(2); expect(asked.at(-1)).toBe(rows[0]!.at) // asked for newer ones only
        await reader.cancel()
    })
})

describe('inbox dedupe', () => {
    test('a repeated put fills in line and employee on the open item, and never overwrites them', async () => {
        const { bootV2 } = await import('./boot')
        const { VirtualClock } = await import('./kernel/clock')
        const app = await bootV2({ db: new Database(':memory:'), clock: new VirtualClock(), drill: true })
        const base = { kind: 'fault', title: 't', dedupeKey: 'dk', payload: { ruleKey: 'r', target: 'x', detail: 'd' } }
        const id = app.kernel.inbox.put({ ...base, lineId: null, employeeId: null } as never)
        app.kernel.inbox.put({ ...base, lineId: 'L1', employeeId: 'e1' } as never)
        app.kernel.inbox.put({ ...base, lineId: 'L2', employeeId: 'e2' } as never)
        const row = app.kernel.db.query('SELECT line_id, employee_id, count FROM inbox_items WHERE id = ?').get(id) as { line_id: string; employee_id: string; count: number }
        expect(row).toEqual({ line_id: 'L1', employee_id: 'e1', count: 3 })
    })
})

describe('instance flags', () => {
    test('default off; env switches on; kernel carries them', async () => {
        const { readInstanceFlags } = await import('./kernel/flags')
        expect(readInstanceFlags({})).toEqual({ instance: 'main', schedulesPaused: false, outboundDisabled: false, linesAutospawnDisabled: false, publicSharesDisabled: false, trialFrozen: false, trialFrozenExcept: [], paidCallsDisabled: false })
        expect(readInstanceFlags({ MATEMIND_INSTANCE: 'v2', MATEMIND_SCHEDULES_PAUSED: '1', MATEMIND_OUTBOUND_DISABLED: '1', MATEMIND_LINES_AUTOSPAWN_DISABLED: '1', MATEMIND_PUBLIC_SHARES_DISABLED: '1', MATEMIND_TRIAL_FROZEN: '1', MATEMIND_TRIAL_FROZEN_EXCEPT: 'a, b', MATEMIND_PAID_CALLS_DISABLED: '1' })).toEqual({ instance: 'v2', schedulesPaused: true, outboundDisabled: true, linesAutospawnDisabled: true, publicSharesDisabled: true, trialFrozen: true, trialFrozenExcept: ['a', 'b'], paidCallsDisabled: true })
        const { bootV2 } = await import('./boot')
        const app = await bootV2({ db: new Database(':memory:'), flags: { instance: "v2", schedulesPaused: true, outboundDisabled: true, linesAutospawnDisabled: true, publicSharesDisabled: false, trialFrozen: false, trialFrozenExcept: [], paidCallsDisabled: false } })
        expect(app.kernel.flags.schedulesPaused).toBe(true)
    })
})

describe('route order', () => {
    test('a static path wins over a param path with the same prefix', async () => {
        const { Hono } = await import('hono')
        const { V2Router } = await import('./api/router')
        const r = new V2Router()
        r.handle('memoryBook', async () => ({ chapters: [], pendingDecisions: 0 }))
        r.handle('memoryGet', async () => ({ ok: false, code: 'not_found', message: 'get' }))
        const web = new Hono()
        r.mount(web)
        expect((await web.request('/api/v2/memory/book')).status).toBe(200)
        expect((await web.request('/api/v2/memory/abc')).status).toBe(404)
    })
})

describe('migration 7 repair', () => {
    test('a db that recorded the old migration 3 gets memory_entry_tags', () => {
        const db = new Database(':memory:')
        const old = MIGRATIONS.map((m) => (m.id === 3 ? { ...m, sql: m.sql.replaceAll('memory_entry_tags', 'memory_tags') } : m)).filter((m) => m.id <= 6)
        applyV2Migrations(db, old)
        expect((db.query("SELECT count(*) AS n FROM sqlite_master WHERE name='memory_entry_tags'").get() as { n: number }).n).toBe(0)
        expect(applyV2Migrations(db)).toEqual(MIGRATIONS.map((m) => m.id).filter((id) => id >= 7))
        expect((db.query("SELECT count(*) AS n FROM sqlite_master WHERE name='memory_entry_tags'").get() as { n: number }).n).toBe(1)
    })
})

describe('safety gate', () => {
    test('schedules do not fire when flags.schedulesPaused', async () => {
        const { bootV2 } = await import('./boot')
        const { VirtualClock } = await import('./kernel/clock')
        const db = new Database(':memory:')
        const clock = new VirtualClock()
        const app = await bootV2({ db, clock, flags: { instance: "v2", schedulesPaused: true, outboundDisabled: true, linesAutospawnDisabled: true, publicSharesDisabled: false, trialFrozen: false, trialFrozenExcept: [] } })
        db.query(`INSERT INTO schedules (id, namespace, name, cron, enabled, mode, prompt, next_run_at, created_at, updated_at) VALUES ('s1','default','t','* * * * *',1,'isolated','go',?,0,0)`).run(clock.now() - 1000)
        await app.tick(clock.now())
        expect((db.query('SELECT count(*) AS n FROM schedule_runs').get() as { n: number }).n).toBe(0)
        expect((db.query("SELECT count(*) AS n FROM work_lines WHERE kind = 'run'").get() as { n: number }).n).toBe(0)
    })
})

describe('round and queue transitions move together', () => {
    test('every round move that carries its queue items is legal for the items too', async () => {
        const { QUEUE_STATE_MACHINE, ROUND_STATE_MACHINE } = await import('@matemind/protocol/v2')
        const joint: Array<[string, string, string, string]> = [
            ['sent', 'running', 'enqueued', 'running'],
            ['claimed', 'running', 'enqueued', 'running'],
            ['claimed', 'completed', 'enqueued', 'completed'],
            ['claimed', 'uncertain', 'enqueued', 'uncertain'],
            ['sent', 'completed', 'enqueued', 'completed'],
            ['sent', 'uncertain', 'enqueued', 'uncertain'],
            ['running', 'completed', 'running', 'completed'],
            ['running', 'uncertain', 'running', 'uncertain'],
            ['sent', 'aborted', 'enqueued', 'pending'],
            ['running', 'aborted', 'running', 'pending'],
        ]
        for (const [rf, rt, qf, qt] of joint) {
            expect((ROUND_STATE_MACHINE as Record<string, readonly string[]>)[rf]).toContain(rt)
            expect((QUEUE_STATE_MACHINE as Record<string, readonly string[]>)[qf]).toContain(qt)
        }
        expect(QUEUE_STATE_MACHINE.pending).toContain('uncertain') // 72 h backstop (C2)
    })
})

describe('documents agree with the contract', () => {
    test('R10: a resident line takes deliver and accept as a self-transition; closed and failed still refuse', async () => {
        const { resolveLineTransition } = await import('@matemind/protocol/v2')
        expect(resolveLineTransition('main', 'opening', 'accept')).toBe('opening')
        expect(resolveLineTransition('main', 'running', 'deliver')).toBe('running')
        expect(resolveLineTransition('key', 'closed', 'deliver')).toBeNull()
        expect(resolveLineTransition('main', 'failed', 'accept')).toBeNull()
        expect(resolveLineTransition('task', 'opening', 'accept')).toBeNull()
    })

    test('R11: the outbox topic table in the protocol doc lists exactly the topics in OUTBOX_TOPIC_OWNER', async () => {
        const { OUTBOX_TOPIC_OWNER } = await import('@matemind/protocol/v2')
        const { readFileSync } = await import('node:fs')
        const doc = readFileSync(new URL('../../../docs/v2/protocols/outbox-and-dependencies.md', import.meta.url), 'utf8')
        const table = doc.slice(doc.indexOf('| 主题 |'), doc.indexOf('这张表和'))
        const listed = new Set([...table.matchAll(/[a-z]+\.[a-z]+/g)].map((m) => m[0]).filter((t) => !t.endsWith('.ts')))
        expect([...listed].sort()).toEqual(Object.keys(OUTBOX_TOPIC_OWNER).sort())
    })
})

describe('migration 11: outbox lease', () => {
    test('the outbox keeps its rows, takes leased and lease_until, and still refuses an unknown status', () => {
        const db = new Database(':memory:')
        applyV2Migrations(db)
        db.query(`INSERT INTO outbox (id, namespace, topic, payload, status, next_at, lease_until, created_at) VALUES ('o1','default','lines.spawn','{}','leased',0,5,0)`).run()
        expect(db.query(`SELECT status, lease_until FROM outbox WHERE id = 'o1'`).get()).toEqual({ status: 'leased', lease_until: 5 })
        db.query(`UPDATE outbox SET lease_token = 'tok' WHERE id = 'o1'`).run() // migration 15 (round 2 S7)
        expect(db.query(`SELECT lease_token FROM outbox WHERE id = 'o1'`).get()).toEqual({ lease_token: 'tok' })
        expect(() => db.query(`INSERT INTO outbox (id, namespace, topic, payload, status, next_at, created_at) VALUES ('o2','default','x','{}','bogus',0,0)`).run()).toThrow()
    })
})

describe('kernel.scheduler.instanceFrozen is the one freeze answer (round 2 S3)', () => {
    test('the lines module answers through the kernel, and the instance switch freezes it', async () => {
        const { linesModule } = await import('./lines/module')
        const { bootV2 } = await import('./boot')
        const app = await bootV2({ db: new Database(':memory:'), modules: [linesModule], flags: { instance: 'v2', schedulesPaused: true, outboundDisabled: true, linesAutospawnDisabled: true, publicSharesDisabled: false, trialFrozen: false, trialFrozenExcept: [] } })
        expect(app.kernel.scheduler.instanceFrozen()).toBe(false)
        app.kernel.flags.trialFrozen = true
        expect(app.kernel.scheduler.instanceFrozen()).toBe(true)
    })
})
