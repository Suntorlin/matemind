/**
 * R5: the trial freeze is enforced at the one spawn entry (requestSpawnInTx).
 * While frozen only resident lines (main, key) and the drill executor get a session. One test per path.
 */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from './module'
import { FakeRunner } from './testkit'

async function frozen() {
    const db = new Database(':memory:')
    const clock = new VirtualClock(Date.UTC(2026, 11, 22, 10))
    const v2 = await bootV2({ db, clock, modules: [linesModule] })
    db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const rt = getLinesRuntime(v2.kernel)
    const s = rt.scheduler
    await s.ensureEmployeeMainLines([{ id: 'SUP', createdAt: 1 }, { id: 'A', createdAt: 1 }])
    v2.kernel.flags.trialFrozen = true // MATEMIND_TRIAL_FROZEN=1
    const hono = new Hono()
    v2.router.mount(hono)
    const http = async (method: string, path: string, body?: unknown) => {
        const res = await hono.request(`/api/v2${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } })
        return { status: res.status, body: (await res.json()) as any }
    }
    const spawnsFor = (lineId: string) => db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM spawn_operations WHERE line_id = ?').get(lineId)!.n
    const settle = async () => {
        await s.tick()
        await s.drain()
    }
    return { db, clock, v2, runner, rt, s, http, spawnsFor, settle }
}

describe('R5: trial freeze at the spawn entry, path by path', () => {
    test('compose to=auto (a clone of the supervisor main): blocked — a clone is not resident; it starts after the unfreeze', async () => {
        const t = await frozen()
        const r = await t.http('POST', '/compose', { text: 'renew the cert', to: { kind: 'auto' }, requestId: 'c1' })
        expect(r.status).toBe(200)
        await t.settle()
        expect(t.spawnsFor(r.body.lineId)).toBe(0)
        expect(t.s.line(r.body.lineId)!.status).toBe('opening')
        t.v2.kernel.flags.trialFrozen = false
        await t.settle()
        expect(t.spawnsFor(r.body.lineId)).toBe(1)
    })

    test('compose to an employee (its main line): the gate lets a resident line pass; the trial hold on the main keeps it idle', async () => {
        const t = await frozen()
        await t.s.update({ kind: 'system', component: 'deploy' }, { requestId: 'th', lineId: 'line-main-A', action: 'pause', reason: 'trial' })
        await t.http('POST', '/compose', { text: 'hello', to: { kind: 'employee', employeeId: 'A' }, requestId: 'c2' })
        await t.settle()
        expect(t.spawnsFor('line-main-A')).toBe(0)
        // Under MATEMIND_TRIAL_FROZEN the gate stops resident lines too.
        expect(t.s.spawnFrozen(t.s.line('line-main-A')!, {} as never)).toBe(true)
    })

    test('itemCreate with an employee and start=true: blocked — a task is not resident', async () => {
        const t = await frozen()
        const r = await t.http('POST', '/items', { title: 'go now', employeeId: 'A', start: true, requestId: 'i1' })
        expect(r.status).toBe(200)
        await t.settle()
        expect(t.spawnsFor(r.body.item.line.id)).toBe(0)
    })

    test('scheduleRunNow (isolated): blocked — a run line is not resident (and MATEMIND_SCHEDULES_PAUSED refuses it before)', async () => {
        const t = await frozen()
        const now = t.clock.now()
        t.db.query(`INSERT INTO schedules (id, namespace, name, cron, enabled, mode, employee_id, prompt, created_at, updated_at) VALUES ('si','default','iso','0 9 * * *',0,'isolated','A','run it',?,?)`).run(now, now)
        const r = await t.http('POST', '/schedules/si/run', { requestId: 'r1' })
        expect(r.status).toBe(200)
        await t.settle()
        expect(t.spawnsFor(r.body.lineId)).toBe(0)
    })

    test('a resident line opening a clone or task (line_open from a main session): blocked — the child is not resident', async () => {
        const t = await frozen()
        const main = t.runner.add()
        await t.rt.usages.ensureEmployeeMain('A', main.id)
        const MA = t.s.actorForSession(main.id)!
        const clone = await t.rt.usages.spawnClone(MA, { requestId: 'k1', task: 'job' })
        const task = await t.s.open(MA, { requestId: 'k2', kind: 'task', brief: 'sub', message: { text: 'sub' } } as never)
        await t.settle()
        expect(t.spawnsFor(clone.lineId)).toBe(0)
        expect(t.spawnsFor(task.lineId)).toBe(0)
    })

    test('a key line (resident) opened while frozen: the gate lets residents pass, but S3 gives it the trial hold, so it stays idle', async () => {
        const t = await frozen()
        const key = await t.s.open({ kind: 'user' }, { requestId: 'kk', kind: 'key', upstream: 'user', employeeId: 'A', slotKey: 'key:ops', message: { text: 'daily ops' } } as never)
        await t.settle()
        expect(t.s.pauseReason(key.lineId)).toBe('trial')
        expect(t.spawnsFor(key.lineId)).toBe(0)
    })

    test('until_at expiry resumes a work line (system): the hold is released, but the gate starts no session', async () => {
        const t = await frozen()
        // A task opened while frozen (no session: gated), then paused for a minute.
        const { lineId: id } = await t.s.open({ kind: 'user' }, { requestId: 'u1', kind: 'task', employeeId: 'A', brief: 'later', message: { text: 'later' } } as never)
        await t.s.update({ kind: 'user' }, { requestId: 'p', lineId: id, action: 'pause', reason: 'user', until: t.clock.now() + 60_000 })
        t.clock.advance(61_000)
        await t.settle() // tick resumes expired holds as the system
        expect(t.s.isPaused(id)).toBe(false)
        expect(t.spawnsFor(id)).toBe(0)
    })

    test('the drill executor is not frozen (drills keep running)', async () => {
        const t = await frozen()
        t.v2.kernel.executors.register('drill', t.runner)
        const run = await t.s.open({ kind: 'system', component: 'drill' } as never, { requestId: 'd', kind: 'run', upstream: 'system', employeeId: 'A', brief: 'x', placement: { agent: 'drill' }, message: { text: 'go', kind: 'trigger' } } as never)
        await t.settle()
        expect(t.spawnsFor(run.lineId)).toBe(1)
    })
})

describe('S3: no freeze bypass — spawns asked before the freeze, new resident lines, the drill exemption', () => {
    test('a spawn asked for before the freeze does not start when its RPC would run; it starts after the unfreeze', async () => {
        const t = await frozen()
        const main = t.runner.add()
        await t.rt.usages.ensureEmployeeMain('A', main.id)
        const c = await t.rt.usages.spawnClone(t.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' }) // frozen: no op yet
        // The op that was asked for just before the freeze (its RPC had not run yet).
        const now = t.clock.now()
        t.db.query(`INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, session_id, lease_until, created_at, updated_at, error) VALUES ('sp-before', ?, 1, 'default', 'requested', NULL, ?, ?, ?, NULL)`).run(c.lineId, now + 120_000, now, now)
        await t.s.startSpawn('sp-before')
        expect(t.runner.spawns).toHaveLength(0)
        expect(t.db.query<{ status: string }, []>(`SELECT status FROM spawn_operations WHERE id = 'sp-before'`).get()!.status).toBe('abandoned')
        t.v2.kernel.flags.trialFrozen = false
        await t.settle()
        expect(t.runner.spawns.filter((x) => (x.lineId as string) === c.lineId)).toHaveLength(1)
    })

    test('a main line opened while frozen gets the trial hold', async () => {
        const t = await frozen()
        const m = await t.s.open({ kind: 'system', component: 't' } as never, { requestId: 'm', kind: 'main', parentId: null, employeeId: 'NEW', upstream: 'system' } as never)
        expect(t.s.pauseReason(m.lineId)).toBe('trial')
    })

    test('a drill line with no drill executor never falls back to the real one, and is not exempt from the freeze', async () => {
        const t = await frozen()
        t.v2.kernel.flags.trialFrozen = false
        const run = await t.s.open({ kind: 'system', component: 'drill' } as never, { requestId: 'd', kind: 'run', upstream: 'system', employeeId: 'A', brief: 'x', placement: { agent: 'drill' }, message: { text: 'go', kind: 'trigger' } } as never)
        await t.settle()
        expect(t.runner.spawns).toHaveLength(0) // the claude runner was not used
        expect(t.db.query<{ error: string | null }, [string]>('SELECT error FROM spawn_operations WHERE line_id = ? ORDER BY attempt LIMIT 1').get(run.lineId)!.error).toContain('no drill executor')
        t.v2.kernel.flags.trialFrozen = true
        expect(t.s.spawnFrozen(t.s.line(run.lineId)!, { agent: 'drill' } as never)).toBe(true)
    })

    test('a spawn held by a pause is not sent again on resume while the instance is frozen', async () => {
        const t = await frozen()
        t.v2.kernel.flags.trialFrozen = false
        const { lineId } = await t.s.open({ kind: 'user' }, { requestId: 'h', kind: 'task', employeeId: 'A', brief: 'held', pauseReason: 'user', message: { text: 'held' } } as never)
        // The op the pause held (asked before the pause landed).
        const now = t.clock.now()
        t.db.query(`INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, session_id, lease_until, created_at, updated_at, error) VALUES ('sp-held', ?, 1, 'default', 'requested', NULL, ?, ?, ?, NULL)`).run(lineId, now + 120_000, now, now)
        t.v2.kernel.flags.trialFrozen = true
        const hold = t.s.store.activeHoldsOn([lineId])[0]!
        await t.s.update({ kind: 'system', component: 'lines' }, { requestId: 'r', lineId, action: 'resume', holdId: hold.id })
        await t.s.drain()
        expect(t.runner.spawns).toHaveLength(0)
        // Not even sent to the spawn handler: the op still waits for the unfreeze.
        expect(t.db.query<{ status: string }, []>(`SELECT status FROM spawn_operations WHERE id = 'sp-held'`).get()!.status).toBe('requested')
    })
})
