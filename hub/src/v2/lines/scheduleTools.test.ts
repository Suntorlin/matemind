import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readInstanceFlags, type InstanceFlags } from '../kernel/flags'
import { getLinesRuntime, linesModule } from './module'
import { FakeRunner } from './testkit'

const T0 = Date.UTC(2026, 11, 22, 8)

async function app(flags: Partial<InstanceFlags> = {}) {
    const db = new Database(':memory:')
    const clock = new VirtualClock(T0)
    const v2 = await bootV2({ db, clock, modules: [linesModule], flags: { ...readInstanceFlags({}), ...flags } })
    db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const s = getLinesRuntime(v2.kernel).scheduler
    await s.ensureEmployeeMainLines([{ id: 'SUP', createdAt: 1 }, { id: 'A', createdAt: 1 }, { id: 'B', createdAt: 1 }])
    db.query('CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, directory TEXT NOT NULL, model TEXT, timezone TEXT NOT NULL)').run()
    db.query(`INSERT INTO employees (id, namespace, directory, model, timezone) VALUES ('A', 'default', '', NULL, 'Asia/Tokyo'), ('B', 'default', '', NULL, '')`).run()
    const as = (lineId: string) => ({ kind: 'line' as const, lineId: lineId as never, sessionId: `s-${lineId}` as never, bindingVersion: 0 })
    const call = async (tool: string, lineId: string, input: Record<string, unknown>) => (await v2.mcp.call(tool, as(lineId), input)) as { status: number; body: any }
    return { db, clock, v2, runner, s, call }
}

describe('MCP schedule_create / schedule_update (task B)', () => {
    test("owner = the caller's employee; starts off; timezone from the employee; a retry returns the same schedule", async () => {
        const t = await app()
        const a = await t.call('schedule_create', 'line-main-A', { cron: '0 9 * * *', prompt: 'daily digest', request_id: 'r1' })
        expect(a.status).toBe(200)
        expect(a.body).toMatchObject({ ok: true, enabled: false, timezone: 'Asia/Tokyo', next_run_at: null })
        const row = t.db.query('SELECT employee_id, owner_line_id, mode FROM schedules WHERE id = ?').get(a.body.schedule_id)
        expect(row).toEqual({ employee_id: 'A', owner_line_id: 'line-main-A', mode: 'isolated' })
        expect((await t.call('schedule_create', 'line-main-A', { cron: '0 9 * * *', prompt: 'daily digest', request_id: 'r1' })).body.schedule_id).toBe(a.body.schedule_id)
        // The same request id from another line is another schedule.
        const b = await t.call('schedule_create', 'line-main-B', { cron: '0 9 * * *', prompt: 'daily digest', request_id: 'r1' })
        expect(b.body.schedule_id).not.toBe(a.body.schedule_id)
        expect(b.body.timezone).toBe('Asia/Shanghai')
        expect((await t.call('schedule_create', 'line-main-A', { cron: '0 9 * * *', prompt: 'x', timezone: 'Mars/Base', request_id: 'r2' })).body.code).toBe('invalid_input')
        const bad = await t.call('schedule_create', 'line-main-A', { cron: 'not a cron', prompt: 'x', request_id: 'r3' })
        expect(bad.body.code).toBe('invalid_input')
        expect(bad.body.message).toContain('"not a cron"')
    })

    test("an employee changes only its own schedules; another employee's answers not_found", async () => {
        const t = await app()
        const id = (await t.call('schedule_create', 'line-main-A', { cron: '0 9 * * *', prompt: 'p', request_id: 'r1' })).body.schedule_id
        const other = await t.call('schedule_update', 'line-main-B', { schedule_id: id, enabled: true, request_id: 'u1' })
        expect(other.status).toBe(404)
        expect(t.db.query('SELECT enabled FROM schedules WHERE id = ?').get(id)).toEqual({ enabled: 0 })
        const own = await t.call('schedule_update', 'line-main-A', { schedule_id: id, enabled: true, cron: '30 9 * * *', request_id: 'u2' })
        expect(own.body).toMatchObject({ ok: true, enabled: true })
        expect(typeof own.body.next_run_at).toBe('number')
        expect(t.db.query('SELECT cron FROM schedules WHERE id = ?').get(id)).toEqual({ cron: '30 9 * * *' })
        // A new cron moves the next run (Asia/Tokyo: 09:30 → 21:00, the same day at T0 = 17:00 Tokyo → next day).
        const moved = await t.call('schedule_update', 'line-main-A', { schedule_id: id, cron: '0 21 * * *', request_id: 'u5' })
        expect(moved.body.next_run_at).toBe(Date.UTC(2026, 11, 22, 12))
        expect(moved.body.next_run_at).not.toBe(own.body.next_run_at)
        const badCron = await t.call('schedule_update', 'line-main-A', { schedule_id: id, cron: '61 * * * *', request_id: 'u6' })
        expect(badCron.body.code).toBe('invalid_input')
        expect(badCron.body.message).toContain('"61 * * * *"')
        expect((await t.call('schedule_update', 'line-main-A', { schedule_id: id, request_id: 'u3' })).body.code).toBe('invalid_input')
        expect((await t.v2.mcp.call('schedule_update', { kind: 'user' }, { schedule_id: id, enabled: false, request_id: 'u4' })).status).toBe(403)
    })

    test('MATEMIND_SCHEDULES_PAUSED: create and turn on work, nothing fires', async () => {
        const t = await app({ schedulesPaused: true })
        const id = (await t.call('schedule_create', 'line-main-A', { cron: '* * * * *', prompt: 'p', enabled: true, request_id: 'r1' })).body.schedule_id
        expect(t.db.query('SELECT enabled FROM schedules WHERE id = ?').get(id)).toEqual({ enabled: 1 })
        for (let i = 0; i < 3; i++) await t.v2.tick(t.clock.advance(120_000))
        expect(t.db.query('SELECT COUNT(*) AS n FROM schedule_runs').get()).toEqual({ n: 0 })
        expect(t.runner.spawns.length).toBe(0)
    })

    test('trial freeze: a schedule turned on by the tool starts no session', async () => {
        const t = await app({ trialFrozen: true })
        await t.call('schedule_create', 'line-main-A', { cron: '* * * * *', prompt: 'p', enabled: true, request_id: 'r1' })
        for (let i = 0; i < 3; i++) await t.v2.tick(t.clock.advance(120_000))
        expect(t.runner.spawns.length).toBe(0)
    })
})
