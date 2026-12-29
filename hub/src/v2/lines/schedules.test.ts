/** Schedules the user manages: change every part, delete and take back, what each run came to, and the clocks. */
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { describe, expect, test } from 'bun:test'
import { instantToLocalTime, localTimeToInstant, nextTiming, parseTiming } from '@matemind/protocol/schedules'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readInstanceFlags, type InstanceFlags } from '../kernel/flags'
import { linesModule } from './module'
import { getLinesRuntime } from './runtime'
import { FakeRunner } from './testkit'

const NY = 'America/New_York', TOKYO = 'Asia/Tokyo'
const next = (cron: string, tz: string, after: string) => { const at = nextTiming(cron, tz, Date.parse(after)); return at === null ? null : new Date(at).toISOString() }
/** The next n times, each after the one before. */
const run = (cron: string, tz: string, after: string, n: number) => {
    const out: string[] = []
    for (let at: string | null = after; out.length < n && (at = next(cron, tz, at!)); ) out.push(instantToLocalTime(Date.parse(at), tz))
    return out
}

describe('schedule times where the clocks change', () => {
    test('spring: a time that is left out runs an hour later the same day, once', () => {
        // New York, 2027-03-14: 02:00 → 03:00.
        expect(run('30 2 * * *', NY, '2027-03-13T12:00:00Z', 2)).toEqual(['2027-03-14T03:30', '2027-03-15T02:30'])
        expect(run('30 2,3 * * *', NY, '2027-03-14T05:00:00Z', 2)).toEqual(['2027-03-14T03:30', '2027-03-15T02:30'])
        // Planned from inside the hour that moved.
        expect(next('45 2 * * *', NY, '2027-03-14T07:10:00Z')).toBe('2027-03-14T07:45:00.000Z')
        expect(run('0 9 * * *', NY, '2027-03-13T20:00:00Z', 2)).toEqual(['2027-03-14T09:00', '2027-03-15T09:00'])
    })
    test('autumn: a time that comes twice runs once; every hour follows the real hours', () => {
        // New York, 2026-11-01: 02:00 → 01:00.
        expect(next('30 1 * * *', NY, '2026-11-01T04:00:00Z')).toBe('2026-11-01T05:30:00.000Z')
        expect(next('30 1 * * *', NY, '2026-11-01T05:30:00Z')).toBe('2026-11-02T06:30:00.000Z')
        expect(next('30 1 * * *', NY, '2026-11-01T06:10:00Z')).toBe('2026-11-02T06:30:00.000Z')
        expect(next('15 * * * *', NY, '2026-11-01T05:15:00Z')).toBe('2026-11-01T06:15:00.000Z')
        expect(next('15 * * * *', NY, '2026-11-01T06:15:00Z')).toBe('2026-11-01T07:15:00.000Z')
    })
    test('a change of half an hour (Lord Howe), and places without one', () => {
        // 2026-10-04: 02:00 → 02:30.
        expect(run('15 2 * * *', 'Australia/Lord_Howe', '2026-10-03T00:00:00Z', 2)).toEqual(['2026-10-04T02:45', '2026-10-05T02:15'])
        expect(run('5 9 * * *', TOKYO, '2026-12-22T00:05:00Z', 2)).toEqual(['2026-12-23T09:05', '2026-12-24T09:05'])
    })
    test('the same clock time in two places is two instants', () => {
        expect(next('0 9 * * *', TOKYO, '2026-12-22T01:00:00Z')).toBe('2026-12-23T00:00:00.000Z')
        expect(next('0 9 * * *', 'Asia/Shanghai', '2026-12-22T00:30:00Z')).toBe('2026-12-22T01:00:00.000Z')
    })
    test('one time: a clock time in its timezone, also where the clocks change', () => {
        expect(new Date(localTimeToInstant('2026-12-25T18:00', TOKYO)!).toISOString()).toBe('2026-12-25T09:00:00.000Z')
        expect(new Date(localTimeToInstant('2027-03-14T02:30', NY)!).toISOString()).toBe('2027-03-14T07:30:00.000Z') // left out: 03:30
        expect(new Date(localTimeToInstant('2026-11-01T01:30', NY)!).toISOString()).toBe('2026-11-01T05:30:00.000Z') // twice: the first
        expect(new Date(localTimeToInstant('2027-03-14T05:00', NY)!).toISOString()).toBe('2027-03-14T09:00:00.000Z')
        expect(localTimeToInstant('2026-02-30T09:00', TOKYO)).toBeNull()
        expect(parseTiming('@once 2026-12-25T09:00:00.000Z', TOKYO)).toEqual({ kind: 'once', at: Date.parse('2026-12-25T09:00:00Z') })
        for (const bad of ['@once', '@once soon', '@once 2026-13-01T09:00', '@daily', '61 9 * * *', '0 9 * *', '']) expect(() => parseTiming(bad, TOKYO)).toThrow()
        expect(nextTiming('0 9 31 2 *', TOKYO, 0)).toBeNull()
        expect(nextTiming('@manual', TOKYO, 0)).toBeNull()
        expect(nextTiming('0 9 * * 7', TOKYO, Date.parse('2026-12-22T00:00:00Z'))).toBe(nextTiming('0 9 * * 0', TOKYO, Date.parse('2026-12-22T00:00:00Z')))
    })
})

const START = Date.UTC(2026, 11, 22, 1)
async function app(flags: Partial<InstanceFlags> = {}) {
    const db = new Database(':memory:'), clock = new VirtualClock(START)
    const v2 = await bootV2({ db, clock, modules: [linesModule], flags: { ...readInstanceFlags({}), ...flags } })
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const rt = getLinesRuntime(v2.kernel), hono = new Hono()
    v2.router.mount(hono)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const http = async (method: string, path: string, body?: unknown) => { const r = await hono.request(`/api/v2${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } }); return { status: r.status, body: (await r.json()) as any } }
    const main: Record<string, string> = {}
    for (const e of ['A', 'B']) { const m = runner.add(); await rt.sessionOnline(m.id); main[e] = await rt.usages.ensureEmployeeMain(e, m.id) }
    let n = 0
    const make = async (over: Record<string, unknown> = {}) => (await http('POST', '/schedules', { employeeId: 'A', name: 'digest', cron: '0 9 * * *', timezone: TOKYO, prompt: 'morning digest', enabled: true, requestId: `m${++n}`, ...over })).body.item
    const patch = (id: string, body: unknown) => http('PATCH', `/schedules/${id}`, body)
    const list = async () => (await http('GET', '/schedules')).body.items as { id: string }[]
    const runs = async (id: string) => (await http('GET', `/schedules/${id}/runs`)).body.items
    const row = (id: string) => db.query('SELECT * FROM schedules WHERE id = ?').get(id) as Record<string, unknown>
    const at = (iso: string) => clock.set(Date.parse(iso))
    return { v2, db, clock, rt, http, main, make, patch, list, runs, row, at }
}

describe('change a schedule', () => {
    test('name, words, time, timezone and employee, each alone; the rest stays', async () => {
        const t = await app(), s = await t.make()
        expect((await t.patch(s.id, { name: '晨报' })).body.item).toMatchObject({ name: '晨报', prompt: 'morning digest', cron: '0 9 * * *', employeeId: 'A', enabled: true })
        expect((await t.patch(s.id, { prompt: '第一行\n第二行' })).body.item.prompt).toBe('第一行\n第二行')
        expect((await t.patch(s.id, { cron: '30 10 * * 1' })).body.item.nextRunAt).toBe(Date.parse('2026-12-28T01:30:00Z'))
        expect((await t.patch(s.id, { timezone: NY })).body.item.nextRunAt).toBe(Date.parse('2026-12-28T15:30:00Z'))
        const moved = (await t.patch(s.id, { employeeId: 'B' })).body.item
        expect(moved).toMatchObject({ employeeId: 'B', ownerLineId: t.main.B, name: '晨报', cron: '30 10 * * 1', timezone: NY })
        expect((await t.patch(s.id, { employeeId: 'A' })).body.item.ownerLineId).toBe(t.main.A)
    })
    test('a change of words does not lose a time that is due now', async () => {
        const t = await app(), s = await t.make()
        t.at('2026-12-23T00:00:00Z')
        expect((await t.patch(s.id, { name: 'x' })).body.item.nextRunAt).toBe(s.nextRunAt)
        await t.v2.tick()
        expect(await t.runs(s.id)).toHaveLength(1)
    })
    test('refuses a time it cannot read, a day that never comes, an unknown timezone or employee, and changes nothing', async () => {
        const t = await app(), s = await t.make(), before = t.row(s.id)
        for (const bad of [{ cron: 'nope' }, { cron: '99 9 * * *' }, { cron: '0 9 31 2 *' }, { cron: '@once 2026-02-30T09:00' }, { cron: '@once 2020-01-01T09:00' }, { cron: '@manual' }, { timezone: 'Mars/Base' }, { name: '  ' }, { prompt: '' }, { targetLineId: 'line-x' }]) expect((await t.patch(s.id, bad)).status).toBe(400)
        expect((await t.patch(s.id, { employeeId: 'nobody' })).status).toBe(404)
        expect((await t.patch('sch_none', { name: 'x' })).status).toBe(404)
        expect(t.row(s.id)).toEqual(before)
        expect((await t.http('POST', '/schedules', { employeeId: 'A', cron: '0 9 * * *', timezone: 'Mars/Base', prompt: 'x', requestId: 'z' })).status).toBe(400)
    })
    test('in the main dialogue: the line follows the employee, and a line of its own comes back on 撤回', async () => {
        const t = await app(), s = await t.make({ mode: 'main' })
        t.db.query(`UPDATE line_specs SET employee_id = 'A' WHERE line_id = ?`).run(t.main.A)
        t.db.query(`INSERT INTO work_lines SELECT 'line-key-A', namespace, 'key', NULL, 'line-key-A', 0, upstream, NULL, 'running', 0, expected_delivery, created_at, updated_at, NULL FROM work_lines WHERE id = ?`).run(t.main.A)
        t.db.query(`INSERT INTO line_specs (line_id, namespace, employee_id, title) VALUES ('line-key-A', 'default', 'A', 'growth')`).run()
        t.db.query(`UPDATE schedules SET target_line_id = 'line-key-A' WHERE id = ?`).run(s.id)
        expect((await t.patch(s.id, { employeeId: 'B' })).body.item).toMatchObject({ ownerLineId: t.main.B, targetLineId: t.main.B })
        expect((await t.patch(s.id, { employeeId: 'A', targetLineId: 'line-key-A' })).body.item).toMatchObject({ ownerLineId: t.main.A, targetLineId: 'line-key-A' })
        expect((await t.patch(s.id, { employeeId: 'B', targetLineId: 'line-key-A' })).status).toBe(400)
        expect((await t.patch(s.id, { employeeId: null })).status).toBe(400)
    })
    test('a schedule of nobody takes an employee, and gives it back', async () => {
        const t = await app(), s = await t.make({ enabled: false })
        expect((await t.patch(s.id, { employeeId: null })).body.item).toMatchObject({ employeeId: null, ownerLineId: null })
        expect((await t.patch(s.id, { employeeId: 'B' })).body.item).toMatchObject({ employeeId: 'B', ownerLineId: t.main.B })
    })
    test('without an employee it is not switched on, and one that is on keeps its employee', async () => {
        const t = await app(), s = await t.make({ enabled: false })
        await t.patch(s.id, { employeeId: null })
        const no = await t.patch(s.id, { enabled: true })
        expect([no.status, no.body.code, no.body.next]).toEqual([400, 'invalid_input', '还没指定谁来做，先选一位员工'])
        expect(t.row(s.id)).toMatchObject({ enabled: 0, next_run_at: null })
        // Its other parts can still be changed, and with an employee in the same change it goes on.
        expect((await t.patch(s.id, { name: 'x' })).status).toBe(200)
        expect((await t.patch(s.id, { enabled: true, employeeId: 'A' })).body.item).toMatchObject({ enabled: true, employeeId: 'A' })
        expect((await t.patch(s.id, { employeeId: null })).status).toBe(400)
        // One that was deleted while it was on without an employee comes back off.
        await t.http('DELETE', `/schedules/${s.id}`)
        t.db.query('UPDATE schedules SET employee_id = NULL WHERE id = ?').run(s.id)
        expect((await t.http('POST', `/schedules/${s.id}/restore`)).body.item.enabled).toBe(false)
    })
})

describe('two pages change one schedule', () => {
    test('the second one that began from the old words is refused, and nothing is written; another part is no conflict', async () => {
        const t = await app(), s = await t.make(), was = { prompt: 'morning digest' }
        expect((await t.patch(s.id, { prompt: '乙写的', was })).status).toBe(200)
        const no = await t.patch(s.id, { prompt: '甲写的', was })
        expect([no.status, no.body.code, no.body.next]).toEqual([409, 'conflict', '内容刚在别处改过'])
        expect(t.row(s.id).prompt).toBe('乙写的')
        expect((await t.patch(s.id, { name: '晨报', was: { name: 'digest' } })).status).toBe(200)
        expect((await t.patch(s.id, { prompt: '甲写的', was: { prompt: '乙写的' } })).body.item.prompt).toBe('甲写的')
        // The same change once more (the answer was lost, or both wrote the same).
        expect((await t.patch(s.id, { prompt: '甲写的', was })).status).toBe(200)
        expect((await t.patch(s.id, { prompt: '工具写的' })).status).toBe(200) // without was: as before
    })
    test('time and employee too; a time began from its clock and its timezone', async () => {
        const t = await app(), s = await t.make(), was = { cron: '0 9 * * *', timezone: TOKYO }
        await t.patch(s.id, { timezone: NY, was })
        expect((await t.patch(s.id, { cron: '0 10 * * *', was })).body.next).toBe('时间刚在别处改过')
        expect(t.row(s.id).cron).toBe('0 9 * * *')
        await t.patch(s.id, { employeeId: 'B', was: { employeeId: 'A' } })
        expect((await t.patch(s.id, { employeeId: null, was: { employeeId: 'A' } })).body.next).toBe('做的人刚在别处改过')
    })
})

describe('while the instance runs no schedule', () => {
    const state = async (t: Awaited<ReturnType<typeof app>>) => { const r = (await t.http('GET', '/schedules')).body; return [r.held, r.items.map((i: { held: boolean }) => i.held)] }
    test('the list, a change and a new one say so; after the release they do not', async () => {
        const t = await app({ schedulesPaused: true }), s = await t.make({ enabled: false })
        expect(s.held).toBe(true)
        expect(await state(t)).toEqual([true, [true]])
        expect((await t.patch(s.id, { enabled: true })).body.item).toMatchObject({ enabled: true, held: true })
        t.v2.kernel.flags.schedulesPaused = false
        expect(await state(t)).toEqual([false, [false]])
    })
    test('the trial freeze alone holds them too, but not those of an employee it leaves out', async () => {
        const t = await app({ trialFrozen: true, trialFrozenExcept: ['B'] })
        await t.make({ name: 'a' }); await t.make({ name: 'b', employeeId: 'B' })
        expect(await state(t)).toEqual([true, [true, false]])
        t.v2.kernel.flags.schedulesPaused = true
        expect(await state(t)).toEqual([true, [true, true]])
    })
    test('what it missed while nothing ran is not made up at the release: it goes on with its next time', async () => {
        const t = await app({ schedulesPaused: true }), s = await t.make()
        t.at('2026-12-25T06:00:00Z'); await t.v2.tick()
        expect(await t.runs(s.id)).toHaveLength(0)
        t.v2.kernel.flags.schedulesPaused = false
        await t.v2.tick(); await t.v2.tick()
        expect(await t.runs(s.id)).toHaveLength(0)
        const next = t.db.query<{ next_run_at: number }, [string]>('SELECT next_run_at FROM schedules WHERE id = ?').get(s.id)!.next_run_at
        expect(next).toBeGreaterThan(Date.parse('2026-12-25T06:00:00Z'))
        t.at(new Date(next).toISOString()); await t.v2.tick()
        expect(await t.runs(s.id)).toHaveLength(1)
        // Only the missed times were passed over: it stays on, and the time after this one runs too.
        const after = t.row(s.id)
        expect(after.enabled).toBe(1)
        expect(after.next_run_at as number).toBeGreaterThan(next)
        t.at(new Date(after.next_run_at as number).toISOString()); await t.v2.tick()
        expect(await t.runs(s.id)).toHaveLength(2)
    })
})

describe('one time only', () => {
    test('it runs at its time, once, and switches itself off', async () => {
        const t = await app(), s = await t.make({ cron: '@once 2026-12-22T18:00' })
        expect(s).toMatchObject({ cron: '@once 2026-12-22T09:00:00.000Z', enabled: true, nextRunAt: Date.parse('2026-12-22T09:00:00Z') })
        t.at('2026-12-22T08:59:00Z'); await t.v2.tick()
        expect(await t.runs(s.id)).toHaveLength(0)
        t.at('2026-12-22T09:00:10Z'); await t.v2.tick(); await t.v2.tick()
        expect(await t.runs(s.id)).toMatchObject([{ status: 'running', byHand: false, plannedAt: Date.parse('2026-12-22T09:00:00Z') }])
        expect(t.row(s.id)).toMatchObject({ enabled: 0, next_run_at: null })
    })
    test('one that is over is not made and not switched on; a new time makes it work again', async () => {
        const t = await app()
        expect((await t.http('POST', '/schedules', { employeeId: 'A', cron: '@once 2026-12-22T09:59', timezone: TOKYO, prompt: 'x', requestId: 'o' })).status).toBe(400)
        const s = await t.make({ cron: '@once 2026-12-22T18:00', enabled: false })
        t.at('2026-12-23T00:00:00Z')
        const late = await t.patch(s.id, { enabled: true })
        expect(late.status).toBe(400)
        expect(late.body.next).toContain('已经过了')
        expect((await t.patch(s.id, { cron: '@once 2026-12-24T09:00', enabled: true })).body.item.nextRunAt).toBe(Date.parse('2026-12-24T00:00:00Z'))
        // Another timezone: 09:00 there.
        expect((await t.patch(s.id, { timezone: NY })).body.item.nextRunAt).toBe(Date.parse('2026-12-24T14:00:00Z'))
    })
})

describe('delete and take back', () => {
    test('it is gone from the list and fires no more; its runs and items stay; restore brings all of it back', async () => {
        const t = await app(), s = await t.make()
        t.at('2026-12-23T00:00:00Z'); await t.v2.tick()
        const [done] = await t.runs(s.id)
        expect((await t.http('DELETE', `/schedules/${s.id}`)).body).toEqual({ ok: true })
        expect((await t.http('DELETE', `/schedules/${s.id}`)).status).toBe(200)
        expect(await t.list()).toEqual([])
        t.at('2026-12-24T00:00:00Z'); await t.v2.tick()
        expect(await t.runs(s.id)).toEqual([done])
        expect((await t.http('GET', `/items/${done.lineId}`)).status).toBe(200)
        expect((await t.patch(s.id, { name: 'x' })).status).toBe(404)
        expect((await t.http('POST', `/schedules/${s.id}/run`, { requestId: 'r' })).status).toBe(404)
        const back = (await t.http('POST', `/schedules/${s.id}/restore`)).body.item
        expect(back).toMatchObject({ id: s.id, enabled: true, name: 'digest', nextRunAt: Date.parse('2026-12-25T00:00:00Z') })
        expect(back.lastRun.id).toBe(done.id)
        expect(await t.list()).toHaveLength(1)
        expect((await t.http('DELETE', '/schedules/sch_none')).status).toBe(404)
    })
    test('one time that went by while it was deleted comes back switched off', async () => {
        const t = await app(), s = await t.make({ cron: '@once 2026-12-22T18:00' })
        await t.http('DELETE', `/schedules/${s.id}`)
        t.at('2026-12-23T00:00:00Z'); await t.v2.tick()
        expect((await t.http('POST', `/schedules/${s.id}/restore`)).body.item).toMatchObject({ enabled: false, nextRunAt: null, lastRun: null })
    })
    test('stopped or deleted while the one before it starts: it does not fire', async () => {
        const t = await app(), a = await t.make({ name: 'a' }), b = await t.make({ name: 'b' }), c = await t.make({ name: 'c' })
        const fire = t.rt.usages.fireSchedule.bind(t.rt.usages)
        t.rt.usages.fireSchedule = async (i) => { if (i.scheduleId === a.id) { await t.http('DELETE', `/schedules/${b.id}`); await t.patch(c.id, { enabled: false }) } return fire(i) }
        t.at('2026-12-23T00:00:00Z'); await t.v2.tick()
        expect([(await t.runs(a.id)).length, (await t.runs(b.id)).length, (await t.runs(c.id)).length]).toEqual([1, 0, 0])
    })
    test('a run cut off by a crash before the delete ends as skipped, not as open for ever', async () => {
        const t = await app(), s = await t.make()
        t.db.query(`INSERT INTO schedule_runs (id, schedule_id, slot_at, status, created_at, updated_at) VALUES ('r1', ?, 5, 'claimed', ?, ?)`).run(s.id, START, START)
        await t.http('DELETE', `/schedules/${s.id}`)
        t.clock.set(START + 120_000); await t.v2.tick()
        expect(await t.runs(s.id)).toMatchObject([{ status: 'skipped', note: 'deleted' }])
    })
})

describe('what each run came to', () => {
    test('newest first, by hand or on time, with result, reason, words and report', async () => {
        const t = await app(), s = await t.make({ enabled: false })
        const go = async (r: string) => { t.clock.set(t.clock.now() + 60_000); return (await t.http('POST', `/schedules/${s.id}/run`, { requestId: r })).body.lineId as string }
        const end = (line: string, status: string) => t.db.query('UPDATE work_lines SET status = ? WHERE id = ?').run(status, line)
        const give = (line: string, status: string, text: string, report: string | null) => t.db.query(`INSERT INTO deliveries (id, namespace, line_id, kind, status, text, report_id, created_at) VALUES (?, 'default', ?, 'report', ?, ?, ?, ?)`).run(`d-${line}`, line, status, text, report, t.clock.now() + 5000)
        const l1 = await go('r1'), l2 = await go('r2'), l3 = await go('r3'), l4 = await go('r4')
        give(l1, 'ok', '\n昨天新增 214 人\n细节', 'rep1'); end(l1, 'delivered')
        give(l2, 'failed', '额度用完了', null); end(l2, 'delivered')
        end(l3, 'closed')
        await t.rt.scheduler.update({ kind: 'user' }, { requestId: 'p', lineId: t.main.A!, action: 'pause', reason: 'user' })
        await go('r5')
        const got = await t.runs(s.id)
        expect(got.map((r: { status: string; note: string | null }) => [r.status, r.note])).toEqual([['skipped', 'paused'], ['running', null], ['failed', 'closed'], ['failed', '额度用完了'], ['done', null]])
        expect(got.at(-1)).toMatchObject({ byHand: true, plannedAt: null, lineId: l1, reportId: 'rep1', summary: '昨天新增 214 人' })
        expect(got[1].lineId).toBe(l4)
        // The list tells the newest one, not the largest key of a run by hand.
        expect((await t.http('GET', '/schedules')).body.items[0].lastRun).toMatchObject({ status: 'skipped', note: 'paused' })
        expect((await t.http('GET', `/schedules/${s.id}/runs?limit=2`)).body.items).toHaveLength(2)
        expect((await t.http('GET', '/schedules/none/runs')).status).toBe(404)
    })
    test('a run that is over is written down as over, at the time it ended; one at work is not', async () => {
        const t = await app(), s = await t.make({ enabled: false })
        const go = async (r: string) => { t.clock.set(t.clock.now() + 60_000); return (await t.http('POST', `/schedules/${s.id}/run`, { requestId: r })).body.lineId as string }
        const [ok, bad, shut, works] = [await go('a'), await go('b'), await go('c'), await go('d')], gave = t.clock.now()
        const give = (line: string, status: string) => { t.db.query(`INSERT INTO deliveries (id, namespace, line_id, kind, status, text, created_at) VALUES (?, 'default', ?, 'report', ?, 'x', ?)`).run(`d-${line}`, line, status, gave); t.db.query("UPDATE work_lines SET status = 'delivered' WHERE id = ?").run(line) }
        give(ok, 'ok'); give(bad, 'failed'); t.db.query("UPDATE work_lines SET status = 'closed' WHERE id = ?").run(shut)
        t.clock.set(gave + 40 * 60_000)
        await t.v2.tick()
        const row = (line: string) => t.db.query('SELECT status, note, updated_at AS at FROM schedule_runs WHERE line_id = ?').get(line) as { status: string; note: string | null; at: number }
        expect([ok, bad, shut, works].map((l) => row(l).status)).toEqual(['done', 'failed', 'failed', 'started'])
        expect(row(ok).at).toBe(gave)
        expect(row(shut).note).toBe('closed')
        expect((await t.runs(s.id)).map((r: { status: string }) => r.status)).toEqual(['running', 'failed', 'failed', 'done'])
    })
    test('files of a new one are listed after the words', async () => {
        const t = await app(), s = await t.make({ attachmentIds: ['att_none'] })
        expect(s.prompt).toBe('morning digest\n\nAttachments:\n- att_none: not found')
    })
})
