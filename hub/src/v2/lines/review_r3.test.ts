/**
 * The work-line items of the third review.
 * Batch 1: T1 (replace / gone decide on the ledger, null is not unknown), T3 (attempts never reset, offline
 * spends none, a returning session gets its leftover round), T6 (past the ledger's retention, unknown is uncertain).
 */
import { describe, expect, test } from 'bun:test'
import { linesHarness } from './testkit'

async function withClone(options = {}) {
    const h = await linesHarness(options)
    const main = h.runner.add()
    await h.u.ensureEmployeeMain('E', main.id)
    const M = h.s.actorForSession(main.id)!
    const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
    await h.s.drain()
    const cs = h.s.line(clone.lineId)!.current_session_id!
    await h.turn(cs)
    return { h, main, M, clone, cs }
}

/** A round of the clone, sent once and acked 'received' by the CLI (not running yet). */
async function sentRound(text = 'do it once') {
    const x = await withClone()
    await x.h.s.post(x.M, { requestId: 'w', to: [x.clone.lineId], kind: 'message', text, workLineId: x.clone.lineId })
    await x.h.s.drain()
    const r = x.h.runner.lastRound(x.cs)
    const row = () => x.h.s.store.round(r.roundId)!
    const item = () => x.h.db.query<{ status: string }, [string]>(`SELECT status FROM line_queue WHERE text = ?`).get(text)!.status
    const injectedAgain = () => x.h.runner.session(x.cs).injectCalls
    return { ...x, r, row, item, injectedAgain }
}

const gone = (h: Awaited<ReturnType<typeof linesHarness>>, lineId: string, sid: string) =>
    (h.s as unknown as { onSessionGone(l: string, s: string, c: string): Promise<void> }).onSessionGone(lineId, sid, 'runner_lost')

describe('T1: a ledger that cannot be asked is not "unknown"', () => {
    test('account switch: ledger RPC fails on a sent round → uncertain, never a retry on the new session', async () => {
        const { h, cs, r, row, item } = await sentRound()
        h.runner.queryRound = async () => {
            throw new Error('runner down')
        }
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', {})
        await h.s.drain()
        expect(row().status).toBe('uncertain')
        expect(item()).toBe('uncertain')
        expect(h.runner.session(next.id).rounds.some((x) => x.items.some((i) => i.text === 'do it once'))).toBe(false)
        expect(r.roundId).toBeTruthy()
    })

    test('session gone: ledger RPC fails on a sent round → uncertain, not back to pending', async () => {
        const { h, clone, cs, row, item } = await sentRound()
        h.runner.queryRound = async () => {
            throw new Error('runner down')
        }
        h.runner.session(cs).presence = 'offline'
        await gone(h, clone.lineId, cs)
        expect(row().status).toBe('uncertain')
        expect(item()).toBe('uncertain')
    })

    test('refused round: executedTools missing → uncertain; only an explicit false is a retry', async () => {
        for (const [executedTools, want] of [[undefined, 'uncertain'], [false, 'aborted']] as const) {
            const { h, cs, r, row } = await sentRound()
            const next = h.runner.add()
            await h.s.onSessionReplaced(cs, next.id, 'account', { refusedRoundId: r.roundId, executedTools })
            expect(row().status).toBe(want)
        }
    })

    test('the round starts while the ledger is read: the evidence is read again, no retry of a started round', async () => {
        const { h, cs, r, row, item } = await sentRound()
        const orig = h.runner.queryRound.bind(h.runner)
        let first = true
        h.runner.queryRound = async (sid, rid) => {
            if (first) {
                first = false
                h.runner.session(cs).ledger.set(r.roundId, 'running')
                await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running') // it starts meanwhile
                return 'unknown' // the stale answer
            }
            return orig(sid, rid)
        }
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', {})
        expect(row().status).toBe('uncertain')
        expect(item()).toBe('uncertain')
    })
})

describe('T3: attempts never go back to 0; offline spends none', () => {
    test('a round sent before keeps going by the ledger even with attempts 0 (no plain retry)', async () => {
        const { h, cs, r, row } = await sentRound()
        h.db.query(`UPDATE line_rounds SET status = 'claimed', attempts = 0 WHERE id = ?`).run(r.roundId)
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', {}) // ledger: received
        expect(row().status).toBe('uncertain')
    })

    test('recover with the session offline: nothing sent, no attempt spent', async () => {
        const { h, cs, r, row, injectedAgain } = await sentRound()
        h.db.query(`UPDATE line_rounds SET status = 'claimed' WHERE id = ?`).run(r.roundId)
        h.runner.session(cs).ledger.delete(r.roundId)
        h.runner.session(cs).presence = 'offline'
        const calls = injectedAgain()
        const attempts = row().attempts
        await h.s.recover()
        expect(row().attempts).toBe(attempts)
        expect(injectedAgain()).toBe(calls)
        expect(row().status).toBe('claimed')
    })

    test('a session that comes back gets its leftover received round again, same roundId, at once', async () => {
        const { h, cs, r, row, injectedAgain } = await sentRound()
        h.runner.session(cs).presence = 'offline'
        h.clock.advance(60 * 60_000)
        await h.s.tick()
        await h.s.tick()
        expect(row().attempts).toBe(1)
        h.runner.session(cs).presence = 'idle'
        const calls = injectedAgain()
        await h.s.onSessionBack(cs)
        await h.s.drain()
        expect(injectedAgain()).toBe(calls + 1)
        expect(row().attempts).toBe(2)
        expect(h.runner.session(cs).rounds.filter((x) => x.roundId === r.roundId)).toHaveLength(1)
    })
})

describe('T6: past the CLI ledger retention (7 days), unknown proves nothing', () => {
    const DAY = 24 * 3600 * 1000

    test('recover: a claimed round sent 8 days ago that the ledger forgot → uncertain, not resent', async () => {
        const { h, cs, r, row, item, injectedAgain } = await sentRound()
        h.db.query(`UPDATE line_rounds SET status = 'claimed' WHERE id = ?`).run(r.roundId)
        h.runner.session(cs).ledger.delete(r.roundId) // pruned after its TTL
        h.runner.session(cs).presence = 'idle'
        h.clock.advance(8 * DAY)
        const calls = injectedAgain()
        await h.s.recover()
        expect(row().status).toBe('uncertain')
        expect(item()).toBe('uncertain')
        expect(injectedAgain()).toBe(calls)
    })

    test('tick: a sent round 8 days old, lease out, ledger unknown → uncertain, not resent', async () => {
        const { h, cs, r, row, injectedAgain } = await sentRound()
        h.runner.session(cs).ledger.delete(r.roundId)
        h.runner.session(cs).presence = 'idle'
        h.clock.advance(8 * DAY)
        const calls = injectedAgain()
        await h.s.tick()
        await h.s.drain()
        expect(row().status).toBe('uncertain')
        expect(injectedAgain()).toBe(calls)
    })

    test('account switch: ledger unknown on an 8-day-old sent round → uncertain, not a retry', async () => {
        const { h, cs, r, row } = await sentRound()
        h.runner.session(cs).ledger.delete(r.roundId)
        h.clock.advance(8 * DAY)
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'account', {})
        expect(row().status).toBe('uncertain')
    })
})

describe('T4: MATEMIND_TRIAL_FROZEN stops resident lines too; an unknown spawn outcome keeps its operationId', () => {
    test('flag on: a resident main line with work gets no session (revive and resume both refused)', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const mainLine = h.s.store.lineBySession(main.id)!
        h.kernel.flags.trialFrozen = true
        // The main session goes away; work waits for the main line.
        h.runner.session(main.id).presence = 'offline'
        await gone(h, mainLine.id, main.id)
        await h.s.post({ kind: 'user' }, { requestId: 'u', to: [mainLine.id], kind: 'message', text: 'wake up', workLineId: mainLine.id })
        h.clock.advance(10 * 60_000)
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(0)
        expect(h.s.spawnFrozen(mainLine, {} as never)).toBe(true)
        await h.s.update(M, { requestId: 'p', lineId: mainLine.id, action: 'pause', reason: 'user' }).catch(() => undefined)
        await expect(h.s.update({ kind: 'user' }, { requestId: 'r', lineId: mainLine.id, action: 'resume' })).rejects.toThrow('试用冻结期')
    })

    test('spawn RPC breaks the link (outcome unknown): op stays started, the error goes back to the outbox, the retry uses the same operationId', async () => {
        const h = await linesHarness({ spawnLeaseMs: 120_000 })
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const orig = h.runner.spawn.bind(h.runner)
        h.runner.spawn = async (req) => {
            await orig(req) // the runner did build it
            throw new Error('runner socket disconnected')
        }
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.drain()
        h.runner.spawn = orig
        const op = h.db.query<{ id: string; status: string }, [string]>('SELECT id, status FROM spawn_operations WHERE line_id = ?').get(c.lineId)!
        expect(op.status).toBe('started')
        // The outbox row failed (to be retried), it did not settle as done.
        const row = h.db.query<{ status: string; error: string | null }, []>(`SELECT status, error FROM outbox WHERE topic = 'lines.spawn' ORDER BY rowid DESC LIMIT 1`).get()!
        expect(row.status).not.toBe('done')
        expect(row.error).toContain('disconnected')
        // The outbox retry: the same operationId again; the runner answers with the session it built.
        await h.s.handleOutbox('lines.spawn', { operationId: op.id })
        await h.s.drain()
        expect(h.runner.spawns.map((s) => s.operationId)).toEqual([op.id, op.id])
        expect(new Set(h.runner.spawns.map((s) => s.operationId)).size).toBe(1)
        expect(h.s.line(c.lineId)!.current_session_id).toBeTruthy()
        expect(h.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM spawn_operations WHERE line_id = ?').get(c.lineId)!.n).toBe(1)
    })
})

describe('T7: every rebind settles the round left on the old session by one rule; no send to a lost binding', () => {
    test('revive onto a new session: a sent round on the old (offline) session goes uncertain and does not block the line', async () => {
        const { h, M, clone, cs, row, item } = await sentRound()
        h.runner.session(cs).presence = 'offline'
        expect(await h.s.reviveLine(clone.lineId)).toBe(true)
        await h.s.drain()
        const ns = h.s.line(clone.lineId)!.current_session_id!
        expect(ns).not.toBe(cs)
        expect(row().status).toBe('uncertain')
        expect(item()).toBe('uncertain')
        await h.s.post(M, { requestId: 'n', to: [clone.lineId], kind: 'message', text: 'next job', workLineId: clone.lineId })
        await h.s.drain()
        expect(h.runner.session(ns).rounds.flatMap((x) => x.items).some((i) => i.text === 'next job')).toBe(true)
    })

    test('revive onto a new session: a round never sent goes back to pending and reaches the new session', async () => {
        const { h, clone, cs, r, item } = await sentRound()
        h.db.query(`UPDATE line_rounds SET status = 'claimed', attempts = 0, last_attempt_id = NULL WHERE id = ?`).run(r.roundId)
        h.runner.session(cs).presence = 'offline'
        await h.s.reviveLine(clone.lineId)
        await h.s.drain()
        const ns = h.s.line(clone.lineId)!.current_session_id!
        expect(h.s.store.round(r.roundId)!.status).toBe('aborted')
        expect(h.runner.session(ns).rounds.flatMap((x) => x.items).some((i) => i.text === 'do it once')).toBe(true)
        expect(['enqueued', 'running']).toContain(item())
    })

    test('a resend to a session that is no longer the binding is not sent; the round is settled', async () => {
        const { h, clone, cs, r, row, injectedAgain } = await sentRound()
        const other = h.runner.add()
        h.db.query(`UPDATE work_lines SET current_session_id = ? WHERE id = ?`).run(other.id, clone.lineId)
        h.db.query(`UPDATE line_rounds SET lease_until = 0 WHERE id = ?`).run(r.roundId)
        const calls = injectedAgain()
        await h.s.tick()
        await h.s.drain()
        expect(injectedAgain()).toBe(calls)
        expect(row().status).toBe('uncertain') // the old ledger said received
        expect(h.runner.session(cs).rounds.filter((x) => x.roundId === r.roundId)).toHaveLength(1)
    })
})

describe('T8: a runner reconnect judges only what existed before its snapshot', () => {
    test('a session bound after the snapshot is not gone for missing from it', async () => {
        const { h, clone, cs } = await withClone()
        h.clock.advance(1000)
        const snapshotAt = h.clock.now() - 500
        // Rebound after the snapshot (simulated: the binding row is newer than the list).
        h.db.query(`UPDATE line_bindings SET bound_at = ? WHERE line_id = ? AND unbound_at IS NULL`).run(h.clock.now(), clone.lineId)
        h.runner.session(cs).presence = 'offline'
        await h.s.onRunnerReconnect('default', [], { snapshotAt })
        await h.s.drain()
        expect(h.s.line(clone.lineId)!.current_session_id).toBe(cs)
    })

    test('an absent session the session layer still reports is kept (confirmed once more)', async () => {
        const { h, clone, cs } = await withClone()
        h.clock.advance(1000)
        h.runner.session(cs).presence = 'idle'
        await h.s.onRunnerReconnect('default', [])
        await h.s.drain()
        expect(h.s.line(clone.lineId)!.current_session_id).toBe(cs)
    })

    test('a spawn op registered after the snapshot is not abandoned', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        h.clock.advance(1000)
        const snapshotAt = h.clock.now() - 500
        h.runner.spawn = () => new Promise(() => {}) // the RPC is still out
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.onRunnerReconnect('default', [], { snapshotAt })
        const op = h.db.query<{ status: string }, [string]>('SELECT status FROM spawn_operations WHERE line_id = ?').get(c.lineId)!
        expect(op.status).toBe('requested')
    })
})

describe('T11: account.rebind replaces a session that is still online', () => {
    test('the new session binds; the old one is archived (no longer stopped as a late spawn)', async () => {
        const { h, clone, cs } = await withClone()
        expect(h.runner.session(cs).presence).toBe('idle') // still online
        expect(await h.s.reviveLine(clone.lineId, { evenIfAlive: true })).toBe(true)
        await h.s.drain()
        const ns = h.s.line(clone.lineId)!.current_session_id
        expect(ns).not.toBe(cs)
        expect(h.runner.session(ns).archived).toBe(false)
        expect(h.runner.session(cs).archived).toBe(true)
    })

    test('a plain late spawn still never replaces a healthy binding', async () => {
        const { h, clone, cs } = await withClone()
        h.db.query(`UPDATE line_specs SET revive_lease_until = NULL WHERE line_id = ?`).run(clone.lineId)
        h.runner.session(cs).presence = 'offline'
        const orig = h.runner.spawn.bind(h.runner)
        h.runner.spawn = async (req) => {
            h.runner.session(cs).presence = 'idle' // the old one came back before the new one reported
            return orig(req)
        }
        await h.s.reviveLine(clone.lineId)
        await h.s.drain()
        expect(h.s.line(clone.lineId)!.current_session_id).toBe(cs)
    })
})

describe('T12: state writes go through the contract tables', () => {
    test('closing a line whose round is running no longer throws: running items go uncertain, the sender hears', async () => {
        const { h, M, main, clone, cs } = await withClone()
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'long job', workLineId: clone.lineId })
        await h.s.drain()
        const r = h.runner.lastRound(cs)
        await h.s.onRoundAck(cs, r.roundId, r.bindingVersion, 'running')
        await h.s.update(M, { requestId: 'x', lineId: clone.lineId, action: 'close', force: true })
        await h.s.drain()
        expect(h.s.line(clone.lineId)!.status).toBe('closed')
        expect(h.db.query<{ status: string }, []>(`SELECT status FROM line_queue WHERE text = 'long job'`).get()!.status).toBe('uncertain')
        expect(h.runner.session(main.id).rounds.flatMap((x) => x.items).some((i) => i.kind === 'notice' && i.text.includes('你关了《') && i.text.includes('当时正在做，可能做了一半'))).toBe(true)
    })

    test('a spawn move outside SPAWN_STATE_MACHINE is refused', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.drain()
        const op = h.db.query<{ id: string }, [string]>(`SELECT id FROM spawn_operations WHERE line_id = ?`).get(c.lineId)!
        expect(() => h.s.store.casSpawn(op.id, ['bound'], 'failed', h.clock.now())).toThrow('SPAWN_STATE_MACHINE')
    })

    test('a session that dies right after its start: the bound op is stopped with the early-death mark and counts as a failed start', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const c = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.drain()
        const cs = h.s.line(c.lineId)!.current_session_id!
        h.runner.session(cs).presence = 'offline'
        await gone(h, c.lineId, cs)
        const op = h.db.query<{ status: string; error: string }, [string]>(`SELECT status, error FROM spawn_operations WHERE line_id = ? ORDER BY attempt`).get(c.lineId)!
        expect(op.status).toBe('stopped')
        expect(op.error).toContain('right after it started')
        // Counted: the next start waits out the first backoff (1 min).
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(1)
    })
})

describe('T4 (urgent, line-main-32fbffcb): flag on, main line without a trial hold, one user message', () => {
    test('no session starts for it (spawn 0), even with the autospawn switch off', async () => {
        const h = await linesHarness()
        h.kernel.flags.trialFrozen = true // MATEMIND_TRIAL_FROZEN=1
        h.kernel.flags.linesAutospawnDisabled = false
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        const id = h.s.store.slotLine('default', 'E', 'main')!
        // the user pressed 继续: the trial hold is gone (released by hand).
        h.db.query(`UPDATE line_pause_holds SET released_at = ? WHERE line_id = ? AND released_at IS NULL`).run(h.clock.now(), id)
        expect(h.s.isPaused(id)).toBe(false)
        await h.s.post({ kind: 'user' }, { requestId: 'u', to: [id], kind: 'message', text: 'hello', workLineId: id })
        for (let i = 0; i < 3; i++) {
            h.clock.advance(10 * 60_000)
            await h.s.tick()
            await h.s.drain()
        }
        expect(h.runner.spawns).toHaveLength(0)
        expect(h.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM spawn_operations WHERE line_id = ?').get(id)!.n).toBe(0)
    })
})

describe('T11 / migration 19: the rebind intent survives a hub restart', () => {
    test('a rebind op whose session reports after a restart still replaces the live session', async () => {
        const { LineScheduler } = await import('./scheduler')
        const { h, clone, cs } = await withClone()
        h.runner.spawn = () => new Promise(() => {}) // the hub dies before the spawn answers
        await h.s.reviveLine(clone.lineId, { evenIfAlive: true })
        const op = h.db.query<{ id: string; intent: string | null }, [string]>(`SELECT id, intent FROM spawn_operations WHERE line_id = ? AND status = 'requested'`).get(clone.lineId)!
        expect(op.intent).toBe('rebind')
        const s2 = new LineScheduler(h.kernel) // a new hub process: nothing in memory
        const late = h.runner.add(op.id) // the runner built the session for that op
        await s2.onRunnerReconnect('default', await h.runner.listAlive())
        await s2.drain()
        expect(s2.line(clone.lineId)!.current_session_id).toBe(late.id)
        expect(h.runner.session(cs).archived).toBe(true)
    })
})

describe('T7: a resume (new CLI process, new session id) settles the round by the ledger; only a compaction moves it', () => {
    test('resume: the CLI never got it (unknown) → back to pending, sent on the new session; received → uncertain', async () => {
        for (const [ledger, want] of [['unknown', 'aborted'], ['received', 'uncertain']] as const) {
            const { h, cs, r, row } = await sentRound()
            if (ledger === 'unknown') h.runner.session(cs).ledger.delete(r.roundId)
            const next = h.runner.add()
            await h.s.onSessionReplaced(cs, next.id, 'resume', {})
            await h.s.drain()
            expect(row().status).toBe(want)
            expect(row().session_id).toBe(cs) // never moved onto the new session
            if (want === 'aborted') expect(h.runner.session(next.id).rounds.some((x) => x.items.some((i) => i.text === 'do it once'))).toBe(true)
        }
    })

    test('compaction (same CLI process): the round moves to the new session id', async () => {
        const { h, cs, row } = await sentRound()
        const next = h.runner.add()
        await h.s.onSessionReplaced(cs, next.id, 'compact', {})
        expect(row().session_id).toBe(next.id)
        expect(row().status).toBe('sent')
    })
})
