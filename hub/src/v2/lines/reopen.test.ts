/** The user goes on with a finished item in its own conversation. */
import { describe, expect, test } from 'bun:test'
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
    test('not for a failed line, a main line, a line whose parent is closed, or anybody but the user', async () => {
        const t = await finished(), actor = t.h.s.actorForSession(t.first!)!
        expect(await t.act('reopen')).toEqual({ reopened: false })
        await expect(t.h.s.update(actor, { requestId: 'x', lineId: t.id, action: 'reopen' })).rejects.toMatchObject({ code: 'forbidden' })
        const failed = await t.open('E')
        await t.h.s.update(user, { requestId: 'f', lineId: failed, action: 'fail' })
        await expect(t.act('reopen', failed)).rejects.toMatchObject({ code: 'invalid_transition' })
        const mainE = t.main('E')
        await t.act('close', mainE)
        await expect(t.act('reopen', mainE)).rejects.toMatchObject({ code: 'invalid_transition' })
        await expect(t.act('reopen')).rejects.toMatchObject({ code: 'invalid_transition', message: 'Its parent line is closed.' })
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
})
