import { describe, expect, test } from 'bun:test'
import { listItems } from '../inbox/store'
import { SLEEP, Sleeper, type Leftover, type MachineMemory, type SleepMode, type SleepOptions, type SleepPort, type SleepReport } from './sleep'
import { linesHarness } from './testkit'

const MIN = 60_000
const server = (o: Partial<Leftover> = {}): Leftover => ({ pid: 1, command: 'npm run dev', cwd: '/w', ageSec: 9, rssMb: 300, ports: [5173], connections: 0, detached: false, ...o })

async function setup(mode: SleepMode = 'on', o: { memory?: () => MachineMemory | null; reports?: Record<string, SleepReport>; settle?: SleepPort['settle']; cannot?: string; options?: Partial<SleepOptions> } = {}) {
    const h = await linesHarness()
    const spawn = h.runner.spawn.bind(h.runner)
    h.runner.spawn = async (req) => ({ ...(await spawn(req)), ...(req.resumeFrom ? { resumed: true } : {}) })
    const checked: string[] = []
    const report = (sid: string) => o.reports?.[sid] ?? { busy: [], leftovers: [], rssMb: 400 }
    const port: SleepPort = {
        cannotResume: () => o.cannot ?? null, machineOf: () => 'm1', lastWordsAt: () => null, machines: () => ['m1'], memory: () => o.memory?.() ?? null,
        check: async (sid) => { checked.push(sid); return report(sid) },
        settle: o.settle ?? (async (sid) => ({ ok: true, closed: report(sid).leftovers.filter((l) => !l.detached), rssMb: report(sid).rssMb })),
    }
    const sleeper = new Sleeper(h.kernel, { scheduler: h.s } as never, port, mode, { idleMs: 60 * MIN, ...o.options })
    const main = h.runner.add()
    await h.u.ensureEmployeeMain('E', main.id)
    const M = h.s.actorForSession(main.id)!
    const settle = async () => { await h.s.drain(); await new Promise((r) => setTimeout(r, 5)); await h.s.drain() }
    const clone = async (key: string) => {
        const c = await h.u.spawnClone(M, { requestId: key, task: `job ${key}` })
        await h.s.drain()
        const sid = h.s.line(c.lineId)!.current_session_id!
        await h.turn(sid)
        return { id: c.lineId, sid }
    }
    const sessionOf = (id: string) => h.s.line(id)!.current_session_id
    const later = (min: number) => { h.clock.advance(min * MIN); return sleeper.tick(h.clock.now()) }
    const say = async (id: string, text: string) => { await h.s.post({ kind: 'user' }, { requestId: text, to: [id], kind: 'message', text, workLineId: id }); await h.s.tick(); await settle() }
    const rows = () => h.db.query('SELECT * FROM line_sleeps ORDER BY slept_at, rowid').all() as Record<string, unknown>[]
    return { h, main, M, clone, sessionOf, later, say, rows, checked, settle, sleeper }
}

describe('休眠', () => {
    test('the figures of the instance: six hours, one hour when handed in; at most 15 sessions on a machine', async () => {
        expect(SLEEP).toMatchObject({ idleMs: 360 * MIN, deliveredMs: 60 * MIN, maxAwake: 15, manyIdleMs: 30 * MIN })
        const t = await setup('on', { options: { idleMs: SLEEP.idleMs } })
        const open = await t.clone('open'), done = await t.clone('done')
        await t.h.s.deliver(t.h.s.actorForSession(done.sid)!, { requestId: 'd', lineId: done.id, text: 'here it is' })
        await t.settle()
        expect(t.h.s.line(done.id)!.status).toBe('delivered')
        t.h.runner.session(t.main.id).presence = 'busy' // it reads the result
        await t.later(61)
        expect([t.sessionOf(open.id), t.sessionOf(done.id)]).toEqual([open.sid, null])
        await t.later(300)
        expect(t.sessionOf(open.id)).toBeNull()
    })

    test('too many on one machine: only as many as it is over, longest idle first, from half an hour on', async () => {
        const t = await setup('on', { options: { idleMs: SLEEP.idleMs, maxAwake: 3 } })
        t.h.runner.session(t.main.id).presence = 'busy' // it counts, but it works
        const lines = []
        for (const k of ['a', 'b', 'c', 'd']) { lines.push(await t.clone(k)); t.h.clock.advance(MIN) }
        await t.later(20)
        expect(lines.map((c) => t.sessionOf(c.id) !== null)).toEqual([true, true, true, true])
        await t.later(15)
        expect(lines.map((c) => t.sessionOf(c.id) !== null)).toEqual([false, false, true, true])
        expect(t.rows().map((r) => r.why)).toEqual(['many', 'many'])
        await t.later(60)
        expect(lines.map((c) => t.sessionOf(c.id) !== null)).toEqual([false, false, true, true])
    })

    test('an hour idle: the process ends, the thing stays open; the next words wake it with the same conversation', async () => {
        const t = await setup()
        const c = await t.clone('a')
        expect(await t.later(59)).toBe(0)
        const before = t.h.s.line(c.id)!
        expect(await t.later(2)).toBeGreaterThan(0)
        await t.settle()
        expect(t.sessionOf(c.id)).toBeNull()
        expect(t.h.runner.session(c.sid).archived).toBe(true)
        expect(t.h.s.line(c.id)).toMatchObject({ status: before.status, updated_at: before.updated_at })
        await t.h.s.tick()
        expect(t.sessionOf(c.id)).toBeNull() // nothing to do: it sleeps on
        await t.say(c.id, 'go on')
        const sid = t.sessionOf(c.id)!
        expect(t.h.runner.spawns.at(-1)!.resumeFrom![0]).toBe(c.sid as never)
        expect(t.h.runner.lastRound(sid).items.map((i) => i.text)).toEqual(['go on'])
        expect(t.rows().find((r) => r.line_id === c.id)).toMatchObject({ mode: 'on', why: 'idle', freed_mb: 400, wake_how: 'resumed' })
        expect(t.rows().find((r) => r.line_id === c.id)!.wake_ms).toBeGreaterThanOrEqual(0)
    })

    test('it stays awake: on a turn, with words waiting, with an open ask of the last day, with work in the background', async () => {
        const reports: Record<string, SleepReport> = {}
        const t = await setup('on', { reports })
        const turn = await t.clone('turn'), ask = await t.clone('ask'), bg = await t.clone('bg')
        t.h.runner.session(turn.sid).presence = 'busy'
        await t.h.u.ask(t.h.s.actorForSession(ask.sid)!, { requestId: 'q', to: 'parent', text: 'which one?' })
        await t.h.s.drain()
        reports[bg.sid] = { busy: ['后台命令：sleep 900'], leftovers: [], rssMb: 400 }
        await t.later(61)
        for (const c of [turn, ask, bg]) expect(t.sessionOf(c.id)).toBe(c.sid)
        expect(t.checked).toContain(bg.sid)
        expect(t.checked).not.toContain(ask.sid)
        // Its CLI is not asked again every half minute.
        const n = t.checked.filter((s) => s === bg.sid).length
        await t.later(1)
        expect(t.checked.filter((s) => s === bg.sid)).toHaveLength(n)
        reports[bg.sid] = { busy: [], leftovers: [], rssMb: 400 }
        await t.later(10)
        expect(t.sessionOf(bg.id)).toBeNull()
    })

    test('waiting for the user is no reason to stay awake: his answer wakes it', async () => {
        const t = await setup()
        const c = await t.clone('a')
        t.h.kernel.inbox.put({ kind: 'decision', title: 'q', lineId: c.id as never, employeeId: null, dedupeKey: 'q', payload: { question: 'q', options: [], source: `line:${c.id}` } })
        await t.later(61)
        expect(t.sessionOf(c.id)).toBeNull()
        await t.h.s.userAnswered(c.id, '[decision] a', 'k1')
        await t.h.s.tick()
        await t.settle()
        expect(t.sessionOf(c.id)).not.toBeNull()
    })

    test('a session that could not go on with its conversation, or whose CLI does not answer, stays awake', async () => {
        const t = await setup('on', { cannot: '换了目录' })
        const c = await t.clone('a')
        await t.later(61)
        expect(t.sessionOf(c.id)).toBe(c.sid)
        const u = await setup('on', { settle: async () => { throw new Error('operation has timed out') } })
        const d = await u.clone('a')
        await u.later(61)
        expect(u.sessionOf(d.id)).toBe(d.sid)
        expect(u.rows()).toEqual([])
    })

    test('short of memory: the longest idle first, from ten minutes on, until enough is free', async () => {
        let usedPct = 85
        const t = await setup('on', { memory: () => ({ usedPct, limitMb: 4000, stallPct: 0, name: 'vm' }) })
        t.h.runner.session(t.main.id).presence = 'busy'
        const lines = []
        for (const k of ['a', 'b', 'c', 'd']) { lines.push(await t.clone(k)); t.h.clock.advance(MIN) }
        await t.later(4)
        expect(lines.map((c) => t.sessionOf(c.id) !== null)).toEqual([true, true, true, true]) // not ten minutes yet
        await t.later(10) // each frees 10 % of the room: 85 → 65 is two of them
        await t.settle()
        expect(lines.map((c) => t.sessionOf(c.id) !== null)).toEqual([false, false, true, true])
        expect(t.rows().map((r) => r.why)).toEqual(['memory', 'memory'])
        usedPct = 60
        await t.later(5)
        expect(lines.map((c) => t.sessionOf(c.id) !== null)).toEqual([false, false, true, true])
    })

    test('services: the idle one of the session is closed and it reads how to start it again; a detached one is left alone', async () => {
        const reports: Record<string, SleepReport> = {}
        const t = await setup('on', { reports })
        const c = await t.clone('a')
        reports[c.sid] = { busy: [], rssMb: 700, leftovers: [server(), server({ pid: 2, command: 'nohup node site.js', ports: [4340], detached: true })] }
        await t.later(61)
        await t.settle()
        await t.say(c.id, 'go on')
        const text = t.h.runner.lastRound(t.sessionOf(c.id)!).items[0]!.text
        expect(text).toStartWith('go on\n\n【背景】')
        expect(text).toContain('端口 5173：npm run dev（目录 /w）')
        expect(text).toContain('还开着')
        expect(text.indexOf('4340')).toBeGreaterThan(text.indexOf('还开着'))
        await t.h.turn(t.sessionOf(c.id)!)
        await t.say(c.id, 'and now')
        expect(t.h.runner.lastRound(t.sessionOf(c.id)!).items[0]!.text).toBe('and now') // said once
    })

    test('words that come while its CLI looks: it stays awake, and hears that a service was closed', async () => {
        const reports: Record<string, SleepReport> = {}
        const t = await setup('on', { reports, settle: async (sid) => {
            if (sid === c.sid) { t.h.runner.session(sid).presence = 'busy'; await t.h.s.post({ kind: 'user' }, { requestId: 'mid', to: [c.id], kind: 'message', text: 'wait', workLineId: c.id }) }
            return { ok: true, closed: reports[sid]?.leftovers ?? [], rssMb: 1 }
        } })
        const c = await t.clone('a')
        reports[c.sid] = { busy: [], rssMb: 700, leftovers: [server()] }
        await t.later(61)
        expect(t.sessionOf(c.id)).toBe(c.sid)
        expect(t.h.runner.session(c.sid).archived).toBe(false)
        t.h.runner.session(c.sid).presence = 'idle'
        await t.h.s.tick()
        await t.settle()
        expect(t.h.runner.lastRound(c.sid).items[0]!.text).toContain('npm run dev')
    })

    test('off asks nobody; dry writes down who would sleep, once a day, and ends nothing', async () => {
        const off = await setup('off'), a = await off.clone('a')
        await off.later(61)
        expect(off.checked).toEqual([])
        expect(off.sessionOf(a.id)).toBe(a.sid)
        const dry = await setup('dry'), b = await dry.clone('a')
        await dry.later(61)
        await dry.later(61)
        expect(dry.sessionOf(b.id)).toBe(b.sid)
        expect(dry.rows().filter((r) => r.line_id === b.id).map((r) => r.mode)).toEqual(['dry'])
        // Written down as if they were gone: too many on the machine picks as many as 'on' would.
        const many = await setup('dry', { options: { idleMs: SLEEP.idleMs, maxAwake: 2 } })
        many.h.runner.session(many.main.id).presence = 'busy'
        for (const k of ['a', 'b', 'c']) await many.clone(k)
        await many.later(31)
        await many.later(1)
        await many.later(1)
        expect(many.rows()).toHaveLength(2)
    })

    test('memory stays short: one card that says what holds it, and it goes when it is over', async () => {
        let memory: MachineMemory = { usedPct: 91, limitMb: 8000, stallPct: 66, name: 'vm-1' }
        const reports: Record<string, SleepReport> = {}
        const t = await setup('on', { memory: () => memory, reports })
        const c = await t.clone('big')
        reports[c.sid] = { busy: ['后台命令：python ua.py'], leftovers: [], rssMb: 3100 }
        reports[t.main.id] = { busy: ['x'], leftovers: [], rssMb: 10 }
        const cards = () => listItems(t.h.kernel, { status: 'open', limit: 10, kind: 'fault' }).items
        await t.later(11)
        expect(cards()).toEqual([])
        await t.later(4)
        await t.later(4)
        expect(cards()).toMatchObject([{ title: 'vm-1 内存吃紧，新会话可能起不来', count: 1 }])
        const detail = (cards()[0]!.payload as { detail: string }).detail
        expect(detail).toContain('91%')
        expect(detail).toContain('（3100 MB，后台命令：python ua.py）')
        memory = { ...memory, usedPct: 50, stallPct: 1 }
        await t.later(1)
        expect(cards()).toEqual([])
    })
})
