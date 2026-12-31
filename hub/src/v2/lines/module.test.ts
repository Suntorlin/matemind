/**
 * The lines module through its real entry points: MCP tools (McpRouter.call) and HTTP routes
 * (V2Router mounted on Hono), on a kernel booted with bootV2.
 */
import { conclusionOf } from './conclusion'
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import type { Actor } from '@matemind/protocol/v2'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { linesModule, getLinesRuntime } from './module'
import { FakeRunner } from './testkit'
import { inboxModule } from '../inbox/module'
import type { V2Module } from '../kernel/ports'

async function app(modules: V2Module[] = [linesModule]) {
    const db = new Database(':memory:')
    const clock = new VirtualClock(Date.UTC(2026, 11, 22, 1))
    const v2 = await bootV2({ db, clock, modules })
    db.query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run() // AD-35
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const rt = getLinesRuntime(v2.kernel)
    const hono = new Hono()
    v2.router.mount(hono)
    const http = async (method: string, path: string, body?: unknown) => {
        const res = await hono.request(`/api/v2${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } })
        return { status: res.status, body: (await res.json()) as any }
    }
    /** Fake sessions report to the presence tracker like the socket layer does. */
    const online = async (id: string) => rt.sessionOnline(id)
    const actor = (sessionId: string) => rt.scheduler.actorForSession(sessionId) as Actor
    const turn = async (sessionId: string, during?: () => Promise<void>) => {
        const r = runner.lastRound(sessionId)
        await rt.roundAck(sessionId, r.roundId, r.bindingVersion, 'running')
        if (during) await during()
        runner.session(sessionId).presence = 'idle'
        await rt.roundReady({ sessionId, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'm' })
        await rt.scheduler.drain()
    }
    return { v2, db, clock, runner, rt, http, online, actor, turn }
}

describe('lines module', () => {
    test('installs: every owned route and tool has a handler', async () => {
        const { v2 } = await app()
        const routes = ['compose', 'uploadAttachment', 'itemList', 'itemGet', 'lineUpdate', 'conversation', 'scheduleList', 'schedulePatch', 'scheduleRunNow']
        for (const r of routes) expect(v2.router.unhandled()).not.toContain(r)
        for (const t of ['whoami', 'line_open', 'line_update', 'line_deliver', 'send']) expect(v2.mcp.unhandled()).not.toContain(t)
        expect([...v2.ticks.keys()]).toEqual(['lines', 'sleep', 'schedules'])
    })

    test('MCP: line_open a clone, deliver, the parent gets it; whoami; send ask/result between employees', async () => {
        const t = await app()
        const a = t.runner.add()
        const b = t.runner.add()
        // The presence tracker is the liveness of the module runtime: sessions must report online.
        t.runner.presence = (id: string) => t.rt.presence.presence(id)
        await t.online(a.id)
        await t.online(b.id)
        await t.rt.usages.ensureEmployeeMain('A', a.id, 'Alice')
        await t.rt.usages.ensureEmployeeMain('B', b.id, 'Bob')

        const who = await t.v2.mcp.call('whoami', t.actor(a.id), {})
        expect(who.status).toBe(200)
        expect((who.body as any).kind).toBe('main')

        const opened = await t.v2.mcp.call('line_open', t.actor(a.id), { kind: 'clone', title: 'count', brief: 'Count files', request_id: 'o1' })
        expect(opened.status).toBe(200)
        const lineId = (opened.body as any).line_id as string
        // The spawn runs in the background.
        await t.rt.scheduler.drain()
        const cs = t.rt.scheduler.line(lineId)!.current_session_id!
        await t.online(cs)
        expect(t.runner.lastRound(cs).items[0]!.text).toBe('Count files')
        await t.turn(cs, async () => {
            const d = await t.v2.mcp.call('line_deliver', t.actor(cs), { text: '42', request_id: 'd1' })
            expect(d.status).toBe(200)
            expect((d.body as any).to).toBe(`line/${t.rt.usages.resolve({ kind: 'user' }, 'employee/A')}`)
        })
        expect(t.runner.lastRound(a.id).items[0]!.text).toBe('42')

        const ask = await t.v2.mcp.call('send', t.actor(a.id), { to: 'employee/B', kind: 'ask', text: 'port?', request_id: 'q1' })
        expect(ask.status).toBe(200)
        const thread = (ask.body as any).thread as string
        const wrong = await t.v2.mcp.call('send', t.actor(cs), { to: 'parent', kind: 'result', thread, text: 'x', request_id: 'r0' })
        expect(wrong.status).toBe(403) // only the asked line answers (G-R10)
        await t.turn(b.id, async () => {
            const ans = await t.v2.mcp.call('send', t.actor(b.id), { to: 'parent', kind: 'result', thread, text: '3006', request_id: 'r1' })
            expect(ans.status).toBe(200)
        })
        await t.turn(a.id)
        expect(t.runner.lastRound(a.id).items[0]!.text).toBe('3006')

        const bad = await t.v2.mcp.call('line_open', t.actor(a.id), { kind: 'subtask', title: 'x', brief: 'y', request_id: 'o2' })
        expect(bad.status).toBe(403)
        const note = await t.v2.mcp.call('send', t.actor(a.id), { to: 'user', text: 'done for today', request_id: 'u1' })
        expect(note.status).toBe(200)
        expect(t.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM inbox_items WHERE kind = 'delivery'`).get()!.n).toBe(1)
    })

    test('an ask to 小哈 reaches its main line and comes back; a tell stays a note, and neither becomes the conclusion of the sender', async () => {
        const t = await app()
        t.runner.presence = (id: string) => t.rt.presence.presence(id)
        const a = t.runner.add(), x = t.runner.add()
        for (const s of [a, x]) await t.online(s.id)
        const mine = await t.rt.usages.ensureEmployeeMain('A', a.id, 'Alice')
        const early = await t.v2.mcp.call('send', t.actor(a.id), { to: 'xiaoha', kind: 'ask', text: '在吗', request_id: 'x0' })
        expect(early.status).toBe(404) // nobody is 小哈: refused, not swallowed
        const his = await t.rt.usages.ensureEmployeeMain('X', x.id, '小哈')
        t.db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'X', 'overseer', 1)`).run()

        const ask = await t.v2.mcp.call('send', t.actor(a.id), { to: 'xiaoha', kind: 'ask', text: '你收到那两条没有？', request_id: 'x1' })
        expect(ask.status).toBe(200)
        const { thread, queue_ids } = ask.body as { thread: string; queue_ids: string[] }
        expect(queue_ids).toHaveLength(1)
        expect(t.db.query('SELECT destination_line_id AS dst, kind FROM line_queue WHERE id = ?').get(queue_ids[0]!)).toEqual({ dst: his, kind: 'ask' })
        expect(t.db.query('SELECT count(*) AS n FROM deliveries').get()).toEqual({ n: 0 })
        await t.rt.scheduler.drain()
        await t.turn(x.id, async () => {
            expect((await t.v2.mcp.call('send', t.actor(x.id), { to: 'parent', kind: 'result', thread, text: '没收到', request_id: 'x2' })).status).toBe(200)
        })
        expect(t.runner.lastRound(a.id).items[0]!.text).toBe('没收到')

        const tell = await t.v2.mcp.call('send', t.actor(a.id), { to: 'xiaoha', text: '开工了', request_id: 'x3' })
        expect(tell.body).toMatchObject({ queue_ids: [], line_id: null })
        expect(conclusionOf(t.db, mine)?.text ?? '').not.toContain('开工了')
    })

    test('HTTP: compose a new item, list and get it, pause it, schedules run once per request', async () => {
        const t = await app()
        t.runner.presence = (id: string) => t.rt.presence.presence(id)
        const m = t.runner.add()
        await t.online(m.id)
        const mainLine = await t.rt.usages.ensureEmployeeMain('E', m.id)

        const c = await t.http('POST', '/compose', { text: 'Write the weekly report', to: { kind: 'new_item', employeeId: 'E' }, requestId: 'c1' })
        expect(c.status).toBe(200)
        const again = await t.http('POST', '/compose', { text: 'Write the weekly report', to: { kind: 'new_item', employeeId: 'E' }, requestId: 'c1' })
        expect(again.body.lineId).toBe(c.body.lineId)
        const list = await t.http('GET', '/items?status=active')
        expect(list.status).toBe(200)
        expect(list.body.items.map((i: any) => i.line.id)).toEqual([c.body.lineId])
        const got = await t.http('GET', `/items/${c.body.lineId}`)
        expect(got.status).toBe(200)
        expect(got.body.tree.line.id).toBe(c.body.lineId)
        // .26.8: legacyRef is null for a new item and carries line_specs.legacy_ref for a v1 one
        expect(got.body.item.legacyRef).toBeNull()
        t.db.query("UPDATE line_specs SET legacy_ref = 'v1:session:s1' WHERE line_id = ?").run(c.body.lineId)
        expect((await t.http('GET', `/items/${c.body.lineId}`)).body.item.legacyRef).toBe('v1:session:s1')
        expect((await t.http('GET', '/items?status=active')).body.items[0].legacyRef).toBe('v1:session:s1')

        const p = await t.http('POST', `/lines/${c.body.lineId}/update`, { op: 'pause', requestId: 'p1' })
        expect(p.status).toBe(200)
        expect((await t.http('GET', `/items/${c.body.lineId}`)).body.item.paused).toBe(true)
        const bad = await t.http('POST', `/lines/${c.body.lineId}/update`, { op: 'accept', deliveryId: 'x', requestId: 'a1' })
        expect(bad.status).toBe(409)

        const toMain = await t.http('POST', '/compose', { text: 'hello', to: { kind: 'employee', employeeId: 'E' }, requestId: 'c2' })
        expect(toMain.body.lineId).toBe(mainLine)
        // The user's own words: a user_message event pointing at the line_queue row (sender empty).
        const um = t.db.query<{ data: string }, []>(`SELECT data FROM line_events WHERE type = 'user_message'`).all().map((r) => JSON.parse(r.data).messageId)
        expect(um).toContain(toMain.body.queueIds[0])
        const row = t.db.query<{ sender_line_id: string | null }, [string]>('SELECT sender_line_id FROM line_queue WHERE id = ?').get(toMain.body.queueIds[0])!
        expect(row.sender_line_id).toBeNull()
        // memory.ingest is the memory context's entry for it, written in the same transaction.
        const ing = t.db.query<{ payload: string }, []>(`SELECT payload FROM outbox WHERE topic = 'memory.ingest'`).all().map((r) => JSON.parse(r.payload))
        expect(ing).toContainEqual({ sourceRef: `message:${toMain.body.queueIds[0]}`, lineId: mainLine })
        expect(t.runner.lastRound(m.id).items[0]!.text).toBe('hello')

        const now = t.clock.now()
        t.db.query(`INSERT INTO schedules (id, namespace, name, cron, enabled, mode, prompt, created_at, updated_at) VALUES ('sc1','default','digest','0 9 * * *',0,'isolated','morning digest',?,?)`).run(now, now)
        const run1 = await t.http('POST', '/schedules/sc1/run', { requestId: 'r1' })
        const run2 = await t.http('POST', '/schedules/sc1/run', { requestId: 'r1' })
        expect(run1.status).toBe(200)
        expect(run2.body.lineId).toBe(run1.body.lineId)
        const patched = await t.http('PATCH', '/schedules/sc1', { enabled: true, employeeId: 'E' })
        expect(patched.body.item.enabled).toBe(true)
        expect(patched.body.item.nextRunAt).toBeGreaterThan(now)
        t.clock.set(patched.body.item.nextRunAt)
        await t.v2.tick()
        await t.v2.tick()
        const runs = t.db.query<{ status: string }, []>(`SELECT status FROM schedule_runs ORDER BY created_at`).all()
        expect(runs.map((r) => r.status)).toEqual(['started', 'started'])
        expect((await t.http('GET', '/schedules')).body.items[0].lastRun.status).toBe('started')
    })
})

describe('lines module and the v2 contracts (.2–.11)', () => {
    test('provides kernel.scheduler and kernel.liveness; drill hooks fire before and after commit', async () => {
        const t = await app()
        const fired: string[] = []
        t.v2.kernel.drillHook = (name, phase) => void fired.push(`${name}:${phase}`)
        expect(typeof t.v2.kernel.scheduler.onReady).toBe('function')
        expect(t.v2.kernel.liveness.presence('nobody' as never)).toBe('offline')
        t.runner.presence = (id: string) => t.rt.presence.presence(id)
        const m = t.runner.add()
        await t.online(m.id)
        const port = t.v2.kernel.scheduler as unknown as { open: (a: Actor, i: Record<string, unknown>) => Promise<{ lineId: string }>; drain: () => Promise<void> }
        const opened = await port.open({ kind: 'system', component: 'drill' }, { kind: 'main', requestId: 'm', parentId: null, employeeId: 'E', sessionId: m.id })
        expect(opened.lineId).toBeTruthy()
        const c = await t.v2.mcp.call('line_open', t.actor(m.id), { kind: 'clone', title: 'c', brief: 'go', request_id: 'c1' })
        await port.drain()
        const cs = t.rt.scheduler.line((c.body as any).line_id)!.current_session_id!
        await t.online(cs)
        const r = t.runner.lastRound(cs)
        await t.v2.kernel.scheduler.onRoundAck({ sessionId: cs as never, roundId: r.roundId, bindingVersion: r.bindingVersion, state: 'running' })
        await t.v2.mcp.call('line_deliver', t.actor(cs), { text: 'done', request_id: 'd1' })
        t.runner.session(cs).presence = 'idle'
        await t.v2.kernel.scheduler.onReady({ sessionId: cs as never, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'x', executedTools: false })
        await t.v2.mcp.call('line_update', t.actor(m.id), { op: 'pause', line_id: (c.body as any).line_id, reason: 'r', force: false, request_id: 'p' })
        await t.v2.mcp.call('line_update', t.actor(m.id), { op: 'resume', line_id: (c.body as any).line_id, request_id: 'q' })
        for (const h of ['line.open', 'line_queue.enqueue', 'round.claim', 'round.send', 'round.ack', 'round.complete', 'delivery.write', 'binding.rebind', 'spawn.bind', 'pause.hold', 'pause.release']) {
            expect(fired).toContain(`${h}:before_commit`)
            expect(fired).toContain(`${h}:after_commit`)
        }
    })

    test('how long a session says busy counts from the first time, keep-alives do not begin it anew; idle and offline end it', async () => {
        const t = await app()
        const p = t.rt.presence, from = t.clock.now()
        t.rt.sessionAlive('x', true)
        t.clock.advance(60_000)
        t.rt.sessionAlive('x', true)
        t.rt.sessionBusy('x')
        expect(p.busySince('x')).toBe(from)
        t.rt.sessionAlive('x', false)
        expect(p.busySince('x')).toBeNull()
        t.rt.sessionAlive('x', true)
        expect(p.busySince('x')).toBe(from + 60_000)
        t.rt.sessionOffline('x')
        expect(p.busySince('x')).toBeNull()
    })

    test('handles the outbox topics lines owns', async () => {
        const t = await app()
        t.runner.presence = (id: string) => t.rt.presence.presence(id)
        const m = t.runner.add()
        await t.online(m.id)
        const ml = await t.rt.usages.ensureEmployeeMain('E', m.id)
        const h = t.v2.kernel.outboxHandlers
        for (const topic of ['line.remind', 'line.pause', 'line.close', 'line.revive', 'queue.settle', 'delivery.resend', 'account.rebind', 'inbox.answered', 'lines.spawn', 'lines.abort', 'lines.archive']) {
            expect(h.has(topic)).toBe(true)
        }
        m.presence = 'busy'
        t.rt.presence.set(m.id, 'busy')
        await h.get('line.remind')({ lineId: ml, ruleKey: 'patrol.silent_remind', text: 'still there?' }, { id: 'ob1', attempt: 1 })
        await h.get('line.remind')({ lineId: ml, ruleKey: 'patrol.silent_remind', text: 'still there?' }, { id: 'ob1', attempt: 2 }) // retry: once
        await h.get('inbox.answered')({ inboxItemId: 'ib1', lineId: ml, source: 'x', choice: 'prod', note: null }, { id: 'ob2', attempt: 1 })
        await h.get('inbox.answered')({ inboxItemId: 'ib2', lineId: ml, source: 'memory:m1', choice: 'keep', note: null }, { id: 'ob5', attempt: 1 })
        const rows = t.db.query<{ kind: string; text: string }, [string]>('SELECT kind, text FROM line_queue WHERE destination_line_id = ? ORDER BY created_at').all(ml)
        expect(rows).toEqual([{ kind: 'notice', text: '[Matemind] still there?' }, { kind: 'message', text: '[user] [decision] prod' }])
        await h.get('line.pause')({ lineId: ml, reason: 'flood', by: 'watch.flood' }, { id: 'ob3', attempt: 1 })
        expect(t.rt.scheduler.isPaused(ml)).toBe(true)
        // Not over an answer of the user that nobody has read yet.
        await h.get('line.close')({ lineId: ml, reason: 'test' }, { id: 'ob6', attempt: 1 })
        expect(t.rt.scheduler.line(ml)!.status).not.toBe('closed')
        t.db.query("UPDATE line_queue SET status = 'completed' WHERE destination_line_id = ?").run(ml)
        await h.get('line.close')({ lineId: ml, reason: 'test' }, { id: 'ob4', attempt: 1 })
        expect(t.rt.scheduler.line(ml)!.status).toBe('closed')
    })

    test('schedules do not fire while kernel.flags.schedulesPaused', async () => {
        const t = await app()
        const now = t.clock.now()
        t.db.query(`INSERT INTO schedules (id, namespace, name, cron, enabled, mode, prompt, next_run_at, created_at, updated_at) VALUES ('s1','default','d','* * * * *',1,'isolated','p',?,?,?)`).run(now, now, now)
        t.v2.kernel.flags = { ...t.v2.kernel.flags, schedulesPaused: true }
        await t.v2.tick(now)
        expect(t.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM schedule_runs').get()!.n).toBe(0)
        expect((await t.http('POST', '/schedules/s1/run', { requestId: 'manual' })).status).toBe(409) // not by hand either
        t.v2.kernel.flags = { ...t.v2.kernel.flags, schedulesPaused: false }
        await t.v2.tick(now) // the time that was passed over is not made up
        expect(t.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM schedule_runs').get()!.n).toBe(0)
        await t.v2.tick(now + 60_000)
        expect(t.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM schedule_runs').get()!.n).toBe(1)
    })
})

describe('item and schedule routes (contracts .3 and .6)', () => {
    test('itemCreate opens a draft task with no session; itemAssign hands it to an employee and the session starts', async () => {
        const t = await app()
        t.runner.presence = (id: string) => t.rt.presence.presence(id)
        const m = t.runner.add()
        await t.online(m.id)
        const main = await t.rt.usages.ensureEmployeeMain('E', m.id)

        const created = await t.http('POST', '/items', { title: 'Weekly report', text: 'Collect the numbers', requestId: 'i1' })
        expect(created.status).toBe(200)
        const lineId = created.body.item.line.id
        expect(created.body.item.paused).toBe(true)
        expect(created.body.item.line.status).toBe('opening')
        await t.v2.tick()
        expect(t.runner.spawns).toHaveLength(0) // a draft starts no session

        const assigned = await t.http('POST', `/items/${lineId}/assign`, { employeeId: 'E', note: 'by Friday', requestId: 'a1' })
        expect(assigned.status).toBe(200)
        expect(assigned.body.item.paused).toBe(false)
        expect(assigned.body.item.employeeId).toBe('E')
        await t.rt.scheduler.drain()
        expect(t.runner.spawns).toHaveLength(1)
        const cs = t.rt.scheduler.line(lineId)!.current_session_id!
        await t.online(cs)
        expect(t.runner.lastRound(cs).items.map((i) => i.text)).toEqual(['Collect the numbers', 'by Friday'])

        const ops = await t.http('GET', '/ops/lines?include=active')
        expect(ops.status).toBe(200)
        const roots = ops.body.roots.map((r: any) => r.line.id)
        expect(roots).toContain(main)
        // The handed-over item moved under the employee's main line.
        expect(roots).not.toContain(lineId)
        expect(ops.body.roots.find((r: any) => r.line.id === main).children.map((c: any) => c.line.id)).toContain(lineId)
    })

    test('scheduleCreate is idempotent per request id and starts disabled by default', async () => {
        const t = await app()
        const m = t.runner.add()
        await t.rt.usages.ensureEmployeeMain('E', m.id)
        const a = await t.http('POST', '/schedules', { employeeId: 'E', cron: '0 9 * * *', prompt: 'morning digest', requestId: 's1' })
        const b = await t.http('POST', '/schedules', { employeeId: 'E', cron: '0 9 * * *', prompt: 'morning digest', requestId: 's1' })
        expect(a.status).toBe(200)
        expect(b.body.item.id).toBe(a.body.item.id)
        expect(a.body.item.enabled).toBe(false)
        expect(a.body.item.nextRunAt).toBeNull()
        const bad = await t.http('POST', '/schedules', { employeeId: 'E', cron: 'nope nope', prompt: 'x', requestId: 's2' })
        expect(bad.status).toBe(400)
    })
})

describe('attachments', () => {
    test('upload, read back, and compose names the file for the session', async () => {
        const dir = (await import('node:fs')).mkdtempSync('/tmp/v2-att-')
        process.env.MATEMIND_V2_ATTACHMENTS_DIR = dir
        const t = await app()
        t.runner.presence = (id: string) => t.rt.presence.presence(id)
        const m = t.runner.add()
        await t.online(m.id)
        await t.rt.usages.ensureEmployeeMain('E', m.id)
        const hono = new Hono()
        t.v2.router.mount(hono)
        const form = new FormData()
        form.append('file', new File(['hello world'], 'notes.txt', { type: 'text/plain' }))
        const up = await hono.request('/api/v2/attachments', { method: 'POST', body: form })
        expect(up.status).toBe(200)
        const att = (await up.json()) as any
        expect(att).toMatchObject({ name: 'notes.txt', size: 11 })
        expect(att.mime).toStartWith('text/plain')
        const got = await hono.request(att.url)
        expect(await got.text()).toBe('hello world')
        expect((await hono.request('/api/v2/attachments/att_nope')).status).toBe(404)
        await t.http('POST', '/compose', { text: 'read this', attachmentIds: [att.id], to: { kind: 'employee', employeeId: 'E' }, requestId: 'c' })
        const text = t.runner.lastRound(m.id).items[0]!.text
        expect(text).toContain('notes.txt')
        expect(text).toContain(dir)
        delete process.env.MATEMIND_V2_ATTACHMENTS_DIR
    })
})

describe('AD-36: the lines module runs recover() on its first tick only', () => {
    test('first tick calls recover once, the second does not; a failing recover does not stop the tick', async () => {
        const t = await app()
        let calls = 0
        const real = t.rt.scheduler.recover.bind(t.rt.scheduler)
        t.rt.scheduler.recover = async () => {
            calls++
            await real()
            throw new Error('runner not connected yet')
        }
        let ticked = 0
        const realTick = t.rt.scheduler.tick.bind(t.rt.scheduler)
        t.rt.scheduler.tick = async () => {
            ticked++
            return realTick()
        }
        const tick = t.v2.ticks.get('lines')!
        await tick(t.clock.now())
        await tick(t.clock.now())
        expect(calls).toBe(1)
        expect(ticked).toBe(2)
    })
})

// 12-25: the fault of a failed start did not fit its schema, and the whole inbox answered 500.
test('a line that could not start three times leaves a readable fault: /inbox answers 200 and shows it', async () => {
    const t = await app([linesModule, inboxModule])
    const main = t.runner.add()
    await t.rt.usages.ensureEmployeeMain('E', main.id)
    t.runner.failSpawns = 3
    const c = await t.rt.usages.spawnClone(t.actor(main.id), { requestId: 'c', task: 'job' })
    for (const wait of [1, 5, 10]) {
        await t.rt.scheduler.tick()
        t.clock.advance(wait * 60_000)
    }
    await t.rt.scheduler.tick()
    expect(t.rt.scheduler.line(c.lineId)!.status).toBe('failed')
    for (const status of ['open', 'all']) {
        const res = await t.http('GET', `/inbox?status=${status}`)
        expect(res.status).toBe(200)
        expect(res.body.items).toMatchObject([{ kind: 'fault', lineId: c.lineId, payload: { ruleKey: 'spawn_failed', target: c.lineId } }])
        expect(res.body.items[0].payload.detail).toContain('连续 3 次没能开工')
    }
})
