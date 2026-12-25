/**
 * Integration tests for the 5 main flows (验收): clone and deliver back, employee ask,
 * group @, task with sub-lines, pause. Real kernel + schema, fake runner, virtual clock.
 */
import { describe, expect, test } from 'bun:test'
import { linesHarness } from './testkit'

const sorted = <T>(xs: T[]) => [...xs].sort()

describe('flow 1: open a clone and get its result back', () => {
    test('spawn → bind → first message → deliver → parent reads → parent accepts → closed, session archived', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        const mainLine = await h.u.ensureEmployeeMain('e-matemind', main.id, 'Matemind')
        const A = h.s.actorForSession(main.id)!

        const opened = await h.u.spawnClone(A, { requestId: 'clone-1', task: 'Count the files', title: 'counter' })
        await h.s.drain()
        expect(opened.status).toBe('opening') // spawn never carries the first message
        const clone = h.s.line(opened.lineId)!
        expect(clone.status).toBe('running')
        expect(clone.parent_id).toBe(mainLine)
        expect(clone.depth).toBe(1)
        expect(h.runner.spawns).toHaveLength(1)
        expect(h.runner.spawns[0]!.operationId).toBe(opened.spawnOperationId!)

        const cs = clone.current_session_id!
        const first = h.runner.lastRound(cs)
        expect(first.items).toHaveLength(1)
        expect(first.items[0]!.text).toBe('Count the files')
        expect(first.items[0]!.workLineId).toBe(opened.lineId as never)
        expect(first.bindingVersion).toBe(1)

        await h.turn(cs, 'success', {
            before: async () => {
                const C = h.s.actorForSession(cs)!
                const d = await h.s.deliver(C, { requestId: 'deliver-1', text: '42 files' })
                expect(d.deliveryId).toBeTruthy()
            },
        })
        expect(h.s.line(opened.lineId)!.status).toBe('delivered')

        const back = h.runner.lastRound(main.id)
        expect(back.items[0]!.kind).toBe('result')
        expect(back.items[0]!.text).toBe('42 files')
        expect(back.items[0]!.thread).toBe(opened.lineId)
        expect(back.items[0]!.from).toContain('counter')

        await h.turn(main.id)
        // The clone stays delivered until its parent decides; accepting closes it and stops its session.
        expect(h.s.line(opened.lineId)!.status).toBe('delivered')
        await h.s.update(A, { requestId: 'accept', lineId: opened.lineId, action: 'accept' })
        expect(h.s.line(opened.lineId)!.status).toBe('closed')
        expect(h.runner.session(cs).archived).toBe(true)
        expect(h.events('delivered')).toHaveLength(1)
        // The memory context gets the delivery through the outbox (contract .7).
        expect(h.db.query<{ payload: string }, []>(`SELECT payload FROM outbox WHERE topic = 'memory.ingest'`).all().map((r) => JSON.parse(r.payload).sourceRef)).toEqual([expect.stringMatching(/^delivery:/)])
        expect(h.events('round_end').length).toBe(2)
    })

    test('retrying line_open with the same request_id opens one line only; a different payload is refused', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('e1', main.id)
        const A = h.s.actorForSession(main.id)!
        const a = await h.u.spawnClone(A, { requestId: 'same', task: 'x' })
        const b = await h.u.spawnClone(A, { requestId: 'same', task: 'x' })
        expect(b.lineId).toBe(a.lineId)
        expect(b.replayed).toBe(true)
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(1)
        await expect(h.u.spawnClone(A, { requestId: 'same', task: 'y' })).rejects.toMatchObject({ code: 'idempotency_conflict' })
    })
})

describe('flow 2: employee A asks employee B (light ask line)', () => {
    test('the ask runs on B\'s main session; only B answers; the answer returns to A and the ask closes', async () => {
        const h = await linesHarness()
        const a = h.runner.add()
        const b = h.runner.add()
        const aLine = await h.u.ensureEmployeeMain('A', a.id, 'Alice')
        const bLine = await h.u.ensureEmployeeMain('B', b.id, 'Bob')
        const A = h.s.actorForSession(a.id)!

        const ask = await h.u.ask(A, { requestId: 'ask-1', to: 'employee/B', text: 'Which port does the hub use?' })
        expect(ask.status).toBe('running') // light lines start running
        expect(h.runner.spawns).toHaveLength(0) // and never spawn
        const askLine = h.s.line(ask.lineId)!
        expect(askLine.parent_id).toBe(aLine)
        expect(askLine.depth).toBe(0) // light lines take the parent's depth

        const q = h.runner.lastRound(b.id)
        expect(q.items[0]!.kind).toBe('ask')
        expect(q.items[0]!.thread).toBe(ask.lineId)
        expect(q.items[0]!.workLineId).toBe(ask.lineId as never)

        // A third employee who knows the thread cannot answer (G-R10).
        const c = h.runner.add()
        await h.u.ensureEmployeeMain('C', c.id)
        await expect(h.u.answer(h.s.actorForSession(c.id)!, { requestId: 'steal', askLineId: ask.lineId, text: 'me!' })).rejects.toMatchObject({ code: 'forbidden' })

        await h.turn(b.id, 'success', {
            before: async () => {
                await h.u.answer(h.s.actorForSession(b.id)!, { requestId: 'ans-1', askLineId: ask.lineId, text: '3006' })
            },
        })
        expect(h.s.line(ask.lineId)!.status).toBe('closed')
        const back = h.runner.lastRound(a.id)
        expect(back.items[0]!).toMatchObject({ kind: 'result', text: '3006', thread: ask.lineId })
        expect(back.items[0]!.from).toContain('line/' + bLine)
    })

    test('an ask past its deadline only notifies once; a late answer still returns, marked late', async () => {
        const h = await linesHarness()
        const a = h.runner.add()
        const b = h.runner.add()
        await h.u.ensureEmployeeMain('A', a.id)
        await h.u.ensureEmployeeMain('B', b.id)
        const ask = await h.u.ask(h.s.actorForSession(a.id)!, { requestId: 'ask', to: 'employee/B', text: 'q?', deadlineMs: 60_000 })
        // B is busy with the ask; time passes beyond the deadline.
        h.clock.advance(61_000)
        const rep = await h.s.tick()
        expect(rep.asksNotified).toBe(1)
        expect(h.s.line(ask.lineId)!.status).toBe('running') // no state change (G-R11)
        expect((await h.s.tick()).asksNotified).toBe(0) // once
        await h.turn(b.id, 'success', {
            before: async () => {
                const res = await h.u.answer(h.s.actorForSession(b.id)!, { requestId: 'late', askLineId: ask.lineId, text: 'sorry, 42' })
                expect(res.late).toBe(true)
            },
        })
        // A first gets the timeout notice, then the late answer.
        await h.turn(a.id)
        const last = h.runner.lastRound(a.id)
        expect(last.items.map((i) => i.text).join('|')).toContain('[late] sorry, 42')
    })

    test('tell: B processes it once and the tell line closes; no answer is expected', async () => {
        const h = await linesHarness()
        const a = h.runner.add()
        const b = h.runner.add()
        await h.u.ensureEmployeeMain('A', a.id)
        await h.u.ensureEmployeeMain('B', b.id)
        const tell = await h.u.tell(h.s.actorForSession(a.id)!, { requestId: 't', to: 'employee/B', text: 'FYI: deploy done' })
        await h.turn(b.id)
        expect(h.s.line(tell.lineId)!.status).toBe('closed')
    })
})

describe('flow 3: group chat @', () => {
    test('@ reaches only mentioned members; @all reaches all with one row each; groups and private messages never share a round', async () => {
        const h = await linesHarness()
        const x = h.runner.add()
        const y = h.runner.add()
        const z = h.runner.add()
        const xl = await h.u.ensureEmployeeMain('X', x.id)
        const yl = await h.u.ensureEmployeeMain('Y', y.id)
        const zl = await h.u.ensureEmployeeMain('Z', z.id)
        const g1 = await h.u.ensureChat('g1')
        const g2 = await h.u.ensureChat('g2')
        for (const l of [xl, yl, zl]) h.u.joinChat(g1, l)
        h.u.joinChat(g2, xl)

        // Make X busy so several messages queue up for it.
        x.presence = 'busy'
        const m1 = await h.u.chatPost({ groupId: 'g1', messageId: 'm1', text: 'hi @X', mentions: [xl], senderLabel: 'sam' })
        expect(m1.queueIds).toHaveLength(1)
        const all = await h.u.chatPost({ groupId: 'g1', messageId: 'm2', text: 'all hands', mentions: 'all', senderLabel: 'sam' })
        expect(all.queueIds).toHaveLength(3)
        const again = await h.u.chatPost({ groupId: 'g1', messageId: 'm2', text: 'all hands', mentions: 'all', senderLabel: 'sam' })
        expect(sorted(again.queueIds)).toEqual(sorted(all.queueIds)) // same request → same rows
        await h.u.chatPost({ groupId: 'g2', messageId: 'm3', text: 'other group', mentions: [xl] })
        const ask = await h.u.ask(h.s.actorForSession(y.id)!, { requestId: 'p', to: `line/${xl}`, text: 'private' })
        expect(ask.status).toBe('running')
        expect(h.runner.session(z.id).rounds).toHaveLength(1) // Z only got @all

        // X becomes idle: rounds come one scope at a time.
        x.presence = 'idle'
        await h.s.onSessionIdle(x.id)
        const seen: string[][] = []
        for (let i = 0; i < 4; i++) {
            const r = h.runner.lastRound(x.id)
            seen.push(r.items.map((it) => `${it.replyTarget ?? 'private'}:${it.text}`))
            await h.turn(x.id)
        }
        expect(seen[0]).toEqual(['group:g1/msg:m1:[sam] hi @X']) // m1 alone: reply targets differ
        expect(seen[1]).toEqual(['group:g1/msg:m2:[sam] all hands'])
        expect(seen[2]).toEqual(['group:g2/msg:m3:other group'])
        expect(seen[3]).toEqual(['private:private'])
        expect(h.s.line(g1)!.status).toBe('running') // chat lines are resident
    })
})

describe('flow 4: task with sub-lines', () => {
    test('only a task lead opens subtask/review; results wait for the lead to accept or rework', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!

        await expect(h.u.openSubline(M, { requestId: 'nope', kind: 'subtask', title: 't', brief: 'b' })).rejects.toMatchObject({ code: 'forbidden' })

        const task = await h.u.spawnClone(M, { requestId: 'task-1', kind: 'task', task: 'Ship feature F', title: 'F' })
        await h.s.drain()
        const lead = h.s.line(task.lineId)!.current_session_id!
        await h.turn(lead, 'success', {
            before: async () => {
                const L = h.s.actorForSession(lead)!
                await h.u.openSubline(L, { requestId: 'sub-1', kind: 'subtask', title: 'api', brief: 'Build the API' })
                await h.u.openSubline(L, { requestId: 'rev-1', kind: 'review', title: 'review', brief: 'Review the API' })
            },
        })
        const kids = h.s.store.children(task.lineId)
        expect(kids.map((k) => k.kind).sort()).toEqual(['review', 'subtask'])
        const sub = kids.find((k) => k.kind === 'subtask')!
        expect(sub.depth).toBe(2)
        const subSession = h.s.line(sub.id)!.current_session_id!

        await h.turn(subSession, 'success', { before: async () => void (await h.s.deliver(h.s.actorForSession(subSession)!, { requestId: 'd', text: 'API v1' })) })
        await h.turn(lead) // the lead reads the result
        expect(h.s.line(sub.id)!.status).toBe('delivered') // not auto-accepted under a task

        // The lead asks for rework, then accepts the second delivery.
        const L = h.s.actorForSession(lead)!
        await h.s.update(L, { requestId: 'rw', lineId: sub.id, action: 'rework', text: 'add auth' })
        expect(h.s.line(sub.id)!.status).toBe('running')
        expect(h.runner.lastRound(subSession).items[0]!.text).toBe('add auth')
        await h.turn(subSession, 'success', { before: async () => void (await h.s.deliver(h.s.actorForSession(subSession)!, { requestId: 'd2', text: 'API v2' })) })
        await h.turn(lead)
        await h.s.update(L, { requestId: 'ok', lineId: sub.id, action: 'accept' })
        expect(h.s.line(sub.id)!.status).toBe('closed')
        expect(h.runner.session(subSession).archived).toBe(true)

        // A non-parent cannot accept.
        const rev = kids.find((k) => k.kind === 'review')!
        const revSession = h.s.line(rev.id)!.current_session_id!
        await h.turn(revSession, 'success', { before: async () => void (await h.s.deliver(h.s.actorForSession(revSession)!, { requestId: 'rv', kind: 'review', text: 'LGTM' })) })
        await expect(h.s.update(M, { requestId: 'x', lineId: rev.id, action: 'accept' })).rejects.toMatchObject({ code: 'forbidden' })

        // The lead delivers the report up to the employee's main line.
        await h.s.update(L, { requestId: 'ok2', lineId: rev.id, action: 'accept' })
        await h.s.deliver(L, { requestId: 'rep', text: 'F shipped', kind: 'report' })
        expect(h.s.line(task.lineId)!.status).toBe('delivered')
    })

    test('closing the task closes every sub-line, cancels their queue and stops their sessions', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const task = await h.u.spawnClone(M, { requestId: 't', kind: 'task', task: 'T' })
        await h.s.drain()
        const lead = h.s.line(task.lineId)!.current_session_id!
        const sub = await h.u.openSubline(h.s.actorForSession(lead)!, { requestId: 's', kind: 'subtask', title: 's', brief: 'do' })
        await h.s.drain()
        const subSession = h.s.line(sub.lineId)!.current_session_id!
        h.runner.session(subSession).presence = 'busy'
        await h.s.post(M, { requestId: 'more', to: [sub.lineId], kind: 'message', text: 'more work', workLineId: sub.lineId })
        await h.s.update(M, { requestId: 'close', lineId: task.lineId, action: 'close' })
        expect(h.s.line(task.lineId)!.status).toBe('closed')
        expect(h.s.line(sub.lineId)!.status).toBe('closed')
        expect(h.runner.session(subSession).archived).toBe(true)
        expect(h.runner.session(subSession).aborts).toHaveLength(1) // the running first round was stopped
        const open = h.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM line_queue WHERE destination_line_id = ? AND status IN ('pending','enqueued','running')`).get(sub.lineId)!
        expect(open.n).toBe(0)
    })
})

describe('flow 5: pause and resume', () => {
    test('pausing a task holds its whole subtree; deliveries in flight still land; resume dispatches; deadlines shift once', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const task = await h.u.spawnClone(M, { requestId: 't', kind: 'task', task: 'T' })
        await h.s.drain()
        const lead = h.s.line(task.lineId)!.current_session_id!
        const sub = await h.u.openSubline(h.s.actorForSession(lead)!, { requestId: 's', kind: 'subtask', title: 's', brief: 'first' })
        await h.s.drain()
        await h.turn(lead) // the lead's own first turn ends; it is idle from here
        const subSession = h.s.line(sub.lineId)!.current_session_id!
        h.s.store.setSpecField(sub.lineId, 'deadline_at', h.clock.now() + 3_600_000)
        const deadline0 = h.s.store.spec(sub.lineId)!.deadline_at!

        const { holdId } = (await h.s.update(M, { requestId: 'p', lineId: task.lineId, action: 'pause', reason: 'user' })) as { holdId: string }
        expect(h.s.isPaused(sub.lineId)).toBe(true)
        expect(h.s.line(task.lineId)!.status).toBe('running') // pause is not a status (L2)

        // The round in flight finishes and its delivery is accepted.
        await h.turn(subSession, 'success', { before: async () => void (await h.s.deliver(h.s.actorForSession(subSession)!, { requestId: 'd', text: 'partial' })) })
        expect(h.s.line(sub.lineId)!.status).toBe('delivered')
        // The lead's result row waits: the lead is under the pause too.
        expect(h.runner.session(lead).rounds).toHaveLength(1)
        await h.s.post(M, { requestId: 'm', to: [sub.lineId], kind: 'message', text: 'during pause', workLineId: sub.lineId })
        await h.s.tick()
        expect(h.runner.session(subSession).rounds).toHaveLength(1)

        h.clock.advance(600_000)
        const res = (await h.s.update(M, { requestId: 'r', lineId: task.lineId, action: 'resume', holdId })) as { released: boolean; deadlineShiftMs: number }
        expect(res.released).toBe(true)
        expect(res.deadlineShiftMs).toBe(600_000)
        expect(h.s.store.spec(sub.lineId)!.deadline_at).toBe(deadline0 + 600_000)
        expect(h.runner.session(lead).rounds).toHaveLength(2) // the result reached the lead
        expect(h.runner.session(subSession).rounds).toHaveLength(2)
        // A second resume with the same request id changes nothing (no double shift).
        await h.s.update(M, { requestId: 'r', lineId: task.lineId, action: 'resume', holdId })
        expect(h.s.store.spec(sub.lineId)!.deadline_at).toBe(deadline0 + 600_000)
    })

    test('force pause aborts only the running round; its items go back to pending; until resumes by itself', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'long job' })
        await h.s.drain()
        const cs = h.s.line(clone.lineId)!.current_session_id!
        const r1 = h.runner.lastRound(cs)
        await h.s.update(M, { requestId: 'p', lineId: clone.lineId, action: 'pause', force: true, until: h.clock.now() + 60_000 })
        expect(h.runner.session(cs).aborts).toEqual([{ roundId: r1.roundId, bindingVersion: r1.bindingVersion }])
        // The CLI answers the abort and says no tool ran (S1: without that the items would go uncertain).
        h.runner.session(cs).presence = 'idle'
        await h.s.onReady({ sessionId: cs, roundId: r1.roundId, bindingVersion: r1.bindingVersion, outcome: 'aborted', turnMessageId: 'x', executedTools: false })
        await h.s.drain()
        expect(h.runner.session(cs).rounds).toHaveLength(1) // still paused
        h.clock.advance(60_000)
        const rep = await h.s.tick()
        expect(rep.resumedHolds).toBe(1)
        const r2 = h.runner.lastRound(cs)
        expect(r2.roundId).not.toBe(r1.roundId)
        expect(r2.items[0]!.text).toBe('long job')
    })

    for (const executedTools of [true, false]) test(`停下 (tools ran: ${executedTools}): the work is broken off and not done again, nobody is asked, and the next words run at once`, async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const clone = await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'long job' })
        await h.s.drain()
        const cs = h.s.line(clone.lineId)!.current_session_id!, r1 = h.runner.lastRound(cs)
        expect(await h.s.stopRounds({ kind: 'user' }, { requestId: 's', lineId: clone.lineId })).toMatchObject({ stopped: 1 })
        await h.s.drain()
        expect(h.runner.session(cs).aborts).toEqual([{ roundId: r1.roundId, bindingVersion: r1.bindingVersion }])
        h.runner.session(cs).presence = 'idle'
        await h.s.onReady({ sessionId: cs, roundId: r1.roundId, bindingVersion: r1.bindingVersion, outcome: 'aborted', turnMessageId: 'x', executedTools })
        await h.s.drain(); await h.s.tick()
        expect(h.runner.session(cs).rounds).toHaveLength(1)
        expect(h.s.store.roundItems(r1.roundId).map((q) => q.status)).toEqual(['canceled'])
        expect(h.runner.session(main.id).rounds).toHaveLength(0)
        expect(h.s.stoppedLast(clone.lineId)).toBe(true)
        expect(h.s.isPaused(clone.lineId)).toBe(false)
        await h.s.post({ kind: 'user' }, { requestId: 'n', to: [clone.lineId], kind: 'message', text: 'do this instead', workLineId: clone.lineId })
        await h.s.drain()
        expect(h.runner.lastRound(cs).items.map((i) => i.text)).toEqual(['do this instead'])
        expect(h.s.stoppedLast(clone.lineId)).toBe(false)
    })

    test('a scheduled main-mode run on a paused line is skipped', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        const ml = await h.u.ensureEmployeeMain('E', main.id)
        await h.s.update({ kind: 'user' }, { requestId: 'p', lineId: ml, action: 'pause', reason: 'night' })
        const res = await h.u.fireSchedule({ scheduleId: 'sch', slotAt: 1, mode: 'main', targetLineId: ml, prompt: 'morning digest' })
        expect(res.skipped).toBe(true)
    })
})
