/** The user goes on with a finished item in its own conversation. */
import { describe, expect, test } from 'bun:test'
import { buildPredicates } from '../monitor/predicates'
import { linesHarness } from './testkit'

const user = { kind: 'user' } as const
async function finished(frozen?: string[]) {
    const h = await linesHarness()
    if (frozen) { h.kernel.flags.trialFrozen = true; (h.kernel.flags as { trialFrozenExcept?: string[] }).trialFrozenExcept = ['E', 'F'] }
    await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }, { id: 'F', createdAt: 2 }])
    const main = (e: string) => h.s.store.slotLine('default', e, 'main')!
    let n = 0
    const open = async (e: string) => { const { lineId } = await h.s.open(user, { kind: 'clone', requestId: `o${n++}`, parentId: main(e), upstream: 'user', employeeId: e, title: '起店名', brief: '起店名', message: { text: '起店名' } }); await h.s.drain(); return lineId }
    const settle = async () => { await h.s.tick(); await h.s.drain() }
    const id = await open('E')
    const first = h.s.line(id)!.current_session_id
    await h.s.deliver(h.s.actorForSession(first!)!, { requestId: 'd', text: '半窗山色' })
    const act = (action: 'close' | 'reopen', lineId = id, requestId = `r${n++}`) => h.s.update(user, { requestId, lineId, action })
    const say = async (text: string, lineId = id) => { await h.s.post(user, { requestId: `p${n++}`, to: [lineId], kind: 'message', text, workLineId: lineId }); await settle() }
    const spawns = (lineId: string) => h.db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM spawn_operations WHERE line_id = ?').get(lineId)!.n
    return { h, id, first, main, open, act, say, settle, spawns }
}

describe('reopen', () => {
    test('the same line goes on: nothing starts until the user speaks, then a new session with what was done', async () => {
        const t = await finished()
        await t.act('close'); await t.settle()
        const before = t.h.s.line(t.id)!
        expect(before).toMatchObject({ status: 'closed' })
        t.h.clock.advance(60_000)
        expect(await t.act('reopen', t.id, 'once')).toMatchObject({ reopened: true })
        expect(await t.act('reopen', t.id, 'once')).toMatchObject({ reopened: true, replayed: true })
        expect(t.h.s.line(t.id)).toMatchObject({ status: 'running', closed_at: null, current_session_id: null, status_version: before.status_version + 1 })
        expect(t.h.s.store.spec(t.id)).toMatchObject({ final_delivery_id: null, timeout_notified_at: null })
        expect(t.h.s.store.members(t.main('E')).map((m) => m.member_line_id)).toContain(t.id)
        await t.settle()
        expect(t.spawns(t.id)).toBe(1)
        await t.say('再起一个，短一点')
        const now = t.h.s.line(t.id)!
        expect(t.spawns(t.id)).toBe(2)
        expect(now.current_session_id).toBeTruthy()
        expect(now.current_session_id).not.toBe(t.first)
        // It can end again, with its own time.
        await t.h.s.deliver(t.h.s.actorForSession(now.current_session_id!)!, { requestId: 'd2', text: '一盏' })
        expect(t.h.s.line(t.id)!.status).toBe('delivered')
        t.h.clock.advance(60_000)
        await t.act('close')
        expect(t.h.s.line(t.id)!.closed_at).toBeGreaterThan(before.closed_at!)
    })
    test('a deadline that is past goes, one to come stays', async () => {
        const t = await finished()
        await t.act('close')
        t.h.s.store.setSpecField(t.id, 'deadline_at', t.h.clock.now() - 1)
        await t.act('reopen')
        expect(t.h.s.store.spec(t.id)!.deadline_at).toBeNull()
        await t.act('close')
        t.h.s.store.setSpecField(t.id, 'deadline_at', t.h.clock.now() + 9e6)
        await t.act('reopen')
        expect(t.h.s.store.spec(t.id)!.deadline_at).toBe(t.h.clock.now() + 9e6)
    })
    test('not for a failed line, a main line, a line whose employee has no main line any more, or anybody but the user', async () => {
        const t = await finished(), actor = t.h.s.actorForSession(t.first!)!
        expect(await t.act('reopen')).toEqual({ reopened: false })
        await expect(t.h.s.update(actor, { requestId: 'x', lineId: t.id, action: 'reopen' })).rejects.toMatchObject({ code: 'forbidden' })
        const failed = await t.open('E')
        await t.h.s.update(user, { requestId: 'f', lineId: failed, action: 'fail' })
        await expect(t.act('reopen', failed)).rejects.toMatchObject({ code: 'invalid_transition', next: '它是没做成停下的，开不回来，新开一件' })
        const mainE = t.main('E')
        await t.act('close', mainE)
        await expect(t.act('reopen', mainE)).rejects.toMatchObject({ code: 'invalid_transition' })
        await expect(t.act('reopen')).rejects.toMatchObject({ code: 'invalid_transition', next: '接这件事的员工已经不在了，新开一件交给别人' })
    })
    test('frozen: words start only the excepted employee', async () => {
        const t = await finished(['E', 'F']), other = await t.open('F')
        await t.act('close'); await t.act('close', other)
        ;(t.h.kernel.flags as { trialFrozenExcept?: string[] }).trialFrozenExcept = ['E']
        const n = t.spawns(t.id), m = t.spawns(other)
        await t.act('reopen'); await t.act('reopen', other)
        await t.say('接着做'); await t.say('接着做', other)
        expect(t.spawns(t.id)).toBe(n + 1)
        expect(t.spawns(other)).toBe(m)
    })
    test('what it was a part of is over: it goes on by itself under its employee, on the list, and no patrol closes it again', async () => {
        const t = await finished(), { h } = t, actor = h.s.actorForSession(t.first!)!
        const { lineId: part } = await h.s.open(actor, { kind: 'clone', requestId: 'part', title: '查店名有没有人用', brief: '查', message: { text: '查' } }); await h.s.drain()
        const { lineId: below } = await h.s.open(h.s.actorForSession(h.s.line(part)!.current_session_id!)!, { kind: 'clone', requestId: 'below', title: '查商标', brief: '查', message: { text: '查' } }); await h.s.drain()
        await t.act('close')
        expect([part, below].map((id) => h.s.line(id)!.status)).toEqual(['closed', 'closed'])
        expect(await t.act('reopen', part)).toEqual({ reopened: true })
        // Only it. What was above and below stays closed.
        expect([t.id, part, below].map((id) => h.s.line(id)!.status)).toEqual(['closed', 'running', 'closed'])
        expect(h.s.line(part)).toMatchObject({ parent_id: t.main('E'), root_id: t.main('E'), depth: 1, upstream: 'user' })
        expect(h.s.line(below)).toMatchObject({ parent_id: part, root_id: t.main('E'), depth: 2 })
        expect(h.s.store.members(t.main('E')).map((m) => m.member_line_id)).toContain(part)
        const orphans = buildPredicates(h.db).orphan_line!({ now: h.clock.now(), params: {} } as never) as unknown[]
        expect(orphans).toEqual([])
        // It works, and hands in to the user, not to a dialogue.
        await t.say('还有别的重名吗', part)
        const sid = h.s.line(part)!.current_session_id!
        expect(sid).toBeTruthy()
        await h.s.deliver(h.s.actorForSession(sid)!, { requestId: 'd9', text: '没有' })
        expect(h.db.query("SELECT line_id, status FROM inbox_items WHERE kind = 'delivery' ORDER BY rowid DESC LIMIT 1").get()).toEqual({ line_id: part, status: 'open' })
        // Closing the old one again leaves it alone.
        await t.act('close'); expect(h.s.line(part)!.status).toBe('delivered')
    })
    test('its parent still goes on: it goes back to its place', async () => {
        const t = await finished(), { h } = t
        const { lineId: part } = await h.s.open(h.s.actorForSession(t.first!)!, { kind: 'clone', requestId: 'part', title: '查', brief: '查', message: { text: '查' } }); await h.s.drain()
        await t.act('close', part); await t.act('reopen', part)
        expect(h.s.line(part)).toMatchObject({ status: 'running', parent_id: t.id, upstream: 'line' })
    })
})

describe('the cards of a thing that is closed', () => {
    const fault = (h: Awaited<ReturnType<typeof linesHarness>>, key: string, lineId: string, target = `line:${lineId}`) => h.kernel.inbox.put({ kind: 'fault', title: key, lineId, employeeId: 'E', dedupeKey: key, payload: { ruleKey: 'guard.danger_command', target, detail: '' } } as never)
    const open = (h: Awaited<ReturnType<typeof linesHarness>>) => (h.db.query("SELECT kind, dedupe_key AS k, line_id AS l FROM inbox_items WHERE status IN ('open','seen') ORDER BY rowid").all() as { kind: string; k: string; l: string }[])

    test('its hand-in and its alerts go, seen ones too, and those of what is under it; those of others stay; 重启 does not bring them back', async () => {
        const t = await finished(), { h } = t, other = await t.open('E')
        const { lineId: part } = await h.s.open(h.s.actorForSession(t.first!)!, { kind: 'clone', requestId: 'part', title: '查', brief: '查', message: { text: '查' } }); await h.s.drain()
        fault(h, 'mine', t.id, 'event:1'); fault(h, 'part', part, 'event:2'); fault(h, 'other', other, 'event:3')
        // They only name the line: the account and the machine are still broken.
        fault(h, 'login', t.id, 'account:a'); fault(h, 'machine', t.id, 'machine:m')
        h.db.query("UPDATE inbox_items SET status = 'seen' WHERE dedupe_key = 'mine'").run()
        h.kernel.inbox.put({ kind: 'decision', title: '用哪个？', lineId: t.id, employeeId: 'E', dedupeKey: 'q', payload: { question: '用哪个？', options: [], source: `line:${t.id}` } } as never)
        await t.act('close')
        expect(open(h).map((r) => r.k)).toEqual(['other', 'login', 'machine', 'q'])
        await t.act('reopen')
        expect(open(h).map((r) => r.k)).toEqual(['other', 'login', 'machine', 'q'])
    })
    test('收下 does the same; closing what is closed is no error and changes nothing', async () => {
        const t = await finished(), { h } = t
        fault(h, 'mine', t.id, 'event:1')
        await h.s.update(user, { requestId: 'ok', lineId: t.id, action: 'accept' })
        expect(open(h)).toEqual([])
        const was = h.s.line(t.id)
        expect(await t.act('close')).toEqual({ closed: false })
        expect(h.s.line(t.id)).toEqual(was)
    })
    test('it could not start: the old cards go, the one that says so stays', async () => {
        const t = await finished(), { h } = t
        h.runner.failSpawns = 99
        const id = await t.open('E')
        fault(h, 'mine', id, 'event:1')
        for (let i = 0; i < 8; i++) { h.clock.advance(11 * 60_000); await t.settle() }
        expect(h.s.line(id)!.status).toBe('failed')
        expect(open(h).filter((r) => r.l === id).map((r) => r.k.split(':').slice(0, 2).join(':'))).toEqual(['lines:spawn_failed'])
    })
    test('a patrol that tidies up a finished run keeps the alert about the run; the user closing it does not', async () => {
        const t = await finished(), { h } = t, one = await t.open('E'), two = await t.open('E')
        fault(h, 'r1', one, 'run:1'); fault(h, 'r2', two, 'run:2')
        await h.s.update({ kind: 'rule', ruleKey: 'outbox' as never }, { requestId: 'p', lineId: one, action: 'close' })
        await t.act('close', two)
        expect(open(h).filter((r) => r.kind === 'fault').map((r) => r.k)).toEqual(['r1'])
    })
})
