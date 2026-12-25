import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { claimOutboxRow, OUTBOX_LEASE_MS, releaseExpiredLeases } from '../kernel/outboxClaim'
import { eventsModule } from './module'
import { inboxModule } from '../inbox/module'
import { dispatchOutbox, OUTBOX_MAX_ATTEMPTS } from './outboxDispatcher'
import { act, listItems } from '../inbox/store'

const T0 = Date.UTC(2026, 11, 21, 16, 0)

async function boot() {
    const db = new Database(':memory:', { strict: true })
    const clock = new VirtualClock(T0)
    const app = await bootV2({ db, clock, modules: [eventsModule, inboxModule] })
    const status = (id: string) => db.query('SELECT status, attempts FROM outbox WHERE id = ?').get(id) as { status: string; attempts: number }
    return { db, clock, app, k: app.kernel, status }
}

describe('R6: one claim per row', () => {
    test('two dispatchers on the same due row: the handler runs once', async () => {
        const { k, clock, status } = await boot()
        let runs = 0
        let release!: () => void
        const gate = new Promise<void>((resolve) => { release = resolve })
        k.outboxHandlers.register('slow.topic', async () => {
            runs++
            await gate
        })
        k.outbox.enqueue('slow.topic', {}, { id: 'o1' })
        // Both passes read the row as pending before either finishes the handler.
        const a = dispatchOutbox(k, clock.now())
        const b = dispatchOutbox(k, clock.now())
        release()
        await Promise.all([a, b])
        expect(runs).toBe(1)
        expect(status('o1')).toEqual({ status: 'done', attempts: 1 })
    })

    test('a claim excludes every other claimer; a ran-out lease goes back to pending and is claimed again', async () => {
        const { db, clock, status } = await boot()
        db.query("INSERT INTO outbox (id, namespace, topic, payload, next_at, created_at) VALUES ('o2', 'default', 't', '{}', ?, ?)").run(T0, T0)
        expect(claimOutboxRow(db, 'o2', clock.now())?.id).toBe('o2')
        expect(claimOutboxRow(db, 'o2', clock.now())).toBeNull()
        expect(status('o2').status).toBe('leased')
        expect(releaseExpiredLeases(db, clock.advance(OUTBOX_LEASE_MS - 1))).toBe(0)
        expect(releaseExpiredLeases(db, clock.advance(2))).toBe(1)
        expect(claimOutboxRow(db, 'o2', clock.now())?.id).toBe('o2')
    })
})

describe('R7: a dead critical row goes to the inbox and can be replayed', () => {
    test('lines.spawn fails 5 times → inbox fault → replay → the handler runs again → success closes the fault', async () => {
        const { k, db, clock, status } = await boot()
        let fail = true
        let runs = 0
        k.outboxHandlers.register('lines.spawn', async () => {
            runs++
            if (fail) throw new Error('runner offline')
        })
        k.outbox.enqueue('lines.spawn', { topic: 'lines.spawn', operationId: 'op1' }, { id: 'sp1' })
        for (let i = 0; i < 8; i++) await dispatchOutbox(k, clock.advance(600_000))
        expect(runs).toBe(OUTBOX_MAX_ATTEMPTS)
        expect(status('sp1')).toEqual({ status: 'dead', attempts: OUTBOX_MAX_ATTEMPTS })
        const fault = listItems(k, { status: 'open', limit: 10 }).items.find((item) => item.kind === 'fault')!
        expect(fault.kind === 'fault' && fault.payload).toMatchObject({ ruleKey: 'outbox.dead', target: 'outbox:sp1' })
        expect(fault.title).toContain('lines.spawn')

        fail = false
        const replayed = act(k, fault.id, { action: 'replay' })
        expect(replayed.ok).toBe(true)
        expect(status('sp1')).toEqual({ status: 'pending', attempts: 0 })
        // Still in the inbox until the replay works.
        expect(listItems(k, { status: 'open', limit: 10 }).items.map((item) => item.id)).toContain(fault.id)
        await dispatchOutbox(k, clock.advance(1))
        expect(runs).toBe(OUTBOX_MAX_ATTEMPTS + 1)
        expect(status('sp1').status).toBe('done')
        expect((db.query('SELECT status FROM inbox_items WHERE id = ?').get(fault.id) as { status: string }).status).toBe('done')
        // A second replay is refused: the row is not dead.
        expect(act(k, fault.id, { action: 'replay' }).ok).toBe(false)
    })

    test('a dead row of another topic only writes the heal event; a non-outbox fault cannot be replayed', async () => {
        const { k, db, clock } = await boot()
        k.outboxHandlers.register('line.remind', async () => {
            throw new Error('nope')
        })
        k.outbox.enqueue('line.remind', { lineId: 'L', ruleKey: 'r', text: 't' }, { id: 'rm1' })
        for (let i = 0; i < 8; i++) await dispatchOutbox(k, clock.advance(600_000))
        expect((db.query("SELECT COUNT(*) AS n FROM inbox_items").get() as { n: number }).n).toBe(0)
        expect((db.query("SELECT COUNT(*) AS n FROM line_events WHERE type = 'heal' AND json_extract(data, '$.target') = 'rm1'").get() as { n: number }).n).toBe(1)
        const other = k.inbox.put({ kind: 'fault', title: 'x', lineId: null, employeeId: null, dedupeKey: 'x', payload: { ruleKey: 'patrol.stuck', target: 'line:L', detail: 'd' } })
        expect(act(k, other, { action: 'replay' }).ok).toBe(false)
    })
})

describe('R7 over HTTP', () => {
    test('POST /api/v2/inbox/:id/act {action: replay} puts the dead row back', async () => {
        const { Hono } = await import('hono')
        const { k, app, clock, status } = await boot()
        k.outboxHandlers.register('inbox.answered', async () => {
            throw new Error('line gone')
        })
        k.outbox.enqueue('inbox.answered', { inboxItemId: 'x', lineId: null, source: 's', choice: 'a', note: null }, { id: 'ans1' })
        for (let i = 0; i < 8; i++) await dispatchOutbox(k, clock.advance(600_000))
        const fault = listItems(k, { status: 'open', limit: 10 }).items.find((item) => item.kind === 'fault')!
        const web = new Hono()
        app.router.mount(web)
        const res = await web.request(`/api/v2/inbox/${fault.id}/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'replay' }) })
        expect(res.status).toBe(200)
        expect(status('ans1')).toEqual({ status: 'pending', attempts: 0 })
    })
})

describe('round 2 S7: lease token', () => {
    test('A times out, B claims again, A comes back: A settles nothing, B settles', async () => {
        const { k, db, clock, status } = await boot()
        const { settleOutboxRow } = await import('../kernel/outboxClaim')
        db.query("INSERT INTO outbox (id, namespace, topic, payload, next_at, created_at) VALUES ('t1', 'default', 'lines.spawn', '{}', ?, ?)").run(T0, T0)
        const a = claimOutboxRow(db, 't1', clock.now())!
        clock.advance(OUTBOX_LEASE_MS + 1)
        expect(releaseExpiredLeases(db, clock.now())).toBe(1)
        const b = claimOutboxRow(db, 't1', clock.now())!
        expect(b.leaseToken).not.toBe(a.leaseToken)
        // A's late success and A's late failure both lose; B's lease is untouched.
        expect(settleOutboxRow(k, a, { ok: true })).toBe('lost')
        expect(settleOutboxRow(k, a, { ok: false, error: 'late', backoffMs: undefined })).toBe('lost')
        expect(status('t1')).toEqual({ status: 'leased', attempts: 0 })
        expect(settleOutboxRow(k, b, { ok: true })).toBe('done')
        expect(status('t1')).toEqual({ status: 'done', attempts: 1 })
    })
})

describe('round 2 S8', () => {
    test('one backoff table: both dispatch paths give up at the 5th failure', async () => {
        const { OUTBOX_BACKOFF_MS, outboxBackoffAfter } = await import('../kernel/outboxClaim')
        const { DEFAULT_SCHEDULER_OPTIONS } = await import('../lines/scheduler')
        expect(OUTBOX_MAX_ATTEMPTS).toBe(5)
        expect([1, 2, 3, 4, 5].map((n) => outboxBackoffAfter(n))).toEqual([1_000, 5_000, 30_000, 120_000, undefined])
        // The lines scheduler used its own 5-wait table: dead only at the 6th failure.
        expect(DEFAULT_SCHEDULER_OPTIONS.outboxBackoffMs).toEqual(OUTBOX_BACKOFF_MS)
        expect(outboxBackoffAfter(5, DEFAULT_SCHEDULER_OPTIONS.outboxBackoffMs)).toBeUndefined()
    })

    test('a replay the topic owner refuses keeps the fault and the dead row; an allowed one goes through', async () => {
        const { k, db, clock, status } = await boot()
        const { registerOutboxReplayCheck } = await import('../kernel/outboxClaim')
        const live = new Set<string>()
        registerOutboxReplayCheck(db, 'lines.spawn', (p) =>
            live.has((p as { operationId: string }).operationId) ? { ok: true } : { ok: false, reason: '这次起会话已经作废' })
        let runs = 0
        k.outboxHandlers.register('lines.spawn', async () => {
            runs++
            throw new Error('runner offline')
        })
        k.outbox.enqueue('lines.spawn', { topic: 'lines.spawn', operationId: 'op-gone' }, { id: 'sp2' })
        for (let i = 0; i < 8; i++) await dispatchOutbox(k, clock.advance(600_000))
        const fault = listItems(k, { status: 'open', limit: 10 }).items.find((item) => item.kind === 'fault')!
        const refused = act(k, fault.id, { action: 'replay' })
        expect(!refused.ok && refused.message).toContain('作废')
        expect(status('sp2').status).toBe('dead')
        expect(listItems(k, { status: 'open', limit: 10 }).items.map((item) => item.id)).toContain(fault.id)
        await dispatchOutbox(k, clock.advance(600_000))
        expect(runs).toBe(OUTBOX_MAX_ATTEMPTS)
        live.add('op-gone')
        expect(act(k, fault.id, { action: 'replay' }).ok).toBe(true)
        expect(status('sp2')).toEqual({ status: 'pending', attempts: 0 })
    })

    test('the fault of a replayed row is closed through InboxPort.settle, not a direct write', async () => {
        const { k, clock } = await boot()
        let fail = true
        k.outboxHandlers.register('lines.archive', async () => {
            if (fail) throw new Error('x')
        })
        k.outbox.enqueue('lines.archive', { topic: 'lines.archive', agent: 'claude', sessionId: 's' }, { id: 'ar1' })
        for (let i = 0; i < 8; i++) await dispatchOutbox(k, clock.advance(600_000))
        const fault = listItems(k, { status: 'open', limit: 10 }).items.find((item) => item.kind === 'fault')!
        const settled: string[] = []
        const port = k.inbox
        const original = port.settle!.bind(port)
        port.settle = (key: string, ns?: string) => {
            settled.push(key)
            return original(key, ns)
        }
        fail = false
        act(k, fault.id, { action: 'replay' })
        await dispatchOutbox(k, clock.advance(1))
        expect(settled).toEqual(['outbox_dead:ar1'])
        expect(listItems(k, { status: 'open', limit: 10 }).items.map((item) => item.id)).not.toContain(fault.id)
    })
})

describe('round 2 S8 with the real lines module', () => {
    test('a dead lines.spawn whose operation was abandoned is not replayed; the fault stays', async () => {
        const { V2_MODULES } = await import('../boot')
        const db = new Database(':memory:', { strict: true })
        const clock = new VirtualClock(T0)
        const app = await bootV2({ db, clock, modules: V2_MODULES })
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('L', 'default', 'clone', 'L', 'failed', ?, ?)").run(T0, T0)
        db.query("INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, lease_until, created_at, updated_at) VALUES ('op1', 'L', 1, 'm', 'abandoned', 0, ?, ?)").run(T0, T0)
        db.query("INSERT INTO outbox (id, namespace, topic, payload, status, attempts, next_at, created_at) VALUES ('spx', 'default', 'lines.spawn', ?, 'dead', 5, ?, ?)").run(JSON.stringify({ topic: 'lines.spawn', operationId: 'op1' }), T0, T0)
        const faultId = app.kernel.inbox.put({ kind: 'fault', title: 't', lineId: null, employeeId: null, dedupeKey: 'outbox_dead:spx', payload: { ruleKey: 'outbox.dead', target: 'outbox:spx', detail: 'd' } })
        const res = act(app.kernel, faultId, { action: 'replay' })
        expect(!res.ok && res.message).toContain('abandoned')
        expect((db.query("SELECT status FROM outbox WHERE id = 'spx'").get() as { status: string }).status).toBe('dead')
        expect((db.query('SELECT status FROM inbox_items WHERE id = ?').get(faultId) as { status: string }).status).toBe('open')
    })

    test('lines.spawn replay check: missing op, ended line, abandoned op on a live line, live op on a live line', async () => {
        const { V2_MODULES } = await import('../boot')
        const db = new Database(':memory:', { strict: true })
        const clock = new VirtualClock(T0)
        const app = await bootV2({ db, clock, modules: V2_MODULES })
        const line = (id: string, status: string) =>
            db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES (?, 'default', 'clone', ?, ?, ?, ?)").run(id, id, status, T0, T0)
        const op = (id: string, lineId: string, status: string) =>
            db.query("INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, lease_until, created_at, updated_at) VALUES (?, ?, 1, 'm', ?, 0, ?, ?)").run(id, lineId, status, T0, T0)
        line('Lc', 'closed')
        line('La', 'running')
        line('Lr', 'opening')
        op('opc', 'Lc', 'requested')
        op('opa', 'La', 'abandoned')
        op('opr', 'Lr', 'started')
        const replay = (rowId: string, operationId: string) => {
            db.query("INSERT INTO outbox (id, namespace, topic, payload, status, attempts, next_at, created_at) VALUES (?, 'default', 'lines.spawn', ?, 'dead', 5, ?, ?)").run(rowId, JSON.stringify({ topic: 'lines.spawn', operationId }), T0, T0)
            const faultId = app.kernel.inbox.put({ kind: 'fault', title: 't', lineId: null, employeeId: null, dedupeKey: `outbox_dead:${rowId}`, payload: { ruleKey: 'outbox.dead', target: `outbox:${rowId}`, detail: 'd' } })
            return act(app.kernel, faultId, { action: 'replay' })
        }
        const msg = (r: ReturnType<typeof act>) => (r.ok ? 'ok' : r.message)
        expect(msg(replay('s1', 'gone'))).toBe('这次起会话的记录已不存在')
        expect(msg(replay('s2', 'opc'))).toBe('这条线已结束')
        expect(msg(replay('s3', 'opa'))).toContain('线还在时系统会自动重试')
        expect(msg(replay('s4', 'opr'))).toBe('ok')
        expect((db.query("SELECT status FROM outbox WHERE id = 's4'").get() as { status: string }).status).toBe('pending')
    })
})
