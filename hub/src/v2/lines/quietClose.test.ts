/**
 * An employee closes a clone it sent out. If the message that was running was handed in already, nothing is left to say:
 * no notice, no round for the employee. The test is per message, not per line:
 * a message sent after the hand-in (rework) that is still open when the line closes is told as before.
 */
import { describe, expect, test } from 'bun:test'
import { linesHarness } from './testkit'

const USER = { kind: 'user' } as const

async function withClone() {
    const h = await linesHarness()
    const main = h.runner.add()
    await h.u.ensureEmployeeMain('E', main.id)
    const M = h.s.actorForSession(main.id)!
    const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
    await h.s.drain()
    const cs = h.s.line(clone.lineId)!.current_session_id!
    await h.turn(cs)
    const running = async (id: string, text: string) => {
        await h.s.post(M, { requestId: id, to: [clone.lineId], kind: 'message', text, workLineId: clone.lineId })
        await h.s.drain()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
        return r
    }
    const deliver = (id: string) => h.s.deliver(h.s.actorForSession(cs)!, { requestId: id, text: 'done' })
    const heard = () => h.db.query<{ text: string }, []>(`SELECT text FROM line_queue WHERE kind = 'notice' AND text LIKE '%可能做了一半%'`).all()
    return { h, main, M, clone, cs, running, deliver, heard }
}

describe('the sender closes a line whose running message was handed in', () => {
    test('no notice, and the sender is not woken', async () => {
        const t = await withClone()
        await t.running('w1', 'job one')
        t.h.clock.advance(1_000)
        await t.deliver('d1')
        await t.h.s.update(t.M, { requestId: 'x', lineId: t.clone.lineId, action: 'close', force: true })
        await t.h.s.drain()
        expect(t.h.s.line(t.clone.lineId)!.status).toBe('closed')
        expect(t.h.db.query<{ status: string }, []>(`SELECT status FROM line_queue WHERE text = 'job one'`).get()!.status).toBe('uncertain')
        expect(t.heard()).toHaveLength(0)
    })

    test('a message sent after the hand-in and still running: told as before', async () => {
        const t = await withClone()
        await t.running('w1', 'job one')
        await t.deliver('d1')
        await t.h.turn(t.cs)
        t.h.clock.advance(1_000)
        await t.running('w2', 'rework please')
        await t.h.s.update(t.M, { requestId: 'x', lineId: t.clone.lineId, action: 'close', force: true })
        await t.h.s.drain()
        expect(t.heard()).toHaveLength(1)
        expect(t.heard()[0]!.text).toContain('rework please')
    })

    test('nothing handed in: told as before', async () => {
        const t = await withClone()
        await t.running('w1', 'job one')
        await t.h.s.update(t.M, { requestId: 'x', lineId: t.clone.lineId, action: 'close', force: true })
        await t.h.s.drain()
        expect(t.heard()).toHaveLength(1)
    })

    test('the user closes it after the hand-in: told as before', async () => {
        const t = await withClone()
        await t.running('w1', 'job one')
        await t.deliver('d1')
        await t.h.s.update(USER as never, { requestId: 'x', lineId: t.clone.lineId, action: 'close', force: true })
        await t.h.s.drain()
        expect(t.heard().length).toBeGreaterThan(0)
    })
})
