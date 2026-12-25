/**
 * 挂起 (snooze): lineUpdate pause with until. The expiry releases only its own hold, and under
 * the trial freeze it starts no session (R5, T4).
 */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from './module'
import { FakeRunner } from './testkit'

async function app() {
    const db = new Database(':memory:')
    const clock = new VirtualClock(Date.UTC(2026, 11, 22, 8))
    const v2 = await bootV2({ db, clock, modules: [linesModule] })
    db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const s = getLinesRuntime(v2.kernel).scheduler
    await s.ensureEmployeeMainLines([{ id: 'SUP', createdAt: 1 }, { id: 'A', createdAt: 1 }])
    const hono = new Hono()
    v2.router.mount(hono)
    const http = async (method: string, path: string, body?: unknown) => {
        const res = await hono.request(`/api/v2${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } })
        return { status: res.status, body: (await res.json()) as any }
    }
    const holds = (lineId: string) =>
        db.query<{ reason: string; until_at: number | null }, [string]>('SELECT reason, until_at FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL ORDER BY started_at').all(lineId)
    return { db, v2, clock, runner, s, http, holds }
}

describe('挂起: pause with until', () => {
    test('the expiry releases only the snooze hold; a draft hold on the same item stays', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: '记一件事', requestId: 'i1' }) // draft hold
        const id = r.body.item.line.id
        const until = t.clock.now() + 60_000
        expect((await t.http('POST', `/lines/${id}/update`, { op: 'pause', reason: 'user', until, requestId: 'z1' })).status).toBe(200)
        expect(t.holds(id).map((h) => h.reason).sort()).toEqual(['draft', 'user'])
        t.clock.set(until + 1)
        await t.s.tick()
        await t.s.drain()
        expect(t.holds(id).map((h) => h.reason)).toEqual(['draft'])
        expect(t.s.isPaused(id)).toBe(true)
        expect(t.runner.spawns).toHaveLength(0)
    })

    test('挂起 again takes the place of the first time, earlier or later, and leaves other holds', async () => {
        const t = await app()
        const r = await t.http('POST', '/items', { title: '给 A 做', employeeId: 'A', start: true, requestId: 'i9' }), id = r.body.item.line.id, now = t.clock.now()
        const snooze = async (until: number | undefined, requestId: string) => expect((await t.http('POST', `/lines/${id}/update`, { op: 'pause', reason: 'snooze', until, requestId })).status).toBe(200)
        await t.http('POST', `/lines/${id}/update`, { op: 'pause', reason: 'user', requestId: 'u' })
        await snooze(now + 60_000, 'a')
        await snooze(now + 120_000, 'b')
        expect(t.holds(id).filter((h) => h.reason === 'snooze')).toEqual([{ reason: 'snooze', until_at: now + 120_000 }])
        t.clock.set(now + 60_001)
        await t.s.tick()
        expect(t.holds(id)).toHaveLength(2) // the first time does nothing any more
        await snooze(now + 90_000, 'c') // 撤回 puts an earlier time back
        expect(t.holds(id).filter((h) => h.reason === 'snooze')).toEqual([{ reason: 'snooze', until_at: now + 90_000 }])
        expect(t.holds(id).some((h) => h.reason === 'user')).toBe(true)
    })

    test('the expiry under the trial freeze releases the hold but starts no session', async () => {
        const t = await app()
        t.v2.kernel.flags.trialFrozen = true
        // Started while frozen: no draft hold, no session (R5).
        const r = await t.http('POST', '/items', { title: 'go', employeeId: 'A', start: true, requestId: 'i2' })
        const id = r.body.item.line.id
        await t.s.drain()
        expect(t.runner.spawns).toHaveLength(0)
        const until = t.clock.now() + 60_000
        await t.http('POST', `/lines/${id}/update`, { op: 'pause', reason: 'user', until, requestId: 'z2' })
        await t.s.post({ kind: 'user' }, { requestId: 'm', to: [id], kind: 'message', text: 'later', workLineId: id })
        t.clock.set(until + 1)
        await t.s.tick()
        await t.s.drain()
        expect(t.holds(id)).toEqual([])
        expect(t.runner.spawns).toHaveLength(0)
        // Control: once unfrozen the same item starts, so the freeze is what held it.
        t.v2.kernel.flags.trialFrozen = false
        await t.s.tick()
        await t.s.drain()
        expect(t.runner.spawns.length).toBeGreaterThan(0)
    })

    test('the expiry never touches a trial hold on the main line above the item', async () => {
        const t = await app()
        await t.s.update({ kind: 'user' }, { requestId: 'tA', lineId: 'line-main-A', action: 'pause', reason: 'trial' })
        const until = t.clock.now() + 60_000
        await t.s.update({ kind: 'user' }, { requestId: 'sA', lineId: 'line-main-A', action: 'pause', reason: 'user', until })
        t.clock.set(until + 1)
        await t.s.tick()
        expect(t.holds('line-main-A').map((h) => h.reason)).toEqual(['trial'])
    })
})
