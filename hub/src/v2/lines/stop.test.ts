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

    test('a line that is still starting: its first words never start; the next words do', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        h.runner.failSpawns = 1 // no session yet when the stop comes
        const clone = await h.u.spawnClone(M, { requestId: 'c1', task: 'job one' })
        const queue = () => h.db.query<{ status: string; error: string | null }, [string]>('SELECT status, error FROM line_queue WHERE destination_line_id = ? ORDER BY created_at, rowid').all(clone.lineId)
        expect(queue().map((q) => q.status)).toEqual(['pending'])
        expect((await h.s.stopRounds({ kind: 'user' }, { requestId: 'early', lineId: clone.lineId })).stopped).toBe(1)
        expect(queue()).toEqual([{ status: 'canceled', error: 'stopped by the user' }])
        const settle = async () => { for (let i = 0; i < 4; i++) { h.clock.advance(60_000); await h.s.tick(); await h.s.drain() } }
        await settle()
        const got = () => [...h.runner.sessions.values()].flatMap((x) => x.rounds).flatMap((r) => r.items).map((i) => i.text)
        expect(got().filter((x) => x.includes('job one'))).toEqual([])
        await h.s.post(M, { requestId: 'next', to: [clone.lineId], kind: 'message', text: 'go on after all', workLineId: clone.lineId })
        await settle()
        expect(got().filter((x) => x.includes('go on after all')).length).toBe(1)
        expect(got().filter((x) => x.includes('job one')).length).toBe(0)
    })

    test('no round open on a line that worked before: words that wait there stay', async () => {
        const t = await setup()
        t.h.runner.session(t.cs).presence = 'offline'
        t.h.runner.failSpawns = 1
        await t.h.s.post(t.M, { requestId: 'later', to: [t.clone.lineId], kind: 'message', text: 'later words', workLineId: t.clone.lineId })
        expect(t.item('later words').status).toBe('pending')
        expect((await t.h.s.stopRounds({ kind: 'user' }, { requestId: 'none', lineId: t.clone.lineId })).stopped).toBe(0)
        expect(t.item('later words').status).toBe('pending')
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

describe('放开它: a stop does not reach the session', () => {
    const hang = async (text: string) => {
        const t = await setup()
        await t.say(t.clone.lineId, text)
        const r = t.h.runner.lastRound(t.cs)
        await t.h.s.onRoundAck(t.cs, r.roundId, r.bindingVersion, 'running')
        t.h.runner.session(t.cs).ledger.set(r.roundId, 'running')
        t.h.kernel.events.append({ type: 'tool_call', lineId: t.clone.lineId as never, data: { sessionId: t.cs, tool: 'Bash', command: 'cd /notes && ls' } as never, actor: 'system:v1' })
        const settle = async () => { await t.h.s.drain(); await t.h.s.tick(); await t.h.s.drain() }
        const now = () => t.h.s.line(t.clone.lineId)!.current_session_id
        return { ...t, settle, now }
    }
    const USER = { kind: 'user' } as const

    test('the page learns that the stop is not through: since the first press, stuck after a while', async () => {
        const t = await hang('read the notes')
        expect(t.h.s.stopping(t.clone.lineId)).toBeNull()
        await t.h.s.stopRounds(USER, { requestId: 'a', lineId: t.clone.lineId })
        const first = t.h.clock.now()
        expect(t.h.s.stopping(t.clone.lineId)).toEqual({ since: first, stuck: false })
        t.h.clock.advance(20_000)
        await t.h.s.stopRounds(USER, { requestId: 'b', lineId: t.clone.lineId })
        expect(t.h.s.stopping(t.clone.lineId)).toEqual({ since: first, stuck: true })
    })

    test('stopped, then let go: the old session ends, the stopped words are not done again, the waiting ones are', async () => {
        const t = await hang('read the notes')
        await t.say(t.clone.lineId, 'write the handbook')
        await t.h.s.stopRounds(USER, { requestId: 'a', lineId: t.clone.lineId })
        const res = await t.h.s.release(USER, { requestId: 'rel', lineId: t.clone.lineId })
        expect(res.released).toBe(true)
        await t.settle()
        expect(t.h.runner.session(t.cs).archived).toBe(true)
        expect(t.item('read the notes').status).toBe('canceled')
        const fresh = t.now()!
        expect(fresh).not.toBe(t.cs)
        const got = t.h.runner.session(fresh).rounds.flatMap((r) => r.items.map((i) => i.text))
        expect(got).toContain('write the handbook')
        expect(got).not.toContain('read the notes')
        expect(got.join()).toContain('cd /notes && ls')
        expect(t.h.runner.session(t.os).archived).toBe(false) // the other line is not touched
        // Pressed twice with one id: one time done.
        expect((await t.h.s.release(USER, { requestId: 'rel', lineId: t.clone.lineId })).replayed).toBe(true)
        expect(t.now()).toBe(fresh)
    })

    test('let go without a stop, after a step had started: uncertain, not sent again; the sender and the dialogue hear it', async () => {
        const t = await hang('post the report')
        await t.h.s.release(USER, { requestId: 'rel', lineId: t.clone.lineId })
        await t.settle()
        expect(t.item('post the report').status).toBe('uncertain')
        const fresh = t.now()!
        expect(fresh).not.toBe(t.cs)
        const got = t.h.runner.session(fresh).rounds.flatMap((r) => r.items.map((i) => i.text))
        expect(got).not.toContain('post the report') // R4: what may be done is never sent again by itself
        expect(got.join()).toContain('可能已经做过一部分')
        expect(got.join()).toContain('换个办法')
        // The sender (its main) hears that it is not sure.
        expect(t.h.db.query("SELECT count(*) AS n FROM line_queue WHERE kind = 'notice' AND destination_line_id = ? AND text LIKE '%Not sure%post the report%'").get(t.h.s.line(t.clone.lineId)!.parent_id!)).toEqual({ n: 1 })
    })

    test('let go without a stop, received and nothing started: back in the queue, done once by the new session', async () => {
        const t = await setup()
        await t.say(t.clone.lineId, 'read the notes')
        t.h.runner.session(t.cs).ledger.set(t.h.runner.lastRound(t.cs).roundId, 'received')
        await t.h.s.release(USER, { requestId: 'rel', lineId: t.clone.lineId })
        await t.h.s.drain(); await t.h.s.tick(); await t.h.s.drain()
        const fresh = t.h.s.line(t.clone.lineId)!.current_session_id!
        expect(fresh).not.toBe(t.cs)
        expect(t.sent(fresh, 'read the notes')).toBe(1)
        expect(t.notices('read the notes')).toBe(0)
    })

    test('the new session starts only after the old process is gone', async () => {
        const t = await hang('read the notes')
        await t.say(t.clone.lineId, 'write the handbook')
        await t.h.s.stopRounds(USER, { requestId: 'a', lineId: t.clone.lineId })
        t.h.runner.failArchives = 1
        const spawns = t.h.runner.spawns.length
        expect(await t.h.s.release(USER, { requestId: 'rel', lineId: t.clone.lineId })).toMatchObject({ released: true, waiting: true })
        await t.h.s.drain(); await t.h.s.tick(); await t.h.s.drain()
        expect(t.h.runner.spawns.length).toBe(spawns) // the old one may still run in the folder
        t.h.clock.advance(11 * 60_000) // the outbox ended it in the meantime; the hold is over
        await t.settle()
        expect(t.h.runner.session(t.cs).archived).toBe(true)
        expect(t.now()).not.toBeNull()
    })

    test('the first let-go goes on with the conversation; the second starts a fresh one with the handover only', async () => {
        const t = await hang('read the notes')
        await t.say(t.clone.lineId, 'write the handbook')
        await t.h.s.release(USER, { requestId: 'rel1', lineId: t.clone.lineId })
        await t.settle()
        const first = t.h.runner.spawns.at(-1)!
        expect((first.resumeFrom ?? []) as string[]).toContain(t.cs)
        const second = t.now()!
        await t.say(t.clone.lineId, 'and the index')
        const r = t.h.runner.lastRound(second)
        await t.h.s.onRoundAck(second, r.roundId, r.bindingVersion, 'running')
        t.h.runner.session(second).ledger.set(r.roundId, 'running')
        t.h.clock.advance(61_000)
        await t.h.s.release(USER, { requestId: 'rel2', lineId: t.clone.lineId })
        await t.settle()
        const last = t.h.runner.spawns.at(-1)!
        expect(last).not.toBe(first)
        expect(last.resumeFrom ?? []).toEqual([])
        expect(t.h.db.query("SELECT intent FROM spawn_operations WHERE id = ?").get(last.operationId)).toEqual({ intent: 'rebind' })
    })

    test('stopped and nothing waits: the session goes, nothing starts until the next words', async () => {
        const t = await hang('read the notes')
        await t.h.s.stopRounds(USER, { requestId: 'a', lineId: t.clone.lineId })
        await t.h.s.release(USER, { requestId: 'rel', lineId: t.clone.lineId })
        await t.settle()
        expect(t.now()).toBeNull()
        await t.say(t.clone.lineId, 'next')
        await t.settle()
        expect(t.now()).not.toBeNull()
    })
})
