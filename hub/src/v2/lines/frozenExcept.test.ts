/**
 * C: MATEMIND_TRIAL_FROZEN_EXCEPT=<employee id>. The instance stays frozen; the start and
 * resume checks let the excepted employee's own lines pass (main line, its clones, its items), at most 2 clones
 * alive at once. Other employees and work moved from v1 stay frozen.
 */
import { describe, expect, test } from 'bun:test'
import { FROZEN_EXCEPT_MAX_CLONES } from './scheduler'
import { linesHarness } from './testkit'

async function frozenWithException() {
    const h = await linesHarness()
    h.kernel.flags.trialFrozen = true
    ;(h.kernel.flags as { trialFrozenExcept?: string[] }).trialFrozenExcept = ['E']
    await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }, { id: 'F', createdAt: 2 }])
    const mainE = h.s.store.slotLine('default', 'E', 'main')!
    const mainF = h.s.store.slotLine('default', 'F', 'main')!
    const say = async (lineId: string, text: string) => {
        await h.s.post({ kind: 'user' }, { requestId: `u:${text}`, to: [lineId], kind: 'message', text, workLineId: lineId })
        await h.s.tick()
        await h.s.drain()
    }
    const spawnsOf = (lineId: string) => h.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM spawn_operations WHERE line_id = ?').get(lineId)!.n
    return { h, mainE, mainF, say, spawnsOf }
}

describe('MATEMIND_TRIAL_FROZEN_EXCEPT', () => {
    test('the instance stays frozen; the excepted main line starts on a user message, the other employee gets spawn 0', async () => {
        const { h, mainE, mainF, say, spawnsOf } = await frozenWithException()
        expect(h.s.instanceFrozen()).toBe(true)
        expect(h.s.isPaused(mainE)).toBe(false) // no trial hold for the excepted employee
        expect(h.s.isPaused(mainF)).toBe(true)
        await say(mainE, 'start please')
        await say(mainF, 'start too')
        expect(spawnsOf(mainE)).toBe(1)
        expect(h.s.line(mainE)!.current_session_id).toBeTruthy()
        expect(spawnsOf(mainF)).toBe(0)
        // F's hold cannot be lifted by hand; E's line could be.
        await expect(h.s.update({ kind: 'user' }, { requestId: 'rf', lineId: mainF, action: 'resume' })).rejects.toThrow('试用冻结期')
    })

    test('its clones start; one more than the limit alive at once is refused rate_limited', async () => {
        const { h, mainE, say } = await frozenWithException()
        await say(mainE, 'start please')
        const E = h.s.actorForSession(h.s.line(mainE)!.current_session_id!)!
        const c1 = await h.u.spawnClone(E, { requestId: 'c1', task: 'one' })
        const c2 = await h.u.spawnClone(E, { requestId: 'c2', task: 'two' })
        await h.s.drain()
        expect(h.s.line(c1.lineId)!.current_session_id).toBeTruthy()
        expect(h.s.line(c2.lineId)!.current_session_id).toBeTruthy()
        for (let i = 3; i <= FROZEN_EXCEPT_MAX_CLONES; i++) await h.u.spawnClone(E, { requestId: `c${i}`, task: `${i}` })
        await expect(h.u.spawnClone(E, { requestId: 'more', task: 'more' })).rejects.toMatchObject({ code: 'rate_limited' })
    })

    test('the excepted employee sends to another employee: queued only, no session there', async () => {
        const { h, mainE, mainF, say, spawnsOf } = await frozenWithException()
        await say(mainE, 'start please')
        const E = h.s.actorForSession(h.s.line(mainE)!.current_session_id!)!
        await h.s.post(E, { requestId: 'to-f', to: [mainF], kind: 'message', text: 'can you look', workLineId: mainE })
        await h.s.tick()
        await h.s.drain()
        expect(spawnsOf(mainF)).toBe(0)
        expect(h.db.query<{ status: string }, []>(`SELECT status FROM line_queue WHERE text = 'can you look'`).get()!.status).toBe('pending')
    })

    test('work of the excepted employee moved from v1 stays frozen', async () => {
        const { h, mainE } = await frozenWithException()
        const item = await h.s.open({ kind: 'user' }, { kind: 'task', requestId: 'i', parentId: mainE, upstream: 'user', employeeId: 'E', title: 'old', brief: 'old', message: { text: 'old' } } as never)
        h.db.query(`UPDATE line_specs SET legacy_ref = 'v1:employee_items:x' WHERE line_id = ?`).run(item.lineId)
        expect(h.s.frozenExempt(item.lineId)).toBe(false)
        expect(h.s.spawnFrozen(h.s.line(item.lineId)!, {} as never)).toBe(true)
        expect(h.s.frozenExempt(mainE)).toBe(true)
    })
})

describe('the four at once are the four at work', () => {
    test('what is done and not closed takes no place', async () => {
        const { h, mainE, say } = await frozenWithException()
        await say(mainE, 'start please')
        const E = h.s.actorForSession(h.s.line(mainE)!.current_session_id!)!, ids: string[] = []
        for (let i = 0; i < FROZEN_EXCEPT_MAX_CLONES; i++) ids.push((await h.u.spawnClone(E, { requestId: `c${i}`, task: `${i}` })).lineId)
        await h.s.drain()
        await expect(h.u.spawnClone(E, { requestId: 'x', task: 'x' })).rejects.toMatchObject({ code: 'rate_limited' })
        const sid = h.s.line(ids[0]!)!.current_session_id!, r = h.runner.lastRound(sid)
        await h.s.deliver(h.s.actorForSession(sid)!, { requestId: 'd', text: 'done' })
        h.runner.session(sid).presence = 'idle'
        await h.s.onReady({ sessionId: sid as never, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'x' } as never); await h.s.drain()
        await h.u.spawnClone(E, { requestId: 'y', task: 'y' })
        // Its result was taken: an hour later it is over by itself.
        expect(h.s.line(ids[0]!)!.status).toBe('delivered')
    })
})
