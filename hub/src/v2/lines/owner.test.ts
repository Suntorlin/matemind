/**
 * L10 / AD-35: every line has an owner. Root lines: their employee, else the supervisor;
 * no supervisor → refused. Child lines inherit the root's owner. One test per way a line opens.
 */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from './module'
import { FakeRunner } from './testkit'

async function app(opts: { supervisor?: boolean } = {}) {
    const db = new Database(':memory:')
    const v2 = await bootV2({ db, clock: new VirtualClock(Date.UTC(2026, 11, 22, 8)), modules: [linesModule] })
    if (opts.supervisor !== false) db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const rt = getLinesRuntime(v2.kernel)
    const s = rt.scheduler
    await s.ensureEmployeeMainLines([{ id: 'SUP', createdAt: 1 }, { id: 'A', createdAt: 1 }, { id: 'B', createdAt: 1 }])
    const hono = new Hono()
    v2.router.mount(hono)
    const http = async (method: string, path: string, body?: unknown) => {
        const res = await hono.request(`/api/v2${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } })
        return { status: res.status, body: (await res.json()) as any }
    }
    const owner = (lineId: string) => s.store.spec(lineId)!.employee_id
    return { db, v2, runner, rt, s, http, owner }
}

describe('owner of root lines', () => {
    test('itemCreate with an employee: owner is that employee', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: 'fix the report', employeeId: 'A', requestId: 'i1' })
        expect(t.owner(r.body.item.line.id)).toBe('A')
        expect(r.body.item.employeeId).toBe('A')
    })

    test('itemCreate without an employee: owner is the supervisor; still a draft, no session', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: 'buy a domain', requestId: 'i2' })
        const id = r.body.item.line.id
        expect(t.owner(id)).toBe('SUP')
        expect(r.body.item.employeeId).toBe('SUP')
        expect(r.body.item.paused).toBe(true)
        await t.s.tick()
        expect(t.runner.spawns).toHaveLength(0)
    })

    test('compose to=auto and a new_item without an employee go to the supervisor (a clone of its main line), never a session line', async () => {
        const t = await app()
        for (const [to, rid] of [[{ kind: 'auto' }, 'c1'], [{ kind: 'new_item', employeeId: null, title: 'chores' }, 'c2']] as const) {
            const r = await t.http('POST', '/compose', { text: 'renew the certificate', to, requestId: rid })
            if (r.status !== 200) throw new Error(JSON.stringify(r.body))
            const line = t.s.line(r.body.lineId)!
            expect(line.kind).toBe('clone')
            expect(line.parent_id).toBe('line-main-SUP')
            expect(t.owner(line.id)).toBe('SUP')
        }
        expect(t.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM work_lines WHERE kind = 'session'`).get()!.n).toBe(0)
    })

    test('an isolated schedule run: owner is the schedule employee', async () => {
        const t = await app()
        const run = await t.rt.usages.fireSchedule({ scheduleId: 'sc', slotAt: 1, mode: 'isolated', prompt: 'digest', employeeId: 'B' })
        expect(t.owner((run as { lineId: string }).lineId)).toBe('B')
        const noEmployee = await t.rt.usages.fireSchedule({ scheduleId: 'sc', slotAt: 2, mode: 'isolated', prompt: 'digest' })
        expect(t.owner((noEmployee as { lineId: string }).lineId)).toBe('SUP')
    })

    test('no supervisor: a root line nobody owns is refused (no_supervisor, next 先建主管员工)', async () => {
        const t = await app({ supervisor: false })
        const item = await t.http('POST', '/items', { title: 'orphan', requestId: 'i3' })
        expect(item.status).toBe(409)
        expect(item.body.code).toBe('no_supervisor')
        expect(JSON.stringify(item.body)).toContain('先建主管员工')
        const auto = await t.http('POST', '/compose', { text: 'hi', to: { kind: 'auto' }, requestId: 'c9' })
        expect(auto.status).toBe(409)
        expect(auto.body.code).toBe('no_supervisor')
        // A line with an employee still opens.
        expect((await t.http('POST', '/items', { title: 'owned', employeeId: 'A', requestId: 'i4' })).status).toBe(200)
    })
})

describe('owner of child lines: inherited from the root', () => {
    test('clone, ask, tell, subtask and run under A inherit A — also an ask to employee B', async () => {
        const t = await app()
        const mainA = t.runner.add()
        await t.rt.usages.ensureEmployeeMain('A', mainA.id)
        const mainB = t.runner.add()
        await t.rt.usages.ensureEmployeeMain('B', mainB.id)
        const MA = t.s.actorForSession(mainA.id)!
        const clone = await t.rt.usages.spawnClone(MA, { requestId: 'c', task: 'job' })
        await t.s.drain()
        const cs = t.s.line(clone.lineId)!.current_session_id!
        const C = t.s.actorForSession(cs)!
        const ask = await t.rt.usages.ask(C, { requestId: 'a', to: 'employee/B', text: 'which port?' })
        const tell = await t.rt.usages.tell(C, { requestId: 't', to: 'employee/B', text: 'fyi' })
        const sub = await t.s.open(C, { requestId: 's', kind: 'task', brief: 'sub job', message: { text: 'sub job' } } as never)
        // A schedule run under the clone: a child, so the root's owner wins over the schedule's employee.
        const run = (await t.rt.usages.fireSchedule({ scheduleId: 'sc', slotAt: 7, mode: 'isolated', prompt: 'one run', ownerLineId: clone.lineId, employeeId: 'B' })) as { lineId: string }
        for (const id of [clone.lineId, ask.lineId, tell.lineId, sub.lineId, run.lineId]) expect(t.owner(id)).toBe('A')
    })
})

describe('itemAssign changes the owner of the whole tree', () => {
    test('a supervisor item handed to A: the item and its lines are A’s', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: 'move the blog', requestId: 'i5' })
        const id = r.body.item.line.id
        // A child line already hangs under the item (opened by the user while it was a draft).
        const child = await t.s.open({ kind: 'user' }, { requestId: 'k', kind: 'clone', parentId: id, brief: 'part', message: { text: 'part' } } as never)
        expect(t.owner(child.lineId)).toBe('SUP')
        const a = await t.http('POST', `/items/${id}/assign`, { employeeId: 'A', requestId: 'as1' })
        expect(a.status).toBe(200)
        expect(a.body.item.employeeId).toBe('A')
        expect(t.owner(id)).toBe('A')
        expect(t.owner(child.lineId)).toBe('A')
    })

    test('ItemSummary.employeeId is never empty: an old line without an owner shows the supervisor', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: 'old one', requestId: 'i6' })
        t.db.query('UPDATE line_specs SET employee_id = NULL WHERE line_id = ?').run(r.body.item.line.id)
        const got = await t.http('GET', `/items/${r.body.item.line.id}`)
        expect(got.body.item.employeeId).toBe('SUP')
        const list = await t.http('GET', '/items?include=all')
        expect(list.body.items.every((i: { employeeId: string | null }) => !!i.employeeId)).toBe(true)
    })
})

describe('pauseReason in item views (the web shows why a line is paused)', () => {
    test('draft item → draft; user pause → user; a child shows its ancestor’s reason; resumed → null', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: 'later', requestId: 'p1' })
        const id = r.body.item.line.id
        expect(r.body.item.pauseReason).toBe('draft')
        const assigned = await t.http('POST', `/items/${id}/assign`, { employeeId: 'A', requestId: 'p2' })
        expect(assigned.body.item.pauseReason).toBeNull()
        const child = await t.s.open({ kind: 'user' }, { requestId: 'k', kind: 'clone', parentId: id, brief: 'part', message: { text: 'part' } } as never)
        await t.http('POST', `/lines/${id}/update`, { op: 'pause', reason: 'user', requestId: 'p3' })
        const got = await t.http('GET', `/items/${id}`)
        expect(got.body.item.pauseReason).toBe('user')
        expect(got.body.tree.pauseReason).toBe('user')
        expect(got.body.tree.children.find((c: { line: { id: string } }) => c.line.id === child.lineId).pauseReason).toBe('user')
        // A newer trial hold on the same line wins.
        ;(t.v2.kernel.clock as unknown as { advance(ms: number): void }).advance(1000)
        await t.s.update({ kind: 'user' }, { requestId: 'p4', lineId: id, action: 'pause', reason: 'trial' })
        expect((await t.http('GET', `/items/${id}`)).body.item.pauseReason).toBe('trial')
        const list = await t.http('GET', '/items?include=all')
        expect(list.body.items.find((i: { line: { id: string } }) => i.line.id === id).pauseReason).toBe('trial')
    })
})

describe('scheduleList lastRun.note', () => {
    test('a skipped run shows why; a started run has no note', async () => {
        const t = await app()
        const now = Date.UTC(2026, 11, 22, 8)
        t.db.query(`INSERT INTO schedules (id, namespace, name, cron, enabled, mode, target_line_id, prompt, created_at, updated_at) VALUES ('sm','default','digest','0 9 * * *',0,'main','line-main-A','digest',?,?)`).run(now, now)
        await t.s.update({ kind: 'user' }, { requestId: 'p', lineId: 'line-main-A', action: 'pause', reason: 'user' })
        const skipped = await t.http('POST', '/schedules/sm/run', { requestId: 'r1' })
        expect(skipped.status).not.toBe(200) // the target is paused: the slot is skipped
        const list = await t.http('GET', '/schedules')
        const row = list.body.items.find((i: { id: string }) => i.id === 'sm')
        expect(row.lastRun.status).toBe('skipped')
        expect(row.lastRun.note).toBe('paused')
        t.db.query(`INSERT INTO schedules (id, namespace, name, cron, enabled, mode, employee_id, prompt, created_at, updated_at) VALUES ('si','default','iso','0 9 * * *',0,'isolated','B','run it',?,?)`).run(now, now)
        await t.http('POST', '/schedules/si/run', { requestId: 'r2' })
        const iso = (await t.http('GET', '/schedules')).body.items.find((i: { id: string }) => i.id === 'si')
        expect(iso.lastRun.status).toBe('started')
        expect(iso.lastRun.note).toBeNull()
    })
})

describe('trial freeze: the user cannot start a work line by resuming it (a note)', () => {
    async function frozenApp() {
        const t = await app()
        for (const e of ['SUP', 'A', 'B']) await t.s.update({ kind: 'user' }, { requestId: `t-${e}`, lineId: `line-main-${e}`, action: 'pause', reason: 'trial' })
        return t
    }

    test('root task with a draft hold and a pending user message, instance frozen → resume refused, hold kept, 0 spawns', async () => {
        const t = await frozenApp()
        const r = await t.http('POST', '/items', { title: '首页布局', requestId: 'f1' })
        const id = r.body.item.line.id
        await t.s.post({ kind: 'user' }, { requestId: 'f2', to: [id], kind: 'message', text: 'move the nav to the left', workLineId: id })
        const res = await t.http('POST', `/lines/${id}/update`, { op: 'resume', requestId: 'f3' })
        expect(res.status).toBe(409)
        expect(res.body.code).toBe('paused')
        expect(res.body.message).toContain('试用冻结期')
        await t.s.tick()
        await t.s.drain()
        expect(t.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM spawn_operations').get()!.n).toBe(0)
        const got = await t.http('GET', `/items/${id}`)
        expect(got.body.item.paused).toBe(true)
        expect(got.body.item.pauseReason).toBe('draft')
    })

    test('itemAssign while frozen: the owner changes, a trial hold takes the place of the draft hold, no session; the unfreeze starts it', async () => {
        const t = await frozenApp()
        const r = await t.http('POST', '/items', { title: 'later', requestId: 'g1' })
        const id = r.body.item.line.id
        const a = await t.http('POST', `/items/${id}/assign`, { employeeId: 'A', requestId: 'g2' })
        expect(a.status).toBe(200)
        expect(a.body.item.employeeId).toBe('A')
        expect(a.body.item.paused).toBe(true)
        expect(a.body.item.pauseReason).toBe('trial')
        await t.s.tick()
        await t.s.drain()
        expect(t.runner.spawns).toHaveLength(0)
        const system = { kind: 'system', component: 'unfreeze' } as const
        for (const [n, lineId] of ['line-main-SUP', 'line-main-A', 'line-main-B', id].entries()) await t.s.update(system, { requestId: `go-${n}`, lineId, action: 'resume' })
        await t.s.tick()
        await t.s.drain()
        expect(t.runner.spawns).toHaveLength(1)
    })

    test('itemAssign while frozen to an excepted employee (MATEMIND_TRIAL_FROZEN_EXCEPT): no trial hold, the draft hold goes, it starts; others still get trial', async () => {
        const t = await frozenApp()
        // As on the trial instance: MATEMIND_TRIAL_FROZEN=1 and MATEMIND_TRIAL_FROZEN_EXCEPT=<the tester>.
        Object.assign(t.v2.kernel.flags as object, { trialFrozen: true, trialFrozenExcept: ['A'] })
        // On the trial instance the tester's main line has no trial hold; the others keep theirs.
        await t.s.update({ kind: 'system', component: 'unfreeze' } as const, { requestId: 'free-A', lineId: 'line-main-A', action: 'resume' })
        const reasons = (id: string) => t.db.query<{ reason: string }, [string]>('SELECT reason FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL').all(id).map((h) => h.reason)
        const forA = (await t.http('POST', '/items', { title: 'for the tester', requestId: 'x1' })).body.item.line.id
        const forB = (await t.http('POST', '/items', { title: 'for B', requestId: 'x2' })).body.item.line.id
        expect((await t.http('POST', `/items/${forA}/assign`, { employeeId: 'A', requestId: 'x3' })).status).toBe(200)
        expect((await t.http('POST', `/items/${forB}/assign`, { employeeId: 'B', requestId: 'x4' })).status).toBe(200)
        expect(reasons(forA)).toEqual([])
        expect(reasons(forB)).toEqual(['trial'])
        await t.s.tick()
        await t.s.drain()
        expect(t.runner.spawns).toHaveLength(1)
        expect(t.db.query<{ line_id: string }, []>('SELECT line_id FROM spawn_operations').all().map((r) => r.line_id)).toEqual([forA])
    })

    test('work moved from v1, handed over while frozen and taken back: only written down again, and the unfreeze does not start it', async () => {
        const t = await frozenApp()
        const id = (await t.http('POST', '/items', { title: 'old work', requestId: 'k1' })).body.item.line.id
        t.db.query("UPDATE line_pause_holds SET reason = 'migrated' WHERE line_id = ? AND reason = 'draft'").run(id)
        const reasons = () => t.db.query<{ reason: string }, [string]>('SELECT reason FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL').all(id).map((h) => h.reason)
        await t.http('POST', `/items/${id}/assign`, { employeeId: 'A', requestId: 'k2' })
        expect(reasons()).toEqual(['trial'])
        await t.http('POST', `/lines/${id}/update`, { op: 'pause', reason: 'migrated', requestId: 'k3' })
        expect(reasons()).toEqual(['migrated'])
        expect(t.runner.spawns).toHaveLength(0)
    })

    test('the first words of a thing: not said twice while it is only written down, and shown once it is handed out', async () => {
        const t = await frozenApp(), words = async (id: string) => ((await t.http('GET', `/lines/${id}/messages`)).body.items as { text: string }[]).map((m) => m.text)
        const id = (await t.http('POST', '/items', { title: '尾巴改短', text: '尾巴改短', requestId: 'w1' })).body.item.line.id
        expect(await words(id)).toEqual([])
        await t.http('POST', `/items/${id}/assign`, { employeeId: 'A', requestId: 'w2' })
        expect(await words(id)).toEqual(['尾巴改短'])
        expect((await t.http('GET', `/lines/${id}/messages`)).body.items[0]).toMatchObject({ waiting: true, job: true })
    })

    test('itemAssign, not frozen: an item moved from v1 (migrated hold) is handed over and its hold released', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: 'from v1', requestId: 'm1' })
        const id = r.body.item.line.id
        t.db.query("UPDATE line_pause_holds SET reason = 'migrated' WHERE line_id = ? AND reason = 'draft'").run(id)
        expect((await t.http('GET', `/items/${id}`)).body.item.pauseReason).toBe('migrated')
        const a = await t.http('POST', `/items/${id}/assign`, { employeeId: 'A', requestId: 'm2' })
        expect(a.status).toBe(200)
        expect(a.body.item.employeeId).toBe('A')
        expect(a.body.item.paused).toBe(false)
    })

    test('a main held only by a manual pause (the tester) does not break the freeze; with no trial hold left it is not frozen', async () => {
        const t = await app()
        for (const e of ['SUP', 'A']) await t.s.update({ kind: 'user' }, { requestId: `t-${e}`, lineId: `line-main-${e}`, action: 'pause', reason: 'trial' })
        await t.s.update({ kind: 'user' }, { requestId: 'm-B', lineId: 'line-main-B', action: 'pause', reason: 'manual' })
        expect(t.s.instanceFrozen()).toBe(true)
        const r = await t.http('POST', '/items', { title: '首页布局', requestId: 'm1' })
        const res = await t.http('POST', `/lines/${r.body.item.line.id}/update`, { op: 'resume', requestId: 'm2' })
        expect(res.status).toBe(409)
        for (const e of ['SUP', 'A']) await t.s.update({ kind: 'user' }, { requestId: `u-${e}`, lineId: `line-main-${e}`, action: 'resume' })
        expect(t.s.instanceFrozen()).toBe(false)
    })

    test('MATEMIND_TRIAL_FROZEN: the tester main has only a manual hold, no trial hold anywhere → 继续 and 交给员工 start no session', async () => {
        const t = await app()
        await t.s.update({ kind: 'user' }, { requestId: 'm-B', lineId: 'line-main-B', action: 'pause', reason: 'manual' })
        expect(t.s.instanceFrozen()).toBe(false)
        t.v2.kernel.flags.trialFrozen = true
        expect(t.s.instanceFrozen()).toBe(true)
        const r = await t.http('POST', '/items', { title: '首页布局', requestId: 'z1' })
        const id = r.body.item.line.id
        await t.s.post({ kind: 'user' }, { requestId: 'z2', to: [id], kind: 'message', text: 'move the nav', workLineId: id })
        const res = await t.http('POST', `/lines/${id}/update`, { op: 'resume', requestId: 'z3' })
        expect(res.status).toBe(409)
        expect(res.body.message).toContain('试用冻结期')
        const a = await t.http('POST', `/items/${id}/assign`, { employeeId: 'A', requestId: 'z4' })
        expect(a.status).toBe(200)
        expect(a.body.item.paused).toBe(true)
        await t.s.tick()
        await t.s.drain()
        expect(t.runner.spawns).toHaveLength(0)
        expect(t.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM spawn_operations').get()!.n).toBe(0)
        // Under the flag a resident line is held too (only the drill executor passes).
        await expect(t.s.update({ kind: 'user' }, { requestId: 'rB', lineId: 'line-main-B', action: 'resume' })).rejects.toThrow('试用冻结期')
        expect(t.s.isPaused('line-main-B')).toBe(true)
        expect(t.s.instanceFrozen()).toBe(true)
    })

    test('not frozen: resume works as before', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: 'go', employeeId: 'A', requestId: 'h1' })
        const res = await t.http('POST', `/lines/${r.body.item.line.id}/update`, { op: 'resume', requestId: 'h2' })
        expect(res.status).toBe(200)
        expect((await t.http('GET', `/items/${r.body.item.line.id}`)).body.item.paused).toBe(false)
    })
})

describe('trial freeze is enforced in scheduler.update, for every caller but the system', () => {
    test('a session (MCP line_update) cannot resume its paused clone while frozen; the until_at expiry still resumes', async () => {
        const t = await app()
        const mainA = t.runner.add()
        await t.rt.usages.ensureEmployeeMain('A', mainA.id)
        const MA = t.s.actorForSession(mainA.id)!
        const clone = await t.rt.usages.spawnClone(MA, { requestId: 'c', task: 'job' })
        await t.s.drain()
        await t.s.update(MA, { requestId: 'p', lineId: clone.lineId, action: 'pause', reason: 'user' })
        // Freeze: every other main line is trial-held (A's main is the caller; SUP and B are held).
        for (const e of ['SUP', 'B']) await t.s.update({ kind: 'user' }, { requestId: `t-${e}`, lineId: `line-main-${e}`, action: 'pause', reason: 'trial' })
        await t.s.update({ kind: 'user' }, { requestId: 't-A', lineId: 'line-main-A', action: 'pause', reason: 'trial' })
        // Through the MCP tool, as the employee's session would.
        const viaMcp = await t.v2.mcp.call('line_update', MA, { line_id: clone.lineId, op: 'resume', request_id: 'r1' }).catch((e: unknown) => e)
        expect(viaMcp).toMatchObject({ status: 409, body: { code: 'paused', message: '试用冻结期，确认放开前不起会话' } })
        await expect(t.s.update(MA, { requestId: 'r2', lineId: clone.lineId, action: 'resume' })).rejects.toMatchObject({ code: 'paused' })
        expect(t.s.isPaused(clone.lineId)).toBe(true)
        // The system's own resume (a hold whose until passed) is not blocked.
        const hold = t.s.store.activeHoldsOn([clone.lineId])[0]!
        await t.s.update({ kind: 'system', component: 'lines' }, { requestId: 'until', lineId: clone.lineId, action: 'resume', holdId: hold.id })
        expect(t.s.store.activeHoldsOn([clone.lineId])).toHaveLength(0)
    })
})

describe('trial freeze lets resident lines (main, key) be resumed: the unfreeze goes line by line', () => {
    test('while other mains are still held, a trial-held key line resumes; a work line does not', async () => {
        const t = await app()
        const key = await t.s.open({ kind: 'user' }, { requestId: 'k', kind: 'key', upstream: 'user', employeeId: 'A', slotKey: 'key:ops', pauseReason: 'trial' } as never)
        for (const e of ['SUP', 'A', 'B']) await t.s.update({ kind: 'user' }, { requestId: `t-${e}`, lineId: `line-main-${e}`, action: 'pause', reason: 'trial' })
        await t.s.update({ kind: 'user' }, { requestId: 'rk', lineId: key.lineId, action: 'resume' })
        expect(t.s.isPaused(key.lineId)).toBe(false)
        // Still frozen (all mains held): a work line is refused.
        const item = await t.http('POST', '/items', { title: 'still frozen', requestId: 'i' })
        const res = await t.http('POST', `/lines/${item.body.item.line.id}/update`, { op: 'resume', requestId: 'ri' })
        expect(res.status).toBe(409)
        // A main line resumes too; once one main runs free the instance is no longer frozen.
        await t.s.update({ kind: 'user' }, { requestId: 'rm', lineId: 'line-main-A', action: 'resume' })
        expect(t.s.isPaused('line-main-A')).toBe(false)
        expect(t.s.instanceFrozen()).toBe(false)
    })
})

describe('lineUpdate op=resolve (S9)', () => {
    async function uncertainItem() {
        const t = await app()
        const mainA = t.runner.add()
        await t.rt.usages.ensureEmployeeMain('A', mainA.id)
        const MA = t.s.actorForSession(mainA.id)!
        await t.rt.sessionOnline(mainA.id)
        const clone = await t.rt.usages.spawnClone(MA, { requestId: 'c', task: 'job' })
        await t.s.drain()
        const cs = t.s.line(clone.lineId)!.current_session_id!
        await t.rt.sessionOnline(cs) // the socket layer reports it
        await t.s.drain()
        const r0 = t.runner.lastRound(cs)
        await t.rt.roundAck(cs, r0.roundId, r0.bindingVersion, 'running')
        t.runner.session(cs).presence = 'idle'
        await t.rt.roundReady({ sessionId: cs, roundId: r0.roundId, bindingVersion: r0.bindingVersion, outcome: 'success', turnMessageId: 'm' })
        await t.s.post(MA, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'maybe done', workLineId: clone.lineId })
        await t.s.drain()
        const q = t.db.query<{ id: string }, []>(`SELECT id FROM line_queue WHERE text = 'maybe done'`).get()!
        expect(await t.s.settleQueueItem(q.id)).toBe('uncertain')
        return { t, clone, cs, q, MA }
    }
    const status = (t: Awaited<ReturnType<typeof app>>, id: string) => t.db.query<{ status: string }, [string]>('SELECT status FROM line_queue WHERE id = ?').get(id)!.status
    const got = (t: Awaited<ReturnType<typeof app>>, cs: string) => t.runner.session(cs).rounds.filter((r) => r.items.some((i) => i.text === 'maybe done')).length

    test('done → completed; a second identical request is fine; a queue item of another line → 404', async () => {
        const { t, clone, q } = await uncertainItem()
        const res = await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'done', requestId: 'r1' })
        expect(res.status).toBe(200)
        expect(status(t, q.id)).toBe('completed')
        expect((await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'done', requestId: 'r1' })).status).toBe(200)
        expect((await t.http('POST', `/lines/line-main-A/update`, { op: 'resolve', queueId: q.id, decision: 'done', requestId: 'r2' })).status).toBe(404)
    })

    test('drop → canceled; never injected again', async () => {
        const { t, clone, cs, q } = await uncertainItem()
        const before = got(t, cs)
        const res = await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'drop', requestId: 'd' })
        expect(res.status).toBe(200)
        expect(status(t, q.id)).toBe('canceled')
        await t.s.tick()
        await t.s.drain()
        expect(got(t, cs)).toBe(before)
    })

    test('T5: a repeated requestId is not run again; another decision under it is idempotency_conflict', async () => {
        const { t, clone, cs, q } = await uncertainItem()
        const before = got(t, cs)
        expect((await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'retry', requestId: 'rr' })).status).toBe(200)
        await t.s.drain()
        expect(got(t, cs)).toBe(before + 1)
        // It ends uncertain again; the same request comes once more (a client retry): nothing runs.
        t.db.query(`UPDATE line_queue SET status = 'uncertain', round_id = NULL WHERE id = ?`).run(q.id)
        expect((await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'retry', requestId: 'rr' })).status).toBe(200)
        await t.s.drain()
        expect(status(t, q.id)).toBe('uncertain')
        expect(got(t, cs)).toBe(before + 1)
        const clash = await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'drop', requestId: 'rr' })
        expect(clash.status).toBe(409)
        expect(clash.body.code).toBe('idempotency_conflict')
    })

    test('T5: an item that is not uncertain is refused with invalid_transition', async () => {
        const { t, clone, q } = await uncertainItem()
        t.db.query(`UPDATE line_queue SET status = 'completed' WHERE id = ?`).run(q.id)
        const res = await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'retry', requestId: 'x' })
        expect(res.status).not.toBe(200)
        expect(res.body.code).toBe('invalid_transition')
        expect(status(t, q.id)).toBe('completed')
    })

    test('retry while the line is paused: pending, not injected until the resume', async () => {
        const { t, clone, cs, q } = await uncertainItem()
        const before = got(t, cs)
        await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'pause', reason: 'user', requestId: 'p' })
        await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'retry', requestId: 'r' })
        await t.s.tick()
        await t.s.drain()
        expect(status(t, q.id)).toBe('pending')
        expect(got(t, cs)).toBe(before)
        await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resume', requestId: 'u' })
        await t.s.drain()
        expect(got(t, cs)).toBe(before + 1)
    })

    test('retry while the instance is frozen and the line has no session: no session is started for it', async () => {
        const { t, clone, cs, q } = await uncertainItem()
        t.runner.session(cs).presence = 'offline'
        t.rt.sessionEnded(cs)
        ;(t.v2.kernel.clock as unknown as { advance(ms: number): void }).advance(31_000)
        await t.s.tick() // the session is let go
        t.v2.kernel.flags.trialFrozen = true
        const spawnsBefore = t.runner.spawns.length
        await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'resolve', queueId: q.id, decision: 'retry', requestId: 'r' })
        for (let i = 0; i < 3; i++) {
            ;(t.v2.kernel.clock as unknown as { advance(ms: number): void }).advance(10 * 60_000)
            await t.s.tick()
            await t.s.drain()
        }
        expect(status(t, q.id)).toBe('pending')
        expect(t.runner.spawns.length).toBe(spawnsBefore)
    })
})

describe('T9: itemAssign moves owner, parent, placement and the draft hold together', () => {
    const place = (t: Awaited<ReturnType<typeof app>>, lineId: string) => JSON.parse(t.s.store.spec(lineId)!.placement)
    async function withPlaces() {
        const t = await app()
        t.db.query(`UPDATE line_specs SET placement = ? WHERE line_id = 'line-main-A'`).run(JSON.stringify({ agent: 'claude', machineId: 'mac-a', directory: '/a', worktree: false }))
        t.db.query(`UPDATE line_specs SET placement = ? WHERE line_id = 'line-main-B'`).run(JSON.stringify({ agent: 'codex', machineId: 'mac-b', directory: '/b', worktree: false }))
        return t
    }

    test('a draft with no employee: under the new main line, its placement, draft released — one command', async () => {
        const t = await withPlaces()
        const id = (await t.http('POST', '/items', { title: 'tidy the menu', requestId: 'i' })).body.item.line.id
        const res = await t.http('POST', `/items/${id}/assign`, { employeeId: 'B', requestId: 'a' })
        expect(res.status).toBe(200)
        const l = t.s.line(id)!
        expect(l.parent_id).toBe('line-main-B')
        expect(l.root_id).toBe(t.s.line('line-main-B')!.root_id)
        expect(l.depth).toBe(t.s.line('line-main-B')!.depth + 1)
        expect(place(t, id)).toMatchObject({ machineId: 'mac-b', directory: '/b', agent: 'codex' })
        expect(t.owner(id)).toBe('B')
        expect(t.s.isPaused(id)).toBe(false)
    })

    test('a draft under employee A moves to B: parent and inherited placement follow', async () => {
        const t = await withPlaces()
        const id = (await t.http('POST', '/items', { title: 'fix the chart', employeeId: 'A', requestId: 'i' })).body.item.line.id
        expect(t.s.line(id)!.parent_id).toBe('line-main-A')
        expect(place(t, id)).toMatchObject({ machineId: 'mac-a' })
        await t.http('POST', `/items/${id}/assign`, { employeeId: 'B', requestId: 'a' })
        expect(t.s.line(id)!.parent_id).toBe('line-main-B')
        expect(place(t, id)).toMatchObject({ machineId: 'mac-b', directory: '/b', agent: 'codex' })
        expect(t.owner(id)).toBe('B')
    })

    test('an item with a session goes by a handoff: the old session is let go, a new one starts under the new placement', async () => {
        const t = await app()
        t.v2.kernel.executors.register('codex', t.runner)
        t.db.query(`UPDATE line_specs SET placement = ? WHERE line_id = 'line-main-B'`).run(JSON.stringify({ agent: 'codex', machineId: 'mac-b', directory: '/b', worktree: false }))
        const id = (await t.http('POST', '/items', { title: 'ship it', employeeId: 'A', start: true, requestId: 'i' })).body.item.line.id
        await t.s.drain()
        const old = t.s.line(id)!.current_session_id!
        expect(old).toBeTruthy()
        expect((await t.http('POST', `/items/${id}/assign`, { employeeId: 'B', requestId: 'a' })).status).toBe(200)
        await t.s.drain()
        expect(t.runner.session(old).archived).toBe(true)
        const now = t.s.line(id)!.current_session_id
        expect(now).toBeTruthy()
        expect(now).not.toBe(old)
        expect(t.runner.spawns.at(-1)!.placement).toMatchObject({ machineId: 'mac-b', agent: 'codex' })
        expect(t.s.line(id)!.parent_id).toBe('line-main-B')
    })
})

describe('T10: work the user handed over delivers to the inbox, not to the employee main line', () => {
    test('an item under employee A: its delivery goes to the inbox; main-A gets no result in its queue', async () => {
        const t = await app()
        const puts: { kind: string; lineId: string }[] = []
        const orig = t.v2.kernel.inbox.put.bind(t.v2.kernel.inbox)
        t.v2.kernel.inbox.put = ((x: { kind: string; lineId: string }) => {
            puts.push({ kind: x.kind, lineId: x.lineId })
            return orig(x as never)
        }) as never
        const id = (await t.http('POST', '/items', { title: 'write the summary', employeeId: 'A', start: true, requestId: 'i' })).body.item.line.id
        await t.s.drain()
        expect(t.s.line(id)!.parent_id).toBe('line-main-A')
        const cs = t.s.line(id)!.current_session_id!
        await t.rt.sessionOnline(cs)
        await t.s.deliver(t.s.actorForSession(cs)!, { requestId: 'd', text: 'summary done' })
        const d = t.db.query<{ to_line_id: string | null }, [string]>('SELECT to_line_id FROM deliveries WHERE line_id = ?').get(id)!
        expect(d.to_line_id).toBeNull()
        expect(puts.some((p) => p.kind === 'delivery' && p.lineId === id)).toBe(true)
        expect(t.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM line_queue WHERE destination_line_id = 'line-main-A' AND kind = 'result'`).get()!.n).toBe(0)
    })
})

describe('scheduleCreate without a timezone', () => {
    test("the employee's timezone; without one, Asia/Shanghai; a given one wins", async () => {
        const t = await app()
        t.db.query('CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, directory TEXT NOT NULL, model TEXT, timezone TEXT NOT NULL)').run()
        t.db.query(`INSERT INTO employees (id, namespace, directory, model, timezone) VALUES ('A', 'default', '', NULL, 'Asia/Tokyo'), ('B', 'default', '', NULL, '')`).run()
        const make = (employeeId: string, requestId: string, timezone?: string) =>
            t.http('POST', '/schedules', { employeeId, cron: '0 9 * * *', prompt: 'daily', mode: 'isolated', requestId, ...(timezone ? { timezone } : {}) })
        const a = await make('A', 's1')
        expect(a.status).toBe(200)
        expect(a.body.item.timezone).toBe('Asia/Tokyo')
        expect((await make('B', 's2')).body.item.timezone).toBe('Asia/Shanghai')
        expect((await make('A', 's3', 'Europe/Paris')).body.item.timezone).toBe('Europe/Paris')
    })
})
