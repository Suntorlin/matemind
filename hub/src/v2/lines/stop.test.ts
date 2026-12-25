/**
 * 停下 (lineUpdate stop, scheduler.stopRounds): the rounds on the line
 * and under it are broken off; what they worked on is canceled — never sent again, never pending, never uncertain,
 * whichever path settles the round. One command (requestId), one line_stopped event; other lines are not touched.
 */
import { describe, expect, test } from 'bun:test'
import { linesHarness } from './testkit'

async function setup() {
    const h = await linesHarness()
    const main = h.runner.add()
    await h.u.ensureEmployeeMain('E', main.id)
    const M = h.s.actorForSession(main.id)!
    const clone = await h.u.spawnClone(M, { requestId: 'c1', task: 'job one' })
    const other = await h.u.spawnClone(M, { requestId: 'c2', task: 'job two' })
    await h.s.drain()
    const cs = h.s.line(clone.lineId)!.current_session_id!
    const os = h.s.line(other.lineId)!.current_session_id!
    await h.turn(cs)
    await h.turn(os)
    const say = async (lineId: string, text: string) => {
        await h.s.post(M, { requestId: `say-${text}`, to: [lineId], kind: 'message', text, workLineId: lineId })
        await h.s.drain()
    }
    const item = (text: string) => h.db.query<{ status: string; error: string | null }, [string]>('SELECT status, error FROM line_queue WHERE text = ?').get(text)!
    const sent = (sid: string, text: string) => h.runner.session(sid).rounds.filter((r) => r.items.some((i) => i.text === text)).length
    const notices = (text: string) => h.runner.session(main.id).rounds.flatMap((r) => r.items).filter((i) => i.text.includes('uncertain') && i.text.includes(text)).length
    return { h, main, M, clone, other, cs, os, say, item, sent, notices }
}

describe('停下', () => {
    test('a running round that ran tools: canceled, not uncertain, nobody told, not sent again; the other line goes on', async () => {
        const t = await setup()
        await t.say(t.clone.lineId, 'count to 100')
        await t.say(t.other.lineId, 'other work')
        const r = t.h.runner.lastRound(t.cs)
        await t.h.s.onRoundAck(t.cs, r.roundId, r.bindingVersion, 'running')
        const res = await t.h.s.stopRounds({ kind: 'user' }, { requestId: 'stop-1', lineId: t.clone.lineId })
        expect(res.stopped).toBe(1)
        await t.h.s.drain()
        await t.h.s.onReady({ sessionId: t.cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'aborted', turnMessageId: 'm', executedTools: true })
        t.h.runner.session(t.cs).presence = 'idle'
        await t.h.s.tick()
        await t.h.s.drain()
        expect(t.item('count to 100')).toMatchObject({ status: 'canceled', error: 'stopped by the user' })
        expect(t.sent(t.cs, 'count to 100')).toBe(1)
        expect(t.notices('count to 100')).toBe(0)
        expect(t.h.db.query<{ n: number }, []>(`SELECT count(*) AS n FROM line_pause_holds WHERE released_at IS NULL AND line_id = '${t.clone.lineId}'`).get()!.n).toBe(0)
        expect(['enqueued', 'running']).toContain(t.item('other work').status) // not touched
    })

    test('the CLI never answers (sent, not acked): the lease resend does not send it again; it ends canceled', async () => {
        const t = await setup()
        await t.say(t.clone.lineId, 'never acked')
        await t.h.s.stopRounds({ kind: 'user' }, { requestId: 'stop-2', lineId: t.clone.lineId })
        await t.h.s.drain()
        for (let i = 0; i < 4; i++) {
            t.h.clock.advance(10 * 60_000)
            await t.h.s.tick()
            await t.h.s.drain()
        }
        expect(t.sent(t.cs, 'never acked')).toBe(1)
        expect(t.item('never acked').status).toBe('canceled')
        expect(t.notices('never acked')).toBe(0)
    })

    test('stop on the parent line also stops the rounds under it; one command, one event', async () => {
        const t = await setup()
        await t.say(t.clone.lineId, 'child work')
        const main = (t.h.s.actorForSession(t.main.id) as { lineId: string }).lineId
        const a = await t.h.s.stopRounds({ kind: 'user' }, { requestId: 'stop-3', lineId: main })
        const b = await t.h.s.stopRounds({ kind: 'user' }, { requestId: 'stop-3', lineId: main })
        expect(a.stopped).toBeGreaterThanOrEqual(1)
        expect(b.replayed).toBe(true)
        expect(t.h.events('line_stopped')).toHaveLength(1)
        const r = t.h.runner.lastRound(t.cs)
        await t.h.s.onReady({ sessionId: t.cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'aborted', turnMessageId: 'm' })
        await t.h.s.drain()
        expect(t.item('child work').status).toBe('canceled')
    })
})
