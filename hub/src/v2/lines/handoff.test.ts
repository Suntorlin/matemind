import { describe, expect, test } from 'bun:test'
import { ResumeLater } from './errors'
import { linesHarness } from './testkit'

const MIN = 60_000

async function cloneWithHistory() {
    const h = await linesHarness()
    const main = h.runner.add()
    const ml = await h.u.ensureEmployeeMain('E', main.id)
    const M = h.s.actorForSession(main.id)!
    const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'migrate the reports table' })
    await h.s.drain()
    const cs = h.s.line(clone.lineId)!.current_session_id!
    const C = h.s.actorForSession(cs)!
    return { h, main, ml, M, clone, cs, C }
}

describe('a live session is not replaced by the queue-wait revive', () => {
    test('session alive on a long turn, messages waiting > 10 min: no spawn, no archive', async () => {
        const { h, cs, clone } = await cloneWithHistory()
        h.runner.session(cs).presence = 'busy' // a long turn
        await h.s.post({ kind: 'user' }, { requestId: 'u', to: [clone.lineId], kind: 'message', text: 'and this', workLineId: clone.lineId })
        h.clock.advance(11 * MIN)
        expect(await h.s.reviveLine(clone.lineId)).toBe(false)
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(1) // only the first one
        expect(h.runner.session(cs).archived).toBe(false)
        expect(h.s.line(clone.lineId)!.current_session_id).toBe(cs)
        // The account is spent (account.rebind): that one may replace a live session.
        expect(await h.s.reviveLine(clone.lineId, { evenIfAlive: true })).toBe(true)
    })
})

describe('handoff to a new session after the old one died', () => {
    test('the first injection carries the brief, the last delivery, the last turns, open asks and decisions; the rebound event keeps it', async () => {
        const { h, clone, cs, C } = await cloneWithHistory()
        const r1 = h.runner.lastRound(cs)
        await h.turn(cs)
        // The old session's transcript (v1 messages table) — more than the handoff keeps.
        h.db.exec('CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT, content TEXT, created_at INTEGER)')
        for (let i = 0; i < 14; i++) {
            const role = i % 2 ? 'agent' : 'user'
            h.db.query('INSERT INTO messages VALUES (?, ?, ?, ?)').run(`m${i}`, cs, JSON.stringify({ role, content: { type: 'text', text: `turn ${i} ${'x'.repeat(50)}` } }), 1000 + i)
        }
        await h.s.deliver(C, { requestId: 'd1', lineId: clone.lineId, kind: 'draft', status: 'partial', text: 'half of the reports migrated' })
        await h.u.ask(C, { requestId: 'a1', to: 'parent', text: 'keep the old column?' })
        h.kernel.inbox.put({ kind: 'decision', title: 'drop the legacy table?', lineId: clone.lineId as never, employeeId: null, dedupeKey: 'd-1', payload: { question: 'drop?', options: [{ id: 'a', label: 'yes' }], source: 'test' } } as never)
        await h.s.drain()
        expect(r1).toBeTruthy()

        // The CLI exits; new work waits.
        h.clock.advance(5 * MIN)
        h.runner.session(cs).presence = 'offline'
        h.s.noteSessionEnded(cs)
        h.clock.advance(31_000)
        await h.s.tick()
        await h.s.post({ kind: 'user' }, { requestId: 'u2', to: [clone.lineId], kind: 'message', text: 'continue please', workLineId: clone.lineId })
        await h.s.tick()
        await h.s.drain()
        await new Promise((r) => setTimeout(r, 5)) // the spawn's bind runs after the executor answers
        await h.s.drain()

        const respawn = h.runner.spawns.at(-1)!
        expect(h.runner.spawns).toHaveLength(2)
        expect(respawn.resumeFrom).toEqual([cs] as never) // the same conversation, when the executor can
        const pack = respawn.handoff!
        expect(pack).toContain('[Matemind 交接]')
        expect(pack).toContain('migrate the reports table') // brief
        expect(pack).toContain('half of the reports migrated') // last delivery
        expect(pack).toContain('turn 13') // the newest turn
        expect(pack).not.toContain('turn 3 ') // older than the last 10
        expect(pack).toContain(`更早的内容见原始会话 ${cs}`)
        expect(pack).toContain('keep the old column?') // open ask
        expect(pack).toContain('drop the legacy table?') // open decision
        expect(pack.length).toBeLessThan(4000 + 1500 * 2 + 1000)

        const ns = h.s.line(clone.lineId)!.current_session_id
        const rebound = h.events("rebound").map((e) => JSON.parse(e.data)).find((d) => d.to === ns)
        expect(rebound.from).toBeNull()
        expect(rebound.handoff.previousSessionId).toBe(cs)
        expect(rebound.handoff.turns).toBe(10)
        expect(rebound.handoff.chars).toBeGreaterThan(200)
        // The digest matches the text the new session got (its first message, the status pack).
        const { createHash } = await import('node:crypto')
        const handoffText = pack.slice(pack.indexOf('[Matemind 交接]'))
        expect(rebound.handoff.sha256).toBe(createHash('sha256').update(handoffText).digest('hex').slice(0, 16))

        const gone = h.events('line_status').map((e) => JSON.parse(e.data)).find((d) => d.transition === 'session_gone')
        expect(gone).toMatchObject({ reason: 'cli_exited', sessionId: cs })
    })

    test('session_gone says runner_lost when the runner no longer lists the session', async () => {
        const { h, cs } = await cloneWithHistory()
        h.clock.advance(5 * MIN)
        h.runner.sessions.delete(cs)
        await h.s.onRunnerReconnect('default', await h.runner.listAlive())
        const gone = h.events('line_status').map((e) => JSON.parse(e.data)).find((d) => d.transition === 'session_gone')
        expect(gone).toMatchObject({ reason: 'runner_lost', sessionId: cs })
    })

    test('a first spawn gets no handoff', async () => {
        const { h } = await cloneWithHistory()
        expect(h.runner.spawns[0]!.handoff).toBeUndefined()
        expect(h.runner.spawns[0]!.resumeFrom).toBeUndefined()
    })

    test('a line whose session is gone goes on with the same conversation; one that dies at once tries it once more, then starts empty', async () => {
        const { h, clone, cs } = await cloneWithHistory()
        await h.turn(cs) // it took a round: not a start that failed
        h.db.run('CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT, content TEXT, created_at INTEGER, seq INTEGER)')
        h.db.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, ?)').run('m13', cs, JSON.stringify({ role: 'user', content: { type: 'text', text: 'turn 13' } }), h.clock.now(), 1)
        const spawn = h.runner.spawn.bind(h.runner)
        h.runner.spawn = async (req) => ({ ...(await spawn(req)), ...(req.resumeFrom ? { resumed: true } : {}) })
        const settle = async () => { await h.s.drain(); await new Promise((r) => setTimeout(r, 5)); await h.s.drain() }
        const end = async (sid: string) => {
            h.runner.session(sid).presence = 'offline'
            h.s.noteSessionEnded(sid)
            h.clock.advance(31_000)
            await h.s.tick()
        }
        await end(cs)
        await h.s.post({ kind: 'user' }, { requestId: 'u2', to: [clone.lineId], kind: 'message', text: 'continue please', workLineId: clone.lineId })
        await h.s.tick()
        await settle()
        const second = h.s.line(clone.lineId)!.current_session_id!
        expect(second).not.toBe(cs)
        const wakeOf = (sid: string) => h.events('rebound').map((e) => JSON.parse(e.data)).find((d) => d.to === sid)
        expect(wakeOf(second)).toMatchObject({ from: null, reason: 'wake', wake: { how: 'resumed' } })
        expect(wakeOf(second).handoff).toBeUndefined()
        // It ends before it takes a round (the user closed it, a crash): the conversation is still there.
        await end(second)
        h.clock.advance(MIN)
        await h.s.tick()
        await settle()
        expect(h.runner.spawns).toHaveLength(3)
        expect(h.runner.spawns[2]!.resumeFrom).toEqual([second, cs] as never)
        // The same again: no third try on that conversation, the handoff instead.
        await end(h.s.line(clone.lineId)!.current_session_id!)
        h.clock.advance(5 * MIN)
        await h.s.tick()
        await settle()
        expect(h.runner.spawns).toHaveLength(4)
        expect(h.runner.spawns[3]!.resumeFrom).toBeUndefined()
        expect(h.runner.spawns[3]!.handoff).toContain('turn 13') // from the session before the ones that died
    })

    test('it cannot take the conversation up right now: no empty session, the same conversation a minute later', async () => {
        const { h, clone, cs } = await cloneWithHistory()
        await h.turn(cs)
        const spawn = h.runner.spawn.bind(h.runner)
        let busy = true
        h.runner.spawn = async (req) => {
            if (busy && req.resumeFrom) throw new ResumeLater('原会话的进程还没退出')
            return { ...(await spawn(req)), ...(req.resumeFrom ? { resumed: true } : {}) }
        }
        const before = h.runner.spawns.length
        h.runner.session(cs).presence = 'offline'
        h.s.noteSessionEnded(cs)
        h.clock.advance(31_000)
        await h.s.tick()
        await h.s.post({ kind: 'user' }, { requestId: 'u2', to: [clone.lineId], kind: 'message', text: 'go', workLineId: clone.lineId })
        const settle = async () => { await h.s.tick(); await h.s.drain(); await new Promise((r) => setTimeout(r, 5)); await h.s.drain() }
        await settle()
        expect([h.runner.spawns.length, h.s.line(clone.lineId)!.current_session_id]).toEqual([before, null])
        busy = false
        h.clock.advance(MIN + 1000)
        await settle()
        const sid = h.s.line(clone.lineId)!.current_session_id
        expect(h.events('rebound').map((e) => JSON.parse(e.data)).find((d) => d.to === sid)).toMatchObject({ wake: { how: 'resumed' } })
    })

    test('several sessions in a row that were closed within seconds do not hide the one that had the conversation', async () => {
        const { h, clone, cs } = await cloneWithHistory()
        await h.turn(cs)
        const top = h.db.query<{ v: number }, [string]>('SELECT MAX(version) AS v FROM line_bindings WHERE line_id = ?').get(clone.lineId)!.v
        for (let i = 1; i <= 6; i++) h.db.query("INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at, unbound_at) VALUES (?, ?, ?, ?, 'wake', ?, ?)").run(`b${i}`, clone.lineId, `short-${i}`, top + i, h.clock.now(), h.clock.now())
        h.runner.session(cs).presence = 'offline'
        h.s.noteSessionEnded(cs)
        h.clock.advance(31_000)
        await h.s.tick()
        await h.s.post({ kind: 'user' }, { requestId: 'u2', to: [clone.lineId], kind: 'message', text: 'go', workLineId: clone.lineId })
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns.at(-1)!.resumeFrom).toContain(cs as never)
    })

    test('a conversation that cannot go on: the reason stands in the event, next to the handoff', async () => {
        const { h, clone, cs } = await cloneWithHistory()
        await h.turn(cs)
        const spawn = h.runner.spawn.bind(h.runner)
        h.runner.spawn = async (req) => ({ ...(await spawn(req)), ...(req.resumeFrom ? { resumed: false, notResumed: '换了机器' } : {}) })
        h.runner.session(cs).presence = 'offline'
        h.s.noteSessionEnded(cs)
        h.clock.advance(31_000)
        await h.s.tick()
        await h.s.post({ kind: 'user' }, { requestId: 'u2', to: [clone.lineId], kind: 'message', text: 'go', workLineId: clone.lineId })
        await h.s.tick()
        await h.s.drain()
        await new Promise((r) => setTimeout(r, 5))
        await h.s.drain()
        const sid = h.s.line(clone.lineId)!.current_session_id
        expect(h.events('rebound').map((e) => JSON.parse(e.data)).find((d) => d.to === sid)).toMatchObject({ wake: { how: 'handoff', why: '换了机器' }, handoff: { previousSessionId: cs } })
    })
})
