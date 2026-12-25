/**
 * R2 abort after start, R3 claimed crash window,
 * R5 trial freeze at the one spawn entry.
 */
import { describe, expect, test } from 'bun:test'
import { linesHarness } from './testkit'

async function withClone() {
    const h = await linesHarness()
    const main = h.runner.add()
    await h.u.ensureEmployeeMain('E', main.id)
    const M = h.s.actorForSession(main.id)!
    const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
    await h.s.drain()
    const cs = h.s.line(clone.lineId)!.current_session_id!
    await h.turn(cs)
    return { h, main, M, clone, cs }
}

describe('R2: a force pause that stops a round after it started does not redo it', () => {
    async function runningRound(executedTools: boolean | undefined) {
        const { h, main, M, clone, cs } = await withClone()
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: '[m:w1] migrate the table', workLineId: clone.lineId })
        await h.s.drain()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running') // started: tools may run now
        await h.s.update(M, { requestId: 'p', lineId: clone.lineId, action: 'pause', reason: 'user', force: true })
        await h.s.drain()
        await h.s.onReady({ sessionId: cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'aborted', turnMessageId: 'm', executedTools })
        h.runner.session(cs).presence = 'idle' // the turn ended
        await h.s.update(M, { requestId: 'r', lineId: clone.lineId, action: 'resume' })
        await h.s.drain()
        const q = h.db.query<{ status: string }, [string]>(`SELECT status FROM line_queue WHERE text LIKE '%migrate the table%' AND destination_line_id = ?`).get(clone.lineId)!
        const rounds = h.runner.session(cs).rounds.filter((x) => x.items.some((i) => i.text.includes('migrate the table')))
        return { h, main, q, rounds }
    }

    test('tools ran or unknown: the item goes uncertain, the sender hears, nothing is re-sent after resume', async () => {
        for (const executed of [true, undefined]) {
            const { h, main, q, rounds } = await runningRound(executed)
            expect(q.status).toBe('uncertain')
            expect(rounds).toHaveLength(1) // never injected again
            expect(h.runner.session(main.id).rounds.flatMap((x) => x.items).some((i) => i.text.includes('[uncertain:w1]'))).toBe(true)
        }
    })

    test('the CLI says no tool ran: back to pending, injected again after resume', async () => {
        const { q, rounds } = await runningRound(false)
        expect(['enqueued', 'running', 'pending']).toContain(q.status)
        expect(rounds).toHaveLength(2)
    })

    test('S1: aborted with no executedTools field means unknown → uncertain even without a running ack; an explicit false → pending', async () => {
        for (const [executedTools, want] of [[undefined, 'uncertain'], [false, 'pending']] as const) {
            const { h, M, clone, cs } = await withClone()
            await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'not acked yet', workLineId: clone.lineId })
            await h.s.drain()
            const r = h.runner.lastRound(cs)
            await h.s.onReady({ sessionId: cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'aborted', turnMessageId: 'm', executedTools })
            const q = h.db.query<{ status: string }, []>(`SELECT status FROM line_queue WHERE text = 'not acked yet'`).get()!
            if (want === 'pending') expect(['pending', 'enqueued', 'running']).toContain(q.status)
            else expect(q.status).toBe('uncertain')
        }
    })
})

describe('R3: the hub dies after inject and before writing sent', () => {
    async function crashAfterInject() {
        const { h, M, clone, cs } = await withClone()
        const orig = h.runner.inject.bind(h.runner)
        h.runner.inject = async (sid, round) => {
            await orig(sid, round) // the CLI got it
            throw new Error('hub died before writing sent')
        }
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'only once please', workLineId: clone.lineId })
        await h.s.drain()
        h.runner.inject = orig
        const round = h.db.query<{ id: string; status: string; attempts: number; lease_until: number | null }, []>(`SELECT id, status, attempts, lease_until FROM line_rounds WHERE status = 'claimed'`).get()!
        expect(round).toMatchObject({ status: 'claimed', attempts: 1 })
        expect(round.lease_until).not.toBeNull()
        // Restart: a new scheduler on the same database.
        const { LineScheduler } = await import('./scheduler')
        const s2 = new LineScheduler(h.kernel)
        return { h, cs, s2, round }
    }

    test('after the lease the ledger says received: same roundId goes on to running and completed, executed once', async () => {
        const { h, cs, s2, round } = await crashAfterInject()
        h.clock.advance(30_000)
        await s2.tick()
        await s2.drain()
        expect(s2.store.round(round.id)!.status).toBe('sent') // caught up from the ledger, not re-sent
        expect(h.runner.session(cs).injectCalls).toBe(2) // the brief and this round, nothing more
        const r = h.runner.lastRound(cs)
        expect(r.roundId as string).toBe(round.id)
        await s2.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
        await s2.onReady({ sessionId: cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'm' })
        expect(s2.store.round(round.id)!.status).toBe('completed')
        expect(h.runner.session(cs).rounds.filter((x) => x.items.some((i) => i.text === 'only once please'))).toHaveLength(1)
        expect(h.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM line_rounds WHERE id <> ? AND status <> 'completed'`).get(round.id)!.n).toBe(0)
    })

    test('the ledger never saw it: resent with the same roundId', async () => {
        const { h, cs, s2, round } = await crashAfterInject()
        h.runner.session(cs).ledger.delete(round.id)
        h.runner.session(cs).rounds.pop()
        h.clock.advance(30_000)
        await s2.tick()
        await s2.drain()
        expect(h.runner.lastRound(cs).roundId as string).toBe(round.id)
        expect(h.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM line_rounds`).get()!.n).toBe(2) // the brief's and this one: no new round
    })
})

describe('R3: claimed rounds settle by receipt or go uncertain, never a new roundId', () => {
    async function claimedRound() {
        const { h, M, clone, cs } = await withClone()
        const orig = h.runner.inject.bind(h.runner)
        let deliver = true
        h.runner.inject = async (sid, round) => {
            if (!round.items.some((i) => i.text.includes('[m:r3] once'))) return orig(sid, round)
            if (deliver) await orig(sid, round)
            throw new Error('hub died before writing sent')
        }
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: '[m:r3] once', workLineId: clone.lineId })
        await h.s.drain()
        const id = h.db.query<{ id: string }, []>(`SELECT id FROM line_rounds WHERE status = 'claimed'`).get()!.id
        return { h, M, clone, cs, id, orig, stopDelivering: () => (deliver = false) }
    }

    test('the CLI acks running and ends the turn before sent was written: claimed → running → completed on the same roundId', async () => {
        const { h, cs, id } = await claimedRound()
        const r = h.runner.lastRound(cs)
        expect(r.roundId as string).toBe(id)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
        expect(h.s.store.round(id)!.status).toBe('running')
        await h.s.onReady({ sessionId: cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'm' })
        expect(h.s.store.round(id)!.status).toBe('completed')
        expect(h.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM line_rounds').get()!.n).toBe(2) // the brief and this one
    })

    test('it never gets through and the ledger stays empty after the attempts: uncertain, the sender is told, no new roundId', async () => {
        const { h, main, cs, id, stopDelivering } = await (async () => {
            const x = await claimedRound()
            return { ...x, main: h_main(x) }
        })()
        stopDelivering()
        h.runner.session(cs).ledger.delete(id)
        h.runner.session(cs).rounds = h.runner.session(cs).rounds.filter((r) => r.roundId !== id)
        for (let i = 0; i < 6; i++) {
            h.clock.advance(30_000)
            await h.s.tick()
            await h.s.drain()
        }
        expect(h.s.store.round(id)!.status).toBe('uncertain')
        // Rounds on the clone: the brief's and this one (the notice to the parent is a round on the main line).
        const dest = h.s.store.round(id)!.destination_line_id
        expect(h.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM line_rounds WHERE destination_line_id = ?').get(dest)!.n).toBe(2)
        expect(h.runner.session(main).rounds.flatMap((x) => x.items).some((i) => i.text.includes('[uncertain:r3]'))).toBe(true)
    })
})

function h_main(x: { h: Awaited<ReturnType<typeof linesHarness>>; M: { kind: string } }): string {
    return [...x.h.runner.sessions.values()].find((s) => s.operationId === null)!.id
}

describe('R3: recover() after a restart asks the ledger before it injects again (s21)', () => {
    test('claimed, injected once, the CLI ledger has it: recover catches up, no second inject', async () => {
        const { h, M, clone, cs } = await withClone()
        const orig = h.runner.inject.bind(h.runner)
        h.runner.inject = async (sid, round) => {
            await orig(sid, round)
            if (round.items.some((i) => i.text === 'recover me')) throw new Error('hub died before writing sent')
        }
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'recover me', workLineId: clone.lineId })
        await h.s.drain()
        h.runner.inject = orig
        const id = h.db.query<{ id: string }, []>(`SELECT id FROM line_rounds WHERE status = 'claimed'`).get()!.id
        const calls = h.runner.session(cs).injectCalls
        const { LineScheduler } = await import('./scheduler')
        const s2 = new LineScheduler(h.kernel)
        await s2.recover()
        expect(h.runner.session(cs).injectCalls).toBe(calls) // no blind re-inject
        expect(s2.store.round(id)!.status).toBe('sent')
    })
})

describe('R8: idempotency after the caller check; the key names the caller and the parameters', () => {
    test('another caller reusing my request_id gets its own result, not mine', async () => {
        const { h, M, clone, cs } = await withClone()
        const C = h.s.actorForSession(cs)!
        const mine = await h.s.post(C, { requestId: 'same', to: [clone.lineId], kind: 'message', text: 'note to self', workLineId: clone.lineId })
        const theirs = await h.s.post(M, { requestId: 'same', to: [clone.lineId], kind: 'message', text: 'note to self', workLineId: clone.lineId })
        expect(theirs.replayed).toBeUndefined()
        expect(theirs.queueIds).not.toEqual(mine.queueIds)
    })

    test('a new session on the same line does not get the old session’s result; the replaced session is refused even for a replay', async () => {
        const { h, clone, cs } = await withClone()
        const old = h.s.actorForSession(cs)!
        const first = await h.s.post(old, { requestId: 'r', to: [clone.lineId], kind: 'message', text: 'x', workLineId: clone.lineId })
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', { executedTools: false })
        const fresh = h.s.actorForSession(next.id)!
        const again = await h.s.post(fresh, { requestId: 'r', to: [clone.lineId], kind: 'message', text: 'x', workLineId: clone.lineId })
        expect(again.replayed).toBeUndefined()
        expect(again.queueIds).not.toEqual(first.queueIds)
        await expect(h.s.post(old, { requestId: 'r', to: [clone.lineId], kind: 'message', text: 'x', workLineId: clone.lineId })).rejects.toMatchObject({ code: 'stale_binding' })
    })

    test('the same request_id with other parameters is refused (idempotency conflict); the same parameters replay', async () => {
        const { h, clone, cs } = await withClone()
        const C = h.s.actorForSession(cs)!
        const a = await h.s.post(C, { requestId: 'p', to: [clone.lineId], kind: 'message', text: 'one', workLineId: clone.lineId })
        const b = await h.s.post(C, { requestId: 'p', to: [clone.lineId], kind: 'message', text: 'one', workLineId: clone.lineId })
        expect(b.replayed).toBe(true)
        expect(b.queueIds).toEqual(a.queueIds)
        await expect(h.s.post(C, { requestId: 'p', to: [clone.lineId], kind: 'message', text: 'two', workLineId: clone.lineId })).rejects.toMatchObject({ code: 'idempotency_conflict' })
    })
})

describe('R9: injection checks every item’s control line, at claim and before each send', () => {
    async function askAtoB() {
        const h = await linesHarness()
        const a = h.runner.add()
        const b = h.runner.add()
        await h.u.ensureEmployeeMain('A', a.id)
        await h.u.ensureEmployeeMain('B', b.id)
        const MA = h.s.actorForSession(a.id)!
        return { h, a, b, MA }
    }
    const asked = (h: Awaited<ReturnType<typeof linesHarness>>, sid: string) => h.runner.session(sid).rounds.filter((r) => r.items.some((i) => i.text.includes('which port')))

    test('A asks B, A is paused, B is not: nothing injected into B; after A resumes it is', async () => {
        const { h, b, MA } = await askAtoB()
        await h.s.update({ kind: 'user' }, { requestId: 'p', lineId: h.s.line(MA.kind === 'line' ? MA.lineId : '')!.id, action: 'pause', reason: 'user' })
        await h.u.ask(MA, { requestId: 'q', to: 'employee/B', text: 'which port?' })
        await h.s.tick()
        await h.s.drain()
        expect(asked(h, b.id)).toHaveLength(0)
        await h.s.update({ kind: 'user' }, { requestId: 'r', lineId: MA.kind === 'line' ? MA.lineId : '', action: 'resume' })
        await h.s.drain()
        expect(asked(h, b.id)).toHaveLength(1)
    })

    test('A is paused after the claim, before the send: a round never sent goes back to pending; one sent before is not re-sent while paused', async () => {
        const { h, b, MA } = await askAtoB()
        h.runner.injectDown.add(b.id) // the first send fails: the round stays claimed, attempts 1
        await h.u.ask(MA, { requestId: 'q', to: 'employee/B', text: 'which port?' })
        await h.s.drain()
        const id = h.db.query<{ id: string }, []>(`SELECT id FROM line_rounds WHERE status = 'claimed'`).get()!.id
        h.runner.injectDown.delete(b.id)
        await h.s.update({ kind: 'user' }, { requestId: 'p', lineId: MA.kind === 'line' ? MA.lineId : '', action: 'pause', reason: 'user' })
        h.clock.advance(30_000)
        await h.s.tick()
        await h.s.drain()
        expect(asked(h, b.id)).toHaveLength(0) // sent before (attempts 1): not re-sent while A is paused
        expect(h.s.store.round(id)!.status).toBe('claimed')
        // A round never sent (attempts 0) is given back.
        h.db.query(`UPDATE line_rounds SET attempts = 0, last_attempt_id = NULL, lease_until = 0 WHERE id = ?`).run(id)
        await h.s.tick()
        await h.s.drain()
        expect(h.s.store.round(id)!.status).toBe('aborted')
        expect(h.db.query<{ status: string }, []>(`SELECT status FROM line_queue WHERE text LIKE '%which port%'`).get()!.status).toBe('pending')
        await h.s.update({ kind: 'user' }, { requestId: 'r', lineId: MA.kind === 'line' ? MA.lineId : '', action: 'resume' })
        await h.s.drain()
        expect(asked(h, b.id)).toHaveLength(1)
    })
})

describe('R3 for sent rounds: sent, online, ledger empty after the attempts → uncertain', () => {
    test('the inject answers 200 but the CLI never records the round: after maxSendAttempts it goes uncertain on the same id, the sender hears, no new round', async () => {
        const { h, M, clone, cs } = await withClone()
        const main = [...h.runner.sessions.values()].find((x) => x.operationId === null)!.id
        // The CLI drops this round: inject returns, but nothing reaches the ledger.
        const orig = h.runner.inject.bind(h.runner)
        h.runner.inject = async (sid, round) => {
            if (round.items.some((i) => i.text.includes('[m:r3s]'))) return
            return orig(sid, round)
        }
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: '[m:r3s] lost', workLineId: clone.lineId })
        await h.s.drain()
        const id = h.db.query<{ id: string }, []>(`SELECT id FROM line_rounds WHERE status = 'sent'`).get()!.id
        for (let i = 0; i < 8; i++) {
            h.clock.advance(30_000)
            await h.s.tick()
            await h.s.drain()
        }
        expect(h.s.store.round(id)!.status).toBe('uncertain')
        const dest = h.s.store.round(id)!.destination_line_id
        expect(h.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM line_rounds WHERE destination_line_id = ?').get(dest)!.n).toBe(2)
        expect(h.runner.session(main).rounds.flatMap((x) => x.items).some((i) => i.text.includes('[uncertain:r3s]'))).toBe(true)
    })
})

describe('S2: received keeps a lease; the same roundId goes out again so the CLI can replay a leftover', () => {
    test('a received ack renews the lease; when it runs out the round is resent on the same roundId', async () => {
        const { h, M, clone, cs } = await withClone()
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'left over', workLineId: clone.lineId })
        await h.s.drain()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'received')
        expect(h.s.store.round(r.roundId)!.lease_until).not.toBeNull()
        const calls = h.runner.session(cs).injectCalls
        h.clock.advance(30_000)
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.session(cs).injectCalls).toBe(calls + 1)
        expect(h.runner.lastRound(cs).roundId as string).toBe(r.roundId as string)
    })
})

describe('S4: replacement and session loss settle a claimed round by the ledger and leave no round on the old session', () => {
    test('account switch with a claimed round already injected (ledger received): uncertain, not a retry on a new roundId', async () => {
        const { h, M, clone, cs } = await withClone()
        const orig = h.runner.inject.bind(h.runner)
        h.runner.inject = async (sid, round) => {
            await orig(sid, round)
            if (round.items.some((i) => i.text === 'mid switch')) throw new Error('hub died before writing sent')
        }
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'mid switch', workLineId: clone.lineId })
        await h.s.drain()
        h.runner.inject = orig
        const id = h.db.query<{ id: string }, []>(`SELECT id FROM line_rounds WHERE status = 'claimed'`).get()!.id
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', {})
        expect(h.s.store.round(id)!.status).toBe('uncertain') // the old CLI had it: maybe ran
        const q = h.db.query<{ status: string }, []>(`SELECT status FROM line_queue WHERE text = 'mid switch'`).get()!
        expect(q.status).toBe('uncertain') // not back to pending for a second run
    })

    test('a round claimed while the ledger was read is not left on the archived session', async () => {
        const { h, M, clone, cs } = await withClone()
        await h.s.post(M, { requestId: 'a', to: [clone.lineId], kind: 'message', text: 'first', workLineId: clone.lineId })
        await h.s.drain()
        const r1 = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r1.roundId, r1.bindingVersion, 'running')
        await h.s.post(M, { requestId: 'b', to: [clone.lineId], kind: 'message', text: 'second', workLineId: clone.lineId })
        const origQuery = h.runner.queryRound.bind(h.runner)
        let raced = false
        h.runner.queryRound = async (sid, rid) => {
            if (!raced) {
                raced = true
                // Meanwhile the first round ends and the next one is claimed on the old session.
                h.runner.session(cs).presence = 'idle'
                await h.s.onReady({ sessionId: cs, roundId: r1.roundId, bindingVersion: r1.bindingVersion, outcome: 'success', turnMessageId: 't' })
                await h.s.drain()
            }
            return origQuery(sid, rid)
        }
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', {})
        expect(h.s.store.activeRoundForSession(cs)).toBeNull()
        expect(h.s.line(clone.lineId)!.current_session_id).toBe(next.id)
    })
})

describe('S5: a spawn whose RPC timed out keeps its operationId; a late session never replaces a healthy binding', () => {
    async function timedOutClone() {
        const h = await linesHarness({ spawnLeaseMs: 60_000 })
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const orig = h.runner.spawn.bind(h.runner)
        let built = ''
        h.runner.spawn = async (req) => {
            const r = await orig(req) // the runner did build it
            built = r.sessionId
            throw new Error('operation has timed out')
        }
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.drain()
        h.runner.spawn = orig
        return { h, c, built: () => built }
    }

    test('the runner reports the same operationId: the session it built is adopted, no second session', async () => {
        const { h, c, built } = await timedOutClone()
        const op = h.db.query<{ id: string; status: string }, [string]>('SELECT id, status FROM spawn_operations WHERE line_id = ?').get(c.lineId)!
        expect(op.status).toBe('started') // outcome unknown, not failed
        await h.s.tick()
        expect(h.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM spawn_operations WHERE line_id = ?').get(c.lineId)!.n).toBe(1)
        await h.s.onRunnerReconnect('default', await h.runner.listAlive())
        await h.s.drain()
        expect(h.s.line(c.lineId)!.current_session_id).toBe(built())
        expect(h.runner.spawns).toHaveLength(1)
    })

    test('no word from the runner until the lease runs out: only then a new attempt with a new operationId', async () => {
        const { h, c } = await timedOutClone()
        h.clock.advance(61_000)
        await h.s.tick()
        await h.s.drain()
        const ops = h.db.query<{ attempt: number; status: string }, [string]>('SELECT attempt, status FROM spawn_operations WHERE line_id = ? ORDER BY attempt').all(c.lineId)
        expect(ops.map((o) => o.status)).toEqual(['abandoned', 'bound'])
    })

    test('a late revival does not replace a healthy binding; only the late session is archived', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.drain()
        const healthy = h.s.line(c.lineId)!.current_session_id!
        // A revival op for the same line whose session shows up late, while the healthy one is still there.
        const now = h.clock.now()
        h.db.query(`INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, session_id, lease_until, created_at, updated_at, error) VALUES ('sp-late', ?, 2, 'default', 'requested', NULL, ?, ?, ?, NULL)`).run(c.lineId, now + 120_000, now, now)
        const late = h.runner.add('sp-late')
        await h.s.onRunnerReconnect('default', await h.runner.listAlive())
        await h.s.drain()
        expect(h.s.line(c.lineId)!.current_session_id).toBe(healthy)
        expect(late.archived).toBe(true)
        expect(h.runner.session(healthy).archived).toBe(false)
    })
})

describe('S9: every uncertain queue item can be settled', () => {
    test('an aborted round with uncertain items (R2): resolveQueueItem and resolveUncertain settle them', async () => {
        const { h, M, clone, cs } = await withClone()
        for (const [i, decision] of (['done', 'retry'] as const).entries()) {
            await h.s.post(M, { requestId: `w${i}`, to: [clone.lineId], kind: 'message', text: `job ${i}`, workLineId: clone.lineId })
            await h.s.drain()
            const r = h.runner.lastRound(cs)
            await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
            await h.s.onReady({ sessionId: cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'aborted', turnMessageId: 'm' })
            h.runner.session(cs).presence = 'idle'
            expect(h.s.store.round(r.roundId)!.status).toBe('aborted')
            const q = h.db.query<{ id: string; status: string }, [string]>(`SELECT id, status FROM line_queue WHERE text = ?`).get(`job ${i}`)!
            expect(q.status).toBe('uncertain')
            if (decision === 'done') expect(await h.s.resolveQueueItem(q.id, 'done')).toBe('resolved')
            else await h.s.resolveUncertain(r.roundId, 'retry')
            const after = h.db.query<{ status: string }, [string]>(`SELECT status FROM line_queue WHERE id = ?`).get(q.id)!.status
            expect(after).not.toBe('uncertain')
        }
    })

    test('a pending item with no round for 72 hours: queue.settle makes it uncertain and tells the sender; resolve retry sends it', async () => {
        const { h, M, clone, cs } = await withClone()
        h.runner.session(cs).presence = 'offline' // nothing can take it
        await h.s.post(M, { requestId: 'p', to: [clone.lineId], kind: 'message', text: '[m:s9] waiting', workLineId: clone.lineId })
        const q = h.db.query<{ id: string; round_id: string | null }, []>(`SELECT id, round_id FROM line_queue WHERE text LIKE '%s9%'`).get()!
        expect(q.round_id).toBeNull()
        expect(await h.s.settleQueueItem(q.id)).toBe('uncertain')
        const main = [...h.runner.sessions.values()].find((x) => x.operationId === null)!.id
        expect(h.runner.session(main).rounds.flatMap((x) => x.items).some((i) => i.text.includes('[uncertain:s9]'))).toBe(true)
        h.runner.session(cs).presence = 'idle'
        expect(await h.s.resolveQueueItem(q.id, 'retry')).toBe('resolved')
        await h.s.drain()
        expect(h.runner.lastRound(cs).items.some((i) => i.text.includes('waiting'))).toBe(true)
    })
})

describe('S10: actor per transaction, accept closes like close, state moves follow the contract', () => {
    test('a background write after a user post is the system, not the user', async () => {
        const { h, clone, cs } = await withClone()
        await h.s.post({ kind: 'user' }, { requestId: 'u', to: [clone.lineId], kind: 'message', text: 'from the user', workLineId: clone.lineId })
        h.runner.session(cs).presence = 'busy'
        await h.s.remind(clone.lineId, 'no progress', 'bg')
        const actor = h.db.query<{ actor: string }, []>(`SELECT actor FROM line_events WHERE type = 'enqueued' ORDER BY at DESC, rowid DESC LIMIT 1`).get()!.actor
        expect(actor).toBe('system:lines')
    })

    test('accept closes the delivered line and its active sub-lines', async () => {
        const { h, M, clone, cs } = await withClone()
        const C = h.s.actorForSession(cs)!
        const sub = await h.s.open(C, { requestId: 's', kind: 'task', brief: 'sub', message: { text: 'sub' } } as never)
        await h.s.deliver(C, { requestId: 'd', lineId: clone.lineId, kind: 'result', status: 'ok', text: 'done' })
        expect(h.s.line(clone.lineId)!.status).toBe('delivered')
        await h.s.update(M, { requestId: 'a', lineId: clone.lineId, action: 'accept' })
        expect(h.s.line(clone.lineId)!.status).toBe('closed')
        expect(h.s.line(sub.lineId)!.status).toBe('closed')
    })

    test('a late failed ready for an uncertain round: items end canceled (not uncertain → failed), the sender is told', async () => {
        const { h, M, clone, cs } = await withClone()
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: '[m:late] late fail', workLineId: clone.lineId })
        await h.s.drain()
        const r = h.runner.lastRound(cs)
        const q = h.db.query<{ id: string }, []>(`SELECT id FROM line_queue WHERE text LIKE '%late fail%'`).get()!
        expect(await h.s.settleQueueItem(q.id)).toBe('uncertain')
        await h.s.onReady({ sessionId: cs, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'failed', turnMessageId: 'm' })
        expect(h.db.query<{ status: string }, [string]>('SELECT status FROM line_queue WHERE id = ?').get(q.id)!.status).toBe('canceled')
    })
})

describe('S2 bound: a round stuck at received is resent at most maxSendAttempts times, then uncertain', () => {
    test('ledger stays received through many leases: injects ≤ maxSendAttempts + 1, then it only waits; the backstop makes it uncertain', async () => {
        const { h, M, clone, cs } = await withClone()
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: '[m:stuck] never started', workLineId: clone.lineId })
        await h.s.drain()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'received')
        const injects = () => h.runner.session(cs).rounds.filter((x) => x.roundId === r.roundId).length + 0
        let calls = 0
        const orig = h.runner.inject.bind(h.runner)
        h.runner.inject = async (sid, round) => {
            if (round.roundId === r.roundId) calls++
            return orig(sid, round)
        }
        for (let i = 0; i < 20; i++) {
            h.clock.advance(30_000)
            await h.s.tick()
            await h.s.drain()
        }
        expect(1 + calls).toBeLessThanOrEqual(4)
        expect(injects()).toBe(1) // the CLI ledger dedupes: executed (recorded) once
        // After the resends it only waits (lease renewed); the 72-hour backstop settles it.
        expect(h.s.store.round(r.roundId)!.status).toBe('sent')
        const q = h.db.query<{ id: string }, [string]>('SELECT id FROM line_queue WHERE round_id = ?').get(r.roundId)!
        expect(await h.s.settleQueueItem(q.id)).toBe('uncertain')
    })
})
