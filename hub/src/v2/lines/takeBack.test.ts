/**
 * messageTakeBack through the line scheduler: an idempotent command (line_commands), the queue item canceled through
 * the transition table, its waiting memory.ingest row settled, one event; no dispatch, no session.
 */
import { describe, expect, test } from 'bun:test'
import { linesHarness } from './testkit'

async function waiting() {
    const h = await linesHarness()
    const main = h.runner.add()
    await h.u.ensureEmployeeMain('E', main.id)
    const M = h.s.actorForSession(main.id)!
    const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
    await h.s.drain()
    const cs = h.s.line(clone.lineId)!.current_session_id!
    await h.turn(cs)
    await h.s.update(M, { requestId: 'p', lineId: clone.lineId, action: 'pause', reason: 'user' })
    const { queueIds } = await h.s.post({ kind: 'user' }, { requestId: 'say', to: [clone.lineId], kind: 'message', text: '按钮只留一个', workLineId: clone.lineId })
    const q = queueIds[0]!
    const ingest = h.kernel.outbox.enqueue('memory.ingest', { sourceRef: `message:${q}`, lineId: null })
    const status = () => h.db.query<{ status: string; error: string | null }, [string]>('SELECT status, error FROM line_queue WHERE id = ?').get(q)!
    const outbox = () => h.db.query<{ status: string }, [string]>('SELECT status FROM outbox WHERE id = ?').get(ingest)!.status
    return { h, M, clone, cs, q, ingest, status, outbox }
}

describe('takeBack: the user takes back waiting words', () => {
    test('pending → canceled, its memory.ingest row settled, one event; no dispatch, no session', async () => {
        const { h, cs, q, status, outbox } = await waiting()
        const spawns = h.runner.spawns.length
        const rounds = h.runner.session(cs).rounds.length
        expect(await h.s.takeBack({ kind: 'user' }, { requestId: 'tb', queueId: q })).toMatchObject({ queueId: q })
        await h.s.drain()
        expect(status()).toMatchObject({ status: 'canceled', error: 'taken back by the user' })
        expect(outbox()).toBe('done')
        expect(h.events('user_message_taken_back').map((e) => JSON.parse(e.data).queueId)).toEqual([q])
        expect(h.runner.spawns.length).toBe(spawns)
        expect(h.runner.session(cs).rounds.length).toBe(rounds)
    })

    test('idempotent: the same requestId replays; a second take-back of the same words is ok too; one event', async () => {
        const { h, q } = await waiting()
        await h.s.takeBack({ kind: 'user' }, { requestId: 'tb', queueId: q })
        expect(await h.s.takeBack({ kind: 'user' }, { requestId: 'tb', queueId: q })).toMatchObject({ replayed: true })
        expect(await h.s.takeBack({ kind: 'user' }, { requestId: 'tb2', queueId: q })).toMatchObject({ queueId: q })
        expect(h.events('user_message_taken_back')).toHaveLength(1)
        expect(h.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM line_commands WHERE request_id = 'tb'`).get()!.n).toBe(1)
    })

    test('in a round already: invalid_transition; not the user’s words: not_found', async () => {
        const { h, M, clone, q } = await waiting()
        h.db.query(`UPDATE line_queue SET status = 'enqueued' WHERE id = ?`).run(q)
        await expect(h.s.takeBack({ kind: 'user' }, { requestId: 'a', queueId: q })).rejects.toMatchObject({ code: 'invalid_transition' })
        const { queueIds } = await h.s.post(M, { requestId: 'm', to: [clone.lineId], kind: 'message', text: 'from the main line', workLineId: clone.lineId })
        await expect(h.s.takeBack({ kind: 'user' }, { requestId: 'b', queueId: queueIds[0]! })).rejects.toMatchObject({ code: 'not_found' })
    })

    test('a memory.ingest row the memory handler holds (leased) is not touched', async () => {
        const { h, q, ingest, outbox } = await waiting()
        h.db.query(`UPDATE outbox SET status = 'leased', lease_until = ?, lease_token = 'x' WHERE id = ?`).run(h.clock.now() + 60_000, ingest)
        await h.s.takeBack({ kind: 'user' }, { requestId: 'tb', queueId: q })
        expect(outbox()).toBe('leased')
    })
})
