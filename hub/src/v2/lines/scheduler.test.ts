/**
 * State machine and race tests for LineScheduler. Scenario numbers follow 工作线方案 §1 / §14.
 */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { LineScheduler } from './scheduler'
import { linesHarness } from './testkit'
import { listItems } from '../inbox/store'

async function withClone(opts: Parameters<typeof linesHarness>[0] = {}) {
    const h = await linesHarness(opts)
    const main = h.runner.add()
    const mainLine = await h.u.ensureEmployeeMain('E', main.id, 'main')
    const M = h.s.actorForSession(main.id)!
    const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
    await h.s.drain()
    const cs = h.s.line(clone.lineId)!.current_session_id!
    return { h, main, mainLine, M, clone, cs }
}

const roundRow = (h: Awaited<ReturnType<typeof linesHarness>>, id: string) => h.s.store.round(id)!

describe('round protocol', () => {
    test('#11 a late ready for the previous round does not complete the next round', async () => {
        const { h, M, clone, cs } = await withClone()
        const r1 = h.runner.lastRound(cs)
        await h.turn(cs)
        await h.s.post(M, { requestId: 'p2', to: [clone.lineId], kind: 'message', text: 'second', workLineId: clone.lineId })
        const r2 = h.runner.lastRound(cs)
        expect(r2.roundId).not.toBe(r1.roundId)
        // r1's ready arrives again, late.
        await h.s.onReady({ sessionId: cs, roundId: r1.roundId, bindingVersion: r1.bindingVersion, outcome: 'success', turnMessageId: 'late' })
        expect(roundRow(h, r2.roundId).status).toBe('sent')
        // A ready with the right round but the wrong version is ignored too.
        await h.s.onReady({ sessionId: cs, roundId: r2.roundId, bindingVersion: r2.bindingVersion + 1, outcome: 'success', turnMessageId: 'x' })
        expect(roundRow(h, r2.roundId).status).toBe('sent')
        // A ready without a round (the user typed) does not settle it either.
        await h.s.onReady({ sessionId: cs, roundId: null, bindingVersion: r2.bindingVersion, outcome: 'success', turnMessageId: 'u' })
        expect(roundRow(h, r2.roundId).status).toBe('sent')
    })

    test('no ack in 25s → resend with the same roundId; the CLI ledger runs it once', async () => {
        const { h, cs } = await withClone()
        const r1 = h.runner.lastRound(cs)
        h.clock.advance(26_000)
        const rep = await h.s.tick()
        expect(rep.resent).toBe(1)
        expect(h.runner.session(cs).injectCalls).toBe(2)
        expect(h.runner.session(cs).rounds).toHaveLength(1) // executed once
        expect(roundRow(h, r1.roundId).attempts).toBe(2)
        await h.s.onRoundAck(cs, r1.roundId, r1.bindingVersion, 'running')
        expect(roundRow(h, r1.roundId).status).toBe('running')
    })

    test('after 3 sends the ledger decides: still received → wait for the ready, no more injects; unknown while offline → wait, then the same roundId after the reconnect', async () => {
        const { h, cs } = await withClone()
        const r1 = h.runner.lastRound(cs)
        for (let i = 0; i < 2; i++) {
            h.clock.advance(26_000)
            await h.s.tick()
        }
        expect(roundRow(h, r1.roundId).attempts).toBe(3)
        const calls = h.runner.session(cs).injectCalls
        h.clock.advance(26_000)
        await h.s.tick()
        await h.s.drain()
        // Still only received after maxSendAttempts sends: no more injects, it waits for its ready
        // (bounded at maxSendAttempts + 1); the 72-hour backstop settles it if it never comes.
        expect(roundRow(h, r1.roundId).status).toBe('sent')
        expect(h.runner.session(cs).injectCalls).toBe(calls)

        const { h: h2, cs: cs2 } = await withClone()
        const r = h2.runner.lastRound(cs2)
        // The inject never reached and the session went offline.
        h2.runner.session(cs2).ledger.delete(r.roundId)
        h2.runner.session(cs2).rounds.pop()
        h2.runner.session(cs2).presence = 'offline'
        h2.db.query(`UPDATE line_rounds SET status = 'claimed', attempts = 1, lease_until = 0 WHERE id = ?`).run(r.roundId)
        h2.clock.advance(60 * 60_000)
        await h2.s.tick()
        await h2.s.tick()
        expect(roundRow(h2, r.roundId).status).toBe('claimed') // waits; no uncertain, no new session
        expect(roundRow(h2, r.roundId).attempts).toBe(1) // offline spends no attempt
        expect(h2.runner.spawns).toHaveLength(1)
        // Back online: the same roundId goes out again.
        h2.runner.session(cs2).presence = 'idle'
        h2.clock.advance(26_000)
        await h2.s.tick()
        await h2.s.drain()
        expect(h2.runner.lastRound(cs2).roundId).toBe(r.roundId)
    })

    test('unknown to an online CLI: resend on the same id until maxSendAttempts, then uncertain with a notice; the queue backstop still settles', async () => {
        const { h, cs, main } = await withClone()
        const r = h.runner.lastRound(cs)
        h.runner.session(cs).ledger.delete(r.roundId)
        h.runner.session(cs).rounds.pop()
        // Below the attempts: resent with the same id.
        h.db.query(`UPDATE line_rounds SET attempts = 1, lease_until = 0 WHERE id = ?`).run(r.roundId)
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.lastRound(cs).roundId).toBe(r.roundId)
        // The CLI loses it again and the attempts are used up: uncertain on the same id, the sender is told.
        h.runner.session(cs).ledger.delete(r.roundId)
        h.db.query(`UPDATE line_rounds SET attempts = 3, lease_until = 0 WHERE id = ?`).run(r.roundId)
        await h.s.tick()
        await h.s.drain()
        expect(roundRow(h, r.roundId).status).toBe('uncertain')
        const notice = h.runner.lastRound(main.id).items[0]!
        expect(notice.kind).toBe('notice')
        expect(notice.text).toContain('Not sure')
        await h.s.resolveUncertain(r.roundId, 'retry')
        expect(roundRow(h, r.roundId).status).toBe('resolved')

        // The monitor's 72-hour backstop (queue.settle) settles a sent round that is still waiting.
        const { h: h2, cs: cs2 } = await withClone()
        const r2 = h2.runner.lastRound(cs2)
        h2.runner.session(cs2).ledger.delete(r2.roundId)
        const q = h2.db.query<{ id: string }, [string]>('SELECT id FROM line_queue WHERE round_id = ?').get(r2.roundId)!
        expect(await h2.s.settleQueueItem(q.id)).toBe('uncertain')
        expect(roundRow(h2, r2.roundId).status).toBe('uncertain')
    })

    test('a late ready for an uncertain round resolves it; a replacement from a session the line left stops the new session', async () => {
        const { h, cs } = await withClone()
        const r = h.runner.lastRound(cs)
        h.runner.session(cs).ledger.delete(r.roundId)
        const q = h.db.query<{ id: string }, [string]>('SELECT id FROM line_queue WHERE round_id = ?').get(r.roundId)!
        await h.s.settleQueueItem(q.id)
        expect(roundRow(h, r.roundId).status).toBe('uncertain')
        h.runner.session(cs).presence = 'idle'
        await h.s.onReady({ sessionId: cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'late' })
        expect(roundRow(h, r.roundId).status).toBe('resolved')
        expect(h.s.store.queueItem(q.id)!.status).toBe('completed')

        const other = h.runner.add()
        await h.s.onSessionReplaced(cs, other.id, 'account') // the line moves to `other`
        const stray = h.runner.add()
        await h.s.onSessionReplaced(cs, stray.id, 'account') // a second, late replacement of the old session
        expect(stray.archived).toBe(true)
        expect(h.runner.session(other.id).archived).toBe(false)
    })

    test('#15 concurrent claimers (two dispatches + a tick + a post) produce at most one active round', async () => {
        const { h, M, clone, cs } = await withClone()
        await h.turn(cs)
        h.runner.session(cs).presence = 'busy'
        for (let i = 0; i < 5; i++) await h.s.post(M, { requestId: `m${i}`, to: [clone.lineId], kind: 'message', text: `m${i}`, workLineId: clone.lineId })
        h.runner.session(cs).presence = 'idle'
        await Promise.all([h.s.dispatch(clone.lineId), h.s.dispatch(clone.lineId), h.s.tick(), h.s.onSessionIdle(cs)])
        await h.s.drain()
        const active = h.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM line_rounds WHERE status IN ('claimed','sent','running')`).get()!
        expect(active.n).toBe(1)
        expect(h.runner.lastRound(cs).items).toHaveLength(5) // one batch
    })

    test('batches are bounded by maxBatch', async () => {
        const { h, M, clone, cs } = await withClone({ maxBatch: 2 })
        await h.turn(cs)
        h.runner.session(cs).presence = 'busy'
        for (let i = 0; i < 5; i++) await h.s.post(M, { requestId: `m${i}`, to: [clone.lineId], kind: 'message', text: `m${i}`, workLineId: clone.lineId })
        await h.s.onSessionIdle(cs) // still busy → nothing
        h.runner.session(cs).presence = 'idle'
        await h.s.onSessionIdle(cs)
        const { items } = h.runner.lastRound(cs)
        expect(items.map((i) => i.text.split(BACKGROUND_MARK)[0]!)).toEqual(['m0', 'm1'])
        // The three over the bound wait, and are shown under the words (behind.ts).
        expect(items[0]!.text).toBe('m0')
        expect(items[1]!.text).toContain('又发了 3 条')
        expect(h.s.store.pendingFor(clone.lineId).map((q) => q.text)).toEqual(['m2', 'm3', 'm4'])
    })

    test('a failed turn marks its items failed and tells the sender', async () => {
        const { h, cs, main } = await withClone()
        await h.turn(cs, 'failed')
        expect(h.runner.lastRound(main.id).items[0]!.kind).toBe('notice')
    })
})

describe('bindings and session replacement', () => {
    test('account switch: the old session can no longer act; a running round becomes uncertain', async () => {
        const { h, cs, clone } = await withClone()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
        const old = h.s.actorForSession(cs)!
        const fresh = h.runner.add()
        await h.s.onSessionReplaced(cs, fresh.id, 'account')
        expect(h.s.line(clone.lineId)!.current_session_id).toBe(fresh.id)
        await expect(h.s.deliver(old, { requestId: 'd', text: 'x' })).rejects.toMatchObject({ code: 'stale_binding' })
        expect(roundRow(h, r.roundId).status).toBe('uncertain')
        const now = h.s.actorForSession(fresh.id)!
        expect(now.kind === 'line' && now.bindingVersion).toBe(2)
    })

    test('account switch after a quota refusal with no tools run → the items go to the new session', async () => {
        const { h, cs, clone } = await withClone()
        const r = h.runner.lastRound(cs)
        const fresh = h.runner.add()
        await h.s.onSessionReplaced(cs, fresh.id, 'account', { refusedRoundId: r.roundId, executedTools: false })
        await h.s.drain()
        expect(roundRow(h, r.roundId).status).toBe('aborted')
        const again = h.runner.lastRound(fresh.id)
        expect(again.items[0]!.text).toBe('job')
        expect(again.bindingVersion).toBe(2)
        void clone
    })

    test('compaction: the round moves with the session and the CLI\'s ready (old version) still settles it', async () => {
        const { h, cs, clone } = await withClone()
        const r = h.runner.lastRound(cs)
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'compact')
        expect(roundRow(h, r.roundId).session_id).toBe(next.id)
        next.presence = 'idle'
        await h.s.onReady({ sessionId: next.id, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'm' })
        expect(roundRow(h, r.roundId).status).toBe('completed')
        void clone
    })
})

describe('spawn operations', () => {
    test('#13 hub killed between spawn and bind: runner reconnect binds the live session; no double start', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        // Simulate the crash: the spawn outbox row runs on the runner, but the scheduler never adopts.
        const orig = h.runner.spawn.bind(h.runner)
        let spawned = ''
        h.runner.spawn = async (req) => {
            const res = await orig(req)
            spawned = res.sessionId
            throw new Error('hub died before bind')
        }
        const c = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        expect(h.s.line(c.lineId)!.status).toBe('opening')
        h.runner.spawn = orig
        // A restarted hub: same db, new scheduler. The runner reports its live sessions.
        const s2 = new LineScheduler(h.kernel)
        // The op failed in the first hub; a reconnect still adopts the live session of the latest attempt.
        h.db.query(`UPDATE spawn_operations SET status = 'requested' WHERE line_id = ?`).run(c.lineId)
        await s2.onRunnerReconnect('default', await h.runner.listAlive())
        await s2.drain()
        expect(s2.line(c.lineId)!.current_session_id).toBe(spawned)
        expect(h.runner.spawns).toHaveLength(1)
        expect(h.runner.lastRound(spawned).items[0]!.text).toBe('job')
    })

    test('a session from an abandoned attempt is stopped, not bound', async () => {
        const h = await linesHarness({ spawnLeaseMs: 1000 })
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const orig = h.runner.spawn.bind(h.runner)
        let firstOp = ''
        let answerFirst: (sessionId: string) => void = () => {}
        h.runner.spawn = async (req) => {
            firstOp = req.operationId
            return new Promise((r) => (answerFirst = (sessionId) => r({ sessionId: sessionId as never }))) // slow runner
        }
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        expect(h.s.line(c.lineId)!.status).toBe('opening') // the caller is not blocked by the spawn
        h.runner.spawn = orig
        h.clock.advance(2000)
        await h.s.tick() // abandons attempt 1, requests attempt 2
        for (let i = 0; i < 50 && !h.s.line(c.lineId)!.current_session_id; i++) await new Promise((r) => setTimeout(r, 2))
        expect(h.s.line(c.lineId)!.status).toBe('running')
        const bound = h.s.line(c.lineId)!.current_session_id!
        // Now the first attempt's session shows up late.
        const ghost = h.runner.add(firstOp)
        answerFirst(ghost.id)
        await h.s.drain()
        expect(ghost.archived).toBe(true)
        expect(h.s.line(c.lineId)!.current_session_id).toBe(bound)
        expect(h.db.query<{ status: string }, [string]>('SELECT status FROM spawn_operations WHERE id = ?').get(firstOp)!.status).toBe('abandoned')
    })

    test('three failed spawns fail the line and tell the parent', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        h.runner.failSpawns = 3
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.tick()
        expect(h.runner.spawns).toHaveLength(1) // backoff: no retry within 1 min
        h.clock.advance(60_000)
        await h.s.tick() // attempt 2
        h.clock.advance(5 * 60_000)
        await h.s.tick() // attempt 3
        h.clock.advance(10 * 60_000)
        const rep = await h.s.tick()
        expect(rep.linesFailed).toBe(1)
        expect(h.s.line(c.lineId)!.status).toBe('failed')
        expect(h.runner.lastRound(main.id).items[0]!.text).toContain('could not start')
    })

    // 12-25: the checks of four accounts took longer than the lease; the op and the card said only 「lease expired」.
    test('a start that fails after its lease ran out keeps the real reason, on the op and in the fault', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const late: ((e: Error) => void)[] = []
        h.runner.spawn = () => new Promise((_, reject) => late.push(reject))
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        const errors = () => h.db.query<{ status: string; error: string | null }, [string]>('SELECT status, error FROM spawn_operations WHERE line_id = ? ORDER BY attempt').all(c.lineId)
        const settle = () => new Promise((r) => setTimeout(r, 5))
        await settle()
        // Minutes pass until the op is given up; its answer comes after that. The third never answers.
        const until = async (done: () => boolean) => {
            for (let i = 0; i < 40 && !done(); i++) {
                h.clock.advance(30_000)
                void h.s.tick()
                await settle()
            }
            expect(done()).toBe(true)
        }
        for (const n of [0, 1]) {
            await until(() => errors()[n]?.status === 'abandoned')
            expect(errors()[n]!.error).toBe('lease expired')
            late[n]!(new Error('a1: 账号检查没跑完：15 秒内没有结果，机器可能太忙'))
            await settle()
            expect(errors()[n]).toEqual({ status: 'abandoned', error: 'lease expired: Error: a1: 账号检查没跑完：15 秒内没有结果，机器可能太忙' })
        }
        await until(() => h.s.line(c.lineId)!.status === 'failed')
        // The card still says why the two before it failed.
        expect(errors()[2]).toEqual({ status: 'abandoned', error: 'lease expired' })
        const [fault] = listItems(h.kernel, { status: 'open', limit: 10, kind: 'fault' }).items
        expect((fault!.payload as { detail: string }).detail).toContain('机器可能太忙')
    })

    test('an offline line keeps its queue; line.revive starts a new session (single flight) that takes it', async () => {
        const { h, M, clone, cs } = await withClone()
        await h.turn(cs)
        h.runner.session(cs).presence = 'offline'
        await h.s.post(M, { requestId: 'later', to: [clone.lineId], kind: 'message', text: 'wake up', workLineId: clone.lineId })
        await h.s.tick()
        expect(h.runner.spawns).toHaveLength(1) // no automatic revive
        expect(await h.s.reviveLine(clone.lineId)).toBe(true)
        expect(await h.s.reviveLine(clone.lineId)).toBe(false) // a spawn is already on its way
        await h.s.drain()
        const now = h.s.line(clone.lineId)!.current_session_id!
        expect(now).not.toBe(cs)
        expect(h.runner.lastRound(now).items[0]!.text).toBe('wake up')
        expect(h.db.query<{ reason: string }, [string]>('SELECT reason FROM line_bindings WHERE line_id = ? AND unbound_at IS NULL').get(clone.lineId)!.reason).toBe('wake')
    })

    describe('a session that says it is busy with no round on it', () => {
        const MIN = 60_000
        const failedWakes = (h: Awaited<ReturnType<typeof linesHarness>>) => h.db.query<{ data: string }, []>("SELECT data FROM line_events WHERE type = 'heal'").all().map((r) => JSON.parse(r.data) as unknown)
        async function falseBusy() {
            const x = await withClone()
            await x.h.turn(x.cs)
            x.h.runner.session(x.cs).presence = 'busy'
            x.h.runner.busyFrom.set(x.cs, x.h.clock.now())
            const before = x.h.runner.lastRound(x.cs).roundId
            const post = (id: string) => x.h.s.post(x.M, { requestId: id, to: [x.clone.lineId], kind: 'message', text: id, workLineId: x.clone.lineId })
            return { ...x, before, post }
        }

        test('gets words at once when it said so for 35 minutes and did nothing', async () => {
            const { h, cs, before, post } = await falseBusy()
            h.clock.advance(8 * 60 * MIN)
            await post('brief')
            await h.s.tick()
            expect(h.runner.lastRound(cs).roundId).not.toBe(before)
            expect(h.runner.lastRound(cs).items[0]!.text).toContain('brief')
            expect(h.runner.spawns).toHaveLength(1) // the same session, no second one beside it
        })

        test('is left alone while it may work on a turn of its own; a wake that changed nothing is written down as failed, once', async () => {
            const { h, clone, cs, before, post } = await falseBusy()
            await post('brief')
            h.clock.advance(11 * MIN)
            await h.s.tick()
            expect(await h.s.wakeLine(clone.lineId, 'waiting', 'ob1')).toBe(false)
            expect(await h.s.wakeLine(clone.lineId, 'waiting', 'ob1')).toBe(false)
            expect(h.runner.lastRound(cs).roundId).toBe(before)
            expect(failedWakes(h)).toEqual([{ ruleKey: 'patrol.queue_wait', action: 'revive_line', target: `line:${clone.lineId}`, ok: false }])
            // A tool call is a sign of work: the 35 minutes begin again.
            h.kernel.events.append({ type: 'tool_call', lineId: clone.lineId as never, data: { sessionId: cs, tool: 'Bash', command: '' }, actor: 'system:v1' })
            h.clock.advance(30 * MIN)
            await h.s.tick()
            expect(h.runner.lastRound(cs).roundId).toBe(before)
            h.clock.advance(6 * MIN)
            expect(await h.s.wakeLine(clone.lineId, 'waiting', 'ob2')).toBe(true)
            expect(h.runner.lastRound(cs).roundId).not.toBe(before)
            expect(failedWakes(h)).toHaveLength(1)
        })

        test('only just busy, after hours of nothing: it is believed', async () => {
            const { h, cs, before, post } = await falseBusy()
            h.clock.advance(8 * 60 * MIN)
            h.runner.busyFrom.set(cs, h.clock.now())
            await post('brief')
            await h.s.tick()
            expect(h.runner.lastRound(cs).roundId).toBe(before)
        })

        test('a round that runs is never doubled, however long it takes', async () => {
            const { h, clone, cs, before, post } = await falseBusy()
            h.runner.session(cs).presence = 'idle'
            await post('long work')
            const running = h.runner.lastRound(cs).roundId
            expect(running).not.toBe(before)
            await h.s.onRoundAck(cs, running, h.runner.lastRound(cs).bindingVersion, 'running')
            h.runner.session(cs).presence = 'busy'
            await post('more')
            h.clock.advance(5 * 60 * MIN)
            await h.s.tick()
            expect(await h.s.wakeLine(clone.lineId, 'waiting', 'ob1')).toBe(false)
            expect(h.runner.lastRound(cs).roundId).toBe(running)
        })
    })

})

describe('restart recovery', () => {
    test('#18-style: a claimed round left by a crash is sent again with its own roundId', async () => {
        const { h, M, clone, cs } = await withClone()
        await h.turn(cs)
        h.runner.injectDown.add(cs)
        await h.s.post(M, { requestId: 'p', to: [clone.lineId], kind: 'message', text: 'after crash', workLineId: clone.lineId })
        const claimed = h.db.query<{ id: string; status: string }, []>(`SELECT id, status FROM line_rounds WHERE status IN ('claimed','sent')`).get()!
        expect(claimed.status).toBe('claimed')
        h.runner.injectDown.delete(cs)
        const s2 = new LineScheduler(h.kernel)
        const rep = await s2.recover()
        expect(rep.resent).toBe(1)
        expect(h.runner.lastRound(cs).roundId).toBe(claimed.id as never)
    })

    test('outbox rows that failed are retried with backoff', async () => {
        const { h, M, clone, cs } = await withClone()
        const orig = h.runner.archive.bind(h.runner)
        let fails = 1
        h.runner.archive = async (id) => {
            if (fails-- > 0) throw new Error('runner offline')
            return orig(id)
        }
        await h.s.update(M, { requestId: 'x', lineId: clone.lineId, action: 'close' })
        expect(h.runner.session(cs).archived).toBe(false)
        h.clock.advance(1_500)
        expect(await h.s.drainOutbox()).toBe(1)
        await h.s.drain()
        expect(h.runner.session(cs).archived).toBe(true)
    })
})

describe('line state machine and permissions', () => {
    test('depth: a fourth level of work lines is refused; light lines are not counted', async () => {
        const { h, cs } = await withClone()
        const C1 = h.s.actorForSession(cs)!
        const c2 = await h.u.spawnClone(C1, { requestId: 'c2', task: 'x' })
        await h.s.drain()
        const s2 = h.s.line(c2.lineId)!.current_session_id!
        const c3 = await h.u.spawnClone(h.s.actorForSession(s2)!, { requestId: 'c3', task: 'x' })
        await h.s.drain()
        const s3 = h.s.line(c3.lineId)!.current_session_id!
        expect(h.s.line(c3.lineId)!.depth).toBe(3)
        await expect(h.u.spawnClone(h.s.actorForSession(s3)!, { requestId: 'c4', task: 'x' })).rejects.toMatchObject({ code: 'depth_exceeded' })
        const other = h.runner.add()
        await h.u.ensureEmployeeMain('B', other.id)
        const ask = await h.u.ask(h.s.actorForSession(s3)!, { requestId: 'q', to: 'employee/B', text: 'help' })
        expect(h.s.line(ask.lineId)!.depth).toBe(3)
    })

    test('one main line per employee; resident lines stay running after a delivery', async () => {
        const h = await linesHarness()
        const a = h.runner.add()
        const ml = await h.u.ensureEmployeeMain('E', a.id)
        await expect(h.s.open({ kind: 'system', component: 't' }, { kind: 'main', requestId: 'dup', employeeId: 'E', parentId: null, sessionId: h.runner.add().id })).rejects.toMatchObject({ code: 'conflict' })
        await h.s.deliver(h.s.actorForSession(a.id)!, { requestId: 'd', text: 'daily report' })
        expect(h.s.line(ml)!.status).toBe('running')
        const inbox = h.db.query<{ kind: string }, []>('SELECT kind FROM inbox_items').all()
        expect(inbox.map((i) => i.kind)).toEqual(['delivery']) // upstream is the user → inbox (D3)
    })

    test('invalid transitions are refused; a line with open children cannot close itself without force', async () => {
        const { h, M, clone, cs } = await withClone()
        await expect(h.s.update(M, { requestId: 'a', lineId: clone.lineId, action: 'accept' })).rejects.toMatchObject({ code: 'invalid_transition' })
        const C = h.s.actorForSession(cs)!
        await h.u.spawnClone(C, { requestId: 'kid', task: 'k' })
        await expect(h.s.update(C, { requestId: 'self', lineId: clone.lineId, action: 'close' })).rejects.toMatchObject({ code: 'invalid_transition' })
        await h.s.update(C, { requestId: 'self2', lineId: clone.lineId, action: 'close', force: true })
        expect(h.s.line(clone.lineId)!.status).toBe('closed')
    })

    test('a line cannot pause or post for a line outside its subtree', async () => {
        const h = await linesHarness()
        const a = h.runner.add()
        const b = h.runner.add()
        await h.u.ensureEmployeeMain('A', a.id)
        const bl = await h.u.ensureEmployeeMain('B', b.id)
        const A = h.s.actorForSession(a.id)!
        await expect(h.s.update(A, { requestId: 'p', lineId: bl, action: 'pause' })).rejects.toMatchObject({ code: 'forbidden' })
        await expect(h.s.post(A, { requestId: 'x', to: [bl], kind: 'message', text: 'hi', workLineId: bl })).rejects.toMatchObject({ code: 'forbidden' })
    })

    test('#16 pause racing a spawn: the returning session is stopped; resume starts a new one', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        const ml = await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const orig = h.runner.spawn.bind(h.runner)
        let release: () => void = () => {}
        h.runner.spawn = (req) => new Promise((r) => (release = () => r(orig(req))))
        const opening = h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        await new Promise((r) => setTimeout(r, 5))
        await h.s.update(M, { requestId: 'p', lineId: ml, action: 'pause' })
        release()
        const c = await opening
        await h.s.drain()
        // Pause cascades: the session that came back during the pause is stopped, not bound (s16).
        expect(h.s.line(c.lineId)!.current_session_id).toBeNull()
        h.runner.spawn = orig
        await h.s.update(M, { requestId: 'r', lineId: ml, action: 'resume' })
        await h.s.drain()
        const cs = h.s.line(c.lineId)!.current_session_id!
        expect(cs).toBeTruthy()
        expect(h.runner.session(cs).rounds).toHaveLength(1)
    })

    test('schedules are idempotent per slot', async () => {
        const h = await linesHarness()
        const a = await h.u.fireSchedule({ scheduleId: 'daily', slotAt: 100, mode: 'isolated', prompt: 'digest' })
        const b = await h.u.fireSchedule({ scheduleId: 'daily', slotAt: 100, mode: 'isolated', prompt: 'digest' })
        expect(a.skipped).toBe(false)
        expect(b.skipped === false && a.skipped === false && b.lineId === a.lineId).toBe(true)
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(1)
    })
})

describe('employee main lines (migration rule, on demand)', () => {
    test('a new employee gets a main line; it starts no session until work waits', async () => {
        const h = await linesHarness()
        const touched = await h.s.ensureEmployeeMainLines([{ id: 'E9', createdAt: 1 }])
        expect(touched).toEqual(['line-main-E9'])
        expect(await h.s.ensureEmployeeMainLines([{ id: 'E9', createdAt: 1 }])).toEqual([]) // idempotent
        const line = h.s.line('line-main-E9')!
        expect(line).toMatchObject({ kind: 'main', status: 'opening', current_session_id: null, upstream: 'system' })
        expect(JSON.parse(h.s.store.spec(line.id)!.coordinates)).toEqual({ employee: 'E9' })
        await h.s.tick()
        expect(h.runner.spawns).toHaveLength(0) // on demand
        // Work arrives: the next tick starts the main session and delivers.
        await h.s.post({ kind: 'user' }, { requestId: 'm', to: [line.id], kind: 'message', text: 'hello', workLineId: line.id })
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(1)
        const sid = h.s.line(line.id)!.current_session_id!
        expect(h.runner.lastRound(sid).items[0]!.text).toBe('hello')
    })

    test('a main line never fails for a spawn; a line a fault closed opens again', async () => {
        const h = await linesHarness()
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        const id = 'line-main-E'
        h.runner.failSpawns = 10
        await h.s.post({ kind: 'user' }, { requestId: 'm', to: [id], kind: 'message', text: 'hi', workLineId: id })
        for (const wait of [60_000, 5 * 60_000, 0]) {
            await h.s.tick()
            h.clock.advance(wait)
        }
        expect(h.s.line(id)!.status).toBe('opening') // not failed
        expect(h.runner.spawns).toHaveLength(3) // backoff 1 min, 5 min; the next waits 10 min
        h.clock.advance(11 * 60_000)
        h.runner.failSpawns = 0
        await h.s.tick()
        await h.s.drain()
        expect(h.s.line(id)!.status).toBe('running')

        // Repair: a main line that ended failed (a trial instance). failed is terminal in
        // LINE_STATE_MACHINE, so a new main line takes the slot under a new id; the old one stays failed.
        h.db.query(`UPDATE work_lines SET status = 'failed', current_session_id = NULL WHERE id = ?`).run(id)
        h.s.store.releaseSlot(id)
        const [fresh] = await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        expect(fresh).not.toBe(id)
        expect(fresh!.startsWith(`${id}-`)).toBe(true)
        expect(h.s.line(fresh!)!.status).toBe('opening')
        expect(h.s.line(id)!.status).toBe('failed')
        expect(h.s.store.slotLine('default', 'E', 'main')).toBe(fresh)
    })
})

describe('chaos 9–20 fixes', () => {
    test('#16a a pause that lands between line_open and spawn holds the spawn; resume starts it once', async () => {
        const h = await linesHarness({ eagerDispatch: false, spawnLeaseMs: 1000 })
        const main = h.runner.add()
        const ml = await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const c = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        await h.s.update(M, { requestId: 'p', lineId: ml, action: 'pause' })
        await h.s.startSpawn(h.s.store.activeSpawn(c.lineId)!.id) // the outbox row runs while paused
        h.clock.advance(5000)
        await h.s.tick()
        expect(h.runner.spawns).toHaveLength(0)
        expect(h.s.line(c.lineId)!.current_session_id).toBeNull()
        expect(h.s.store.activeSpawn(c.lineId)!.status).toBe('requested') // held, not abandoned by the lease
        await h.s.update(M, { requestId: 'r', lineId: ml, action: 'resume' })
        const op = h.s.store.activeSpawn(c.lineId)!
        await h.s.startSpawn(op.id)
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(1)
        expect(op.attempt).toBe(1) // a pause does not spend an attempt
        expect(h.s.line(c.lineId)!.current_session_id).toBeTruthy()
    })

    test('#16 a spawn handed to the runner before the parent paused is stopped when it returns; resume starts the clone once', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        const ml = await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const orig = h.runner.spawn.bind(h.runner)
        let release: () => void = () => {}
        h.runner.spawn = (req) => new Promise((r) => (release = () => r(orig(req)))) // machine offline: the runner answers later
        const c = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        await new Promise((r) => setTimeout(r, 5))
        await h.s.update(M, { requestId: 'p', lineId: ml, action: 'pause' })
        release() // the machine is back during the pause
        await h.s.drain()
        await new Promise((r) => setTimeout(r, 5))
        await h.s.drain()
        expect(h.s.line(c.lineId)!.current_session_id).toBeNull()
        const first = [...h.runner.sessions.values()].find((x) => x.operationId === h.runner.spawns[0]!.operationId)!
        expect(first.archived).toBe(true) // stopped, never bound
        expect(first.rounds).toHaveLength(0)
        h.runner.spawn = orig
        await h.s.update(M, { requestId: 'r', lineId: ml, action: 'resume' })
        await h.s.drain()
        const cs = h.s.line(c.lineId)!.current_session_id!
        expect(cs).toBeTruthy()
        expect(cs).not.toBe(first.id)
        expect(h.runner.lastRound(cs).items[0]!.text).toBe('job')
        expect([...h.runner.sessions.values()].filter((x) => !x.archived && x.id !== main.id)).toHaveLength(1)
    })

    test('#12b the runner no longer lists a session: a started round goes uncertain and the sender hears of it', async () => {
        const { h, cs, clone, main } = await withClone()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
        h.runner.sessions.delete(cs) // kill -9: gone for good
        await h.s.onRunnerReconnect('default', await h.runner.listAlive())
        await h.s.drain()
        expect(roundRow(h, r.roundId).status).toBe('uncertain')
        expect(h.runner.lastRound(main.id).items.some((i) => i.kind === 'notice' && i.text.includes('Not sure'))).toBe(true)
        // The line may get a new session, but the uncertain work is not replayed on it.
        const ns = h.s.line(clone.lineId)!.current_session_id
        expect(ns).not.toBe(cs)
        if (ns) expect(h.runner.session(ns).rounds).toHaveLength(0)
    })

    test('#12b (F6) a dead session whose ledger says done: the round completes, no uncertain notice', async () => {
        const { h, cs, main } = await withClone()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
        const dead = h.runner.session(cs)
        dead.ledger.set(r.roundId, 'done')
        dead.presence = 'offline' // not in the alive list, but its ledger file is still readable
        const noticesBefore = h.runner.session(main.id).rounds.length
        await h.s.onRunnerReconnect('default', await h.runner.listAlive())
        await h.s.drain()
        expect(roundRow(h, r.roundId).status).toBe('completed')
        expect(h.runner.session(main.id).rounds.slice(noticesBefore).flatMap((x) => x.items).some((i) => i.text.includes('Not sure'))).toBe(false)
    })

    test('#12b a round the dead session never started goes back to pending on a new session', async () => {
        const { h, cs, clone } = await withClone()
        const r = h.runner.lastRound(cs)
        h.clock.advance(3 * 60_000) // it lived a while: not a failed start
        h.runner.sessions.delete(cs)
        await h.s.onRunnerReconnect('default', await h.runner.listAlive())
        await h.s.drain()
        expect(roundRow(h, r.roundId).status).toBe('aborted')
        const ns = h.s.line(clone.lineId)!.current_session_id!
        expect(ns).toBeTruthy()
        expect(ns).not.toBe(cs)
        expect(h.runner.lastRound(ns).items[0]!.text).toBe('job')
    })

    test('reminders: none to an offline session, at most one unread per line', async () => {
        const { h, cs, clone } = await withClone()
        await h.turn(cs)
        const reminders = () => h.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM line_queue WHERE destination_line_id = ? AND kind = 'notice'`).get(clone.lineId)!.n
        h.runner.session(cs).presence = 'busy' // busy: the reminder waits unread
        await h.s.remind(clone.lineId, 'no progress', 'r1')
        await h.s.remind(clone.lineId, 'no progress', 'r2')
        expect(reminders()).toBe(1)
        h.runner.session(cs).presence = 'offline'
        h.db.query(`UPDATE line_queue SET status = 'completed' WHERE destination_line_id = ? AND kind = 'notice'`).run(clone.lineId)
        await h.s.remind(clone.lineId, 'no progress', 'r3')
        expect(reminders()).toBe(1)
    })
})

describe('MATEMIND_LINES_AUTOSPAWN_DISABLED and spawn backoff (246 spawns in 30 s without it)', () => {
    const MIN = 60_000

    test('switch on: 17 migrated main lines start nothing; only work the user hands over starts its line', async () => {
        const h = await linesHarness()
        h.kernel.flags.linesAutospawnDisabled = true
        const employees = Array.from({ length: 17 }, (_, i) => ({ id: `E${i}`, createdAt: 1 }))
        await h.s.ensureEmployeeMainLines(employees)
        // A system notice and a reminder wait on two main lines: still no session.
        await h.s.remind('line-main-E0', 'no progress', 'r1')
        await h.s.post({ kind: 'system', component: 'test' } as never, { requestId: 'sys', to: ['line-main-E1'], kind: 'message', text: 'system work', workLineId: 'line-main-E1' })
        for (let i = 0; i < 5; i++) {
            await h.s.tick()
            h.clock.advance(MIN)
        }
        expect(h.runner.spawns).toHaveLength(0)
        expect(await h.s.reviveLine('line-main-E1')).toBe(false) // revive starts nothing either
        // The user hands one employee a job on the web: that line, and only it, starts.
        await h.s.post({ kind: 'user' }, { requestId: 'u', to: ['line-main-E2'], kind: 'message', text: 'please do X', workLineId: 'line-main-E2' })
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns.map((x) => x.lineId as string)).toEqual(['line-main-E2'])
        // The working employee may still open a clone (an explicit request of a running line).
        const sid = h.s.line('line-main-E2')!.current_session_id!
        await h.u.spawnClone(h.s.actorForSession(sid)!, { requestId: 'c', task: 'sub job' })
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(2)
    })

    test('switch on: a line opened by the system or a rule starts no session; the drill executor still does', async () => {
        const h = await linesHarness()
        h.kernel.flags.linesAutospawnDisabled = true
        h.kernel.executors.register('drill', h.runner)
        const sys = await h.s.open({ kind: 'system', component: 'test' } as never, { requestId: 'o1', kind: 'run', upstream: 'system', brief: 'x', message: { text: 'go', kind: 'trigger' } } as never)
        await h.s.drain()
        expect(h.s.line(sys.lineId)!.current_session_id).toBeNull()
        const drill = await h.s.open({ kind: 'system', component: 'test' } as never, { requestId: 'o2', kind: 'run', upstream: 'system', brief: 'x', placement: { agent: 'drill' }, message: { text: 'go', kind: 'trigger' } } as never)
        await h.s.drain()
        expect(h.s.line(drill.lineId)!.current_session_id).toBeTruthy()
        expect(h.runner.spawns).toHaveLength(1)
    })

    test('backoff: a failing spawn waits 1 min, 5 min, 10 min; after 5 failures in a row the line is held with a fault', async () => {
        const h = await linesHarness()
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        h.runner.failSpawns = 1000
        await h.s.post({ kind: 'user' }, { requestId: 'm', to: ['line-main-E'], kind: 'message', text: 'hi', workLineId: 'line-main-E' })
        // 30 s of 1-second ticks: without it there were 246 tries here.
        for (let i = 0; i < 30; i++) {
            await h.s.tick()
            h.clock.advance(1000)
        }
        expect(h.runner.spawns.length).toBeLessThanOrEqual(2)
        // Two hours later the line still tried at most every 10 minutes.
        const before = h.runner.spawns.length
        for (let i = 0; i < 120; i++) {
            await h.s.tick()
            h.clock.advance(MIN)
        }
        const tries = h.runner.spawns.length - before
        expect(h.runner.spawns.length).toBe(5) // 1 + after 1, 5, 10, 10 min; then it stops
        expect(tries).toBe(4)
        expect(h.s.line('line-main-E')!.status).toBe('opening') // a main line never fails
        expect(h.s.isPaused('line-main-E')).toBe(true) // held: reason spawn_failed
        const faults = h.db.query<{ kind: string; line_id: string }, []>(`SELECT kind, line_id FROM inbox_items WHERE kind = 'fault'`).all()
        expect(faults).toEqual([{ kind: 'fault', line_id: 'line-main-E' }])
        expect(listItems(h.kernel, { status: 'open', limit: 10, kind: 'fault' }).items.map((i) => i.payload)).toMatchObject([{ ruleKey: 'spawn_failed', target: 'line-main-E' }])
        // Resume (the user fixed the machine) lifts the hold; the next spawn works.
        h.runner.failSpawns = 0
        await h.s.update({ kind: 'user' }, { requestId: 'r', lineId: 'line-main-E', action: 'resume' })
        await h.s.tick()
        await h.s.drain()
        expect(h.s.line('line-main-E')!.status).toBe('running')
    })

    test('switch on: the three hand-over entries start a session — compose, itemAssign, scheduleRunNow; a plain resume does not', async () => {
        const h = await linesHarness()
        h.kernel.flags.linesAutospawnDisabled = true
        const USER = { kind: 'user' } as const
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        // itemCreate (draft) → a plain resume starts nothing; itemAssign (handedByUser) does.
        const a = await h.s.open(USER, { requestId: 'i1', kind: 'task', parentId: 'line-main-E', upstream: 'user', employeeId: 'E', brief: 'job A', pauseReason: 'draft', message: { text: 'job A' } } as never)
        const b = await h.s.open(USER, { requestId: 'i2', kind: 'task', parentId: 'line-main-E', upstream: 'user', employeeId: 'E', brief: 'job B', pauseReason: 'draft', message: { text: 'job B' } } as never)
        // The first message of a draft is the user's, but a draft is held: nothing starts.
        await h.s.tick()
        expect(h.runner.spawns).toHaveLength(0)
        // A resume that is not a hand-over (a system timer) starts nothing.
        const holdOf = (id: string) => h.s.store.activeHoldsOn([id])[0]!.id
        await h.s.update({ kind: 'system', component: 'test' } as never, { requestId: 'r1', lineId: b.lineId, action: 'resume', holdId: holdOf(b.lineId) })
        await h.s.drain()
        expect(h.runner.spawns.filter((x) => x.lineId === b.lineId)).toHaveLength(0)
        // itemAssign: the user hands it over.
        await h.s.update(USER, { requestId: 'r2', lineId: a.lineId, action: 'resume', holdId: holdOf(a.lineId), handedByUser: true })
        await h.s.drain()
        expect(h.runner.spawns.map((x) => x.lineId as string)).toEqual([a.lineId])
        // scheduleRunNow: an isolated run the user started by hand starts; a timed one does not.
        const timed = await h.u.fireSchedule({ scheduleId: 'sc', slotAt: 1, mode: 'isolated', prompt: 'digest' })
        const byHand = await h.u.fireSchedule({ scheduleId: 'sc', slotAt: -2, mode: 'isolated', prompt: 'digest', handedByUser: true })
        await h.s.tick()
        await h.s.drain()
        const started = h.runner.spawns.map((x) => x.lineId as string)
        expect(started).toContain((byHand as { lineId: string }).lineId)
        expect(started).not.toContain((timed as { lineId: string }).lineId)
    })

    test('on demand: releasing a trial pause on an idle main line starts nothing (switch off too)', async () => {
        const h = await linesHarness()
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        await h.s.update({ kind: 'user' }, { requestId: 'p', lineId: 'line-main-E', action: 'pause', reason: 'trial' })
        await h.s.update({ kind: 'user' }, { requestId: 'r', lineId: 'line-main-E', action: 'resume' })
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(0)
    })

    test('trial pause: a held main line is not repaired, revived or started', async () => {
        const h = await linesHarness()
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        const id = 'line-main-E'
        await h.s.update({ kind: 'user' }, { requestId: 'p', lineId: id, action: 'pause', reason: 'trial' })
        h.db.query(`UPDATE work_lines SET status = 'failed' WHERE id = ?`).run(id)
        h.s.store.releaseSlot(id)
        expect(await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])).toEqual([])
        expect(h.s.line(id)!.status).toBe('failed') // repair waits
        h.db.query(`UPDATE work_lines SET status = 'opening' WHERE id = ?`).run(id)
        await h.s.post({ kind: 'user' }, { requestId: 'm', to: [id], kind: 'message', text: 'hi', workLineId: id })
        for (let i = 0; i < 3; i++) {
            await h.s.tick()
            h.clock.advance(MIN)
        }
        expect(await h.s.reviveLine(id)).toBe(false)
        expect(h.runner.spawns).toHaveLength(0)
    })
})

describe('a session that ends (CLI exit) is let go; one that dies at start is a failed spawn (02:47 trial smoke)', () => {
    const MIN = 60_000

    test('a clone whose session dies right after start, 3 times: failed, the parent hears, the inbox has a fault', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const c = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        await h.s.drain()
        for (let i = 0; i < 3; i++) {
            const sid = h.s.line(c.lineId)!.current_session_id
            if (!sid) throw new Error(`round ${i}: no session; spawns=${JSON.stringify(h.db.query('SELECT attempt, status, error FROM spawn_operations').all())} line=${JSON.stringify(h.s.line(c.lineId))} pending=${h.s.store.pendingFor(c.lineId, 5).length}`)
            // Login expired: the CLI exits at once, before it acks the round.
            h.runner.session(sid).presence = 'offline'
            h.s.noteSessionEnded(sid!)
            h.clock.advance(31_000)
            await h.s.tick() // grace over: the session is gone, a failed spawn
            await h.s.drain()
            if (i < 2) {
                expect(h.s.line(c.lineId)!.status).toBe('running')
                h.clock.advance([MIN, 5 * MIN][i]!)
                await h.s.tick() // backoff over: revive (the brief waits)
                await h.s.drain()
            }
        }
        expect(h.s.line(c.lineId)!.status).toBe('failed')
        expect(h.runner.spawns).toHaveLength(3)
        expect(h.runner.lastRound(main.id).items.some((i) => i.text.includes('could not start'))).toBe(true)
        const faults = h.db.query<{ line_id: string }, []>(`SELECT line_id FROM inbox_items WHERE kind = 'fault'`).all()
        expect(faults).toEqual([{ line_id: c.lineId }])
    })

    test('a session-end followed by a replacement within the grace changes nothing', async () => {
        const { h, cs, clone } = await withClone()
        h.s.noteSessionEnded(cs)
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', { executedTools: false })
        h.clock.advance(31_000)
        await h.s.tick()
        expect(h.s.line(clone.lineId)!.current_session_id).toBe(next.id)
        expect(h.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM spawn_operations WHERE status = 'failed'`).get()!.n).toBe(0)
    })

    test('a session that worked and then exits: no failure; new work starts a new session', async () => {
        const { h, cs, clone, M } = await withClone()
        await h.turn(cs)
        h.clock.advance(5 * MIN)
        h.runner.session(cs).presence = 'offline'
        h.s.noteSessionEnded(cs)
        h.clock.advance(31_000)
        await h.s.tick()
        expect(h.s.line(clone.lineId)!.current_session_id).toBeNull()
        expect(h.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM spawn_operations WHERE status = 'failed'`).get()!.n).toBe(0)
        await h.s.post(M, { requestId: 'more', to: [clone.lineId], kind: 'message', text: 'one more thing', workLineId: clone.lineId })
        await h.s.tick()
        await h.s.drain()
        const ns = h.s.line(clone.lineId)!.current_session_id!
        expect(ns).toBeTruthy()
        expect(h.runner.lastRound(ns).items.at(-1)!.text).toContain('one more thing')
    })
})

describe('regression 01:14 trial instance: held opening lines never spawn, never close', () => {
    test('draft task, trial main and trial key lines: many ticks, repairs, revives and retries → 0 spawns, still opening', async () => {
        for (const autospawnOff of [false, true]) {
            const h = await linesHarness()
            h.kernel.flags.linesAutospawnDisabled = autospawnOff
            h.runner.failSpawns = 1000 // a runner that would fail every spawn, like the stopped one at 01:14
            const USER = { kind: 'user' } as const
            const employees = Array.from({ length: 3 }, (_, i) => ({ id: `E${i}`, createdAt: 1 }))
            await h.s.ensureEmployeeMainLines(employees)
            // trial pause on every main line, and a key line under trial
            for (const e of employees) await h.s.update(USER, { requestId: `t-${e.id}`, lineId: `line-main-${e.id}`, action: 'pause', reason: 'trial' })
            const key = await h.s.open(USER, { requestId: 'k', kind: 'key', upstream: 'user', employeeId: 'E0', slotKey: 'key:ops', pauseReason: 'trial', message: { text: 'daily ops' } } as never)
            // draft task lines (items) with their brief waiting, some under a main line
            const drafts: string[] = []
            for (let i = 0; i < 4; i++) {
                const d = await h.s.open(USER, { requestId: `d${i}`, kind: 'task', parentId: i % 2 ? 'line-main-E1' : null, upstream: 'user', employeeId: i % 2 ? 'E1' : null, brief: `item ${i}`, pauseReason: 'draft', message: { text: `item ${i}` } } as never)
                drafts.push(d.lineId)
            }
            // queued work on the held main lines (user messages and system notices)
            await h.s.post(USER, { requestId: 'm', to: ['line-main-E2'], kind: 'message', text: 'hello', workLineId: 'line-main-E2' })
            await h.s.remind('line-main-E0', 'no progress', 'r')
            const held = ['line-main-E0', 'line-main-E1', 'line-main-E2', key.lineId, ...drafts]
            for (let i = 0; i < 40; i++) {
                await h.s.tick()
                await h.s.ensureEmployeeMainLines(employees)
                for (const id of held) await h.s.reviveLine(id)
                await h.s.drain()
                h.clock.advance(15 * 60_000)
            }
            expect(h.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM spawn_operations').get()!.n).toBe(0)
            expect(h.runner.spawns).toHaveLength(0)
            for (const id of held) {
                expect(h.s.line(id)!.status).toBe('opening')
                expect(h.s.isPaused(id)).toBe(true)
            }
        }
    })
})

describe('a bound session that ended while the hub was down (no session-end event)', () => {
    test('the session layer probe reports it ended: after the grace the line lets it go (ledger decides the round)', async () => {
        const { h, cs, clone } = await withClone()
        h.clock.advance(5 * 60_000) // it lived a while
        // Hub restart: a new scheduler on the same db; the dead session never reconnects.
        const s2 = new LineScheduler(h.kernel)
        h.runner.session(cs).presence = 'offline'
        const ended = new Set([cs])
        s2.sessionEndedProbe = (sid) => ended.has(sid)
        await s2.tick() // probe notes it
        expect(s2.line(clone.lineId)!.current_session_id).toBe(cs)
        h.clock.advance(31_000)
        await s2.tick() // grace over: gone. Its ledger says 'received' after 5 min alive: uncertain, the parent hears.
        await s2.drain()
        expect(s2.line(clone.lineId)!.current_session_id).toBeNull()
        expect(h.db.query<{ status: string }, [string]>(`SELECT status FROM line_rounds WHERE destination_line_id = ? ORDER BY created_at DESC LIMIT 1`).get(clone.lineId)!.status).toBe('uncertain')
    })

    test('a live session that has not reconnected yet is left alone (probe false)', async () => {
        const { h, cs, clone } = await withClone()
        const s2 = new LineScheduler(h.kernel)
        h.runner.session(cs).presence = 'offline'
        s2.sessionEndedProbe = () => false
        for (let i = 0; i < 3; i++) {
            await s2.tick()
            h.clock.advance(60_000)
        }
        expect(s2.line(clone.lineId)!.current_session_id).toBe(cs)
    })
})

describe('pause rules (as decided: rule A)', () => {
    test('a line closed while paused archives its bound session; no session hangs on', async () => {
        const { h, cs, clone, M } = await withClone()
        await h.turn(cs)
        await h.s.update(M, { requestId: 'p', lineId: clone.lineId, action: 'pause', reason: 'user' })
        await h.s.update(M, { requestId: 'c', lineId: clone.lineId, action: 'close', reason: 'not needed' })
        await h.s.drain()
        expect(h.s.line(clone.lineId)!.status).toBe('closed')
        expect(h.runner.session(cs).archived).toBe(true)
        expect([...h.runner.sessions.values()].filter((x) => !x.archived && x.operationId)).toHaveLength(0)
    })
})

describe('a main line opened while the instance is frozen gets the trial hold too', () => {
    const USER = { kind: 'user' } as const
    async function frozen(n: number, holdAll = true) {
        const h = await linesHarness()
        const es = Array.from({ length: n }, (_, i) => ({ id: `E${i}`, createdAt: 1 }))
        await h.s.ensureEmployeeMainLines(es)
        for (const [i, e] of es.entries()) if (holdAll || i > 0) await h.s.update(USER, { requestId: `t-${e.id}`, lineId: `line-main-${e.id}`, action: 'pause', reason: 'trial' })
        return h
    }
    const trialHeld = (h: Awaited<ReturnType<typeof linesHarness>>, id: string) =>
        !!h.db.query(`SELECT 1 FROM line_pause_holds WHERE line_id = ? AND reason = 'trial' AND released_at IS NULL`).get(id)

    test('every other main line is trial-held: the supervisor added at boot is held; a user message starts nothing', async () => {
        const h = await frozen(3)
        await h.s.ensureEmployeeMainLines([{ id: 'SUP', createdAt: 2 }])
        expect(trialHeld(h, 'line-main-SUP')).toBe(true)
        await h.s.post(USER, { requestId: 'u', to: ['line-main-SUP'], kind: 'message', text: 'do this', workLineId: 'line-main-SUP' })
        for (let i = 0; i < 3; i++) {
            await h.s.tick()
            h.clock.advance(60_000)
        }
        expect(h.runner.spawns).toHaveLength(0)
    })

    test('a repaired main line is held too', async () => {
        const h = await frozen(2)
        await h.s.ensureEmployeeMainLines([{ id: 'X', createdAt: 2 }])
        await h.s.update(USER, { requestId: 'rx', lineId: 'line-main-X', action: 'resume' })
        h.db.query(`UPDATE work_lines SET status = 'failed' WHERE id = 'line-main-X'`).run()
        h.s.store.releaseSlot('line-main-X')
        const [fresh] = await h.s.ensureEmployeeMainLines([{ id: 'X', createdAt: 2 }])
        // T12: a new main line under a new id (failed is terminal).
        expect(h.s.line(fresh!)!.status).toBe('opening')
        expect(trialHeld(h, fresh!)).toBe(true)
    })

    test('not frozen (one main line runs free, or no main line yet): a new main line is not held', async () => {
        const h = await frozen(3, false)
        await h.s.ensureEmployeeMainLines([{ id: 'SUP', createdAt: 2 }])
        expect(trialHeld(h, 'line-main-SUP')).toBe(false)
        const fresh = await linesHarness()
        await fresh.s.ensureEmployeeMainLines([{ id: 'E0', createdAt: 1 }])
        expect(trialHeld(fresh, 'line-main-E0')).toBe(false)
    })
})
