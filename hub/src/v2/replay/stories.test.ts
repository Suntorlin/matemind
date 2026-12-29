/**
 * Whole stories from end to end, in the order and at the pace they happen: the sessions are stand-ins, and each test says what the
 * user must see. The stories and all words in them are made up. A new kind of defect gets a story here.
 */
import { describe, expect, test } from 'bun:test'
import { DECIDE, deskApp } from '../desk/testkit'
import { linesHarness } from '../lines/testkit'

const MIN = 60_000, user = { kind: 'user' } as const
const at = (m: number, d: number, h: number, mi: number) => Date.UTC(2026, m - 1, d, h - 9, mi)

async function desk(at: number) {
    const t = await deskApp({ gate: 'off', at }), { mainId, session } = await t.employee('E')
    const turn = async (sid: string, text?: string) => {
        const r = t.runner.lastRound(sid)
        if (t.runner.session(sid).ledger.get(r.roundId) === 'done') throw new Error('no round is running')
        t.runner.session(sid).ledger.set(r.roundId, 'done'); t.runner.session(sid).presence = 'idle'
        await t.rt.roundReady({ sessionId: sid, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: r.roundId } as never); await t.s.drain()
    }
    /** A real session connects some seconds after its start; the stand-in is announced here. */
    const on = new Set<string>([session.id])
    const online = async () => { for (const s of t.runner.sessions.values()) if (!on.has(s.id) && !s.archived) { on.add(s.id); await t.rt.sessionOnline(s.id); await t.s.drain() } }
    const settle = async (ms = 0) => { t.clock.advance(ms); for (let i = 0; i < 2; i++) { await t.s.tick(); await t.s.drain(); await online() } }
    const say = async (lineId: string, text: string) => { const r = await t.http('POST', '/compose', { text, attachmentIds: [], to: { kind: 'line', lineId }, requestId: t.rid() }); await t.s.drain(); return r }
    const sid = (l: string) => t.s.line(l)!.current_session_id!
    /** The words a session really got. */
    const heard = (s: string) => t.runner.session(s).rounds.flatMap((r) => r.items.map((i) => i.text)).join('\n')
    const everHeard = (text: string) => [...t.runner.sessions.keys()].some((s) => heard(s).includes(text))
    const row = (text: string) => t.db.query('SELECT status, error FROM line_queue WHERE text LIKE ? ORDER BY rowid DESC LIMIT 1').get(`%${text}%`) as { status: string; error: string | null } | null
    return { ...t, mainId, main: session, turn, online, settle, say, sid, heard, everHeard, row }
}

describe('stories', () => {
    test('a question passed on to 小哈 reaches 小哈', async () => {
        const t = await desk(at(12, 1, 15, 0)), x = await t.employee('X', '小哈')
        t.db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default','X','overseer',1)`).run()
        await t.app.mcp.call('send', t.s.actorForSession(t.main.id) as never, { to: 'xiaoha', kind: 'ask', text: '花店的地址发出去没有？', request_id: 'a1' })
        await t.settle()
        expect(t.heard(x.session.id)).toContain('花店的地址发出去没有？')
    })

    test('an hourly check that says OK does not stand under 交给你看的', async () => {
        const t = await desk(at(12, 2, 17, 0))
        const { lineId } = await t.s.open({ kind: 'system', component: 'schedule' } as never, { kind: 'run', requestId: t.rid(), parentId: t.mainId, upstream: 'schedule', employeeId: 'E', title: '每小时看一次', brief: '看一次', message: { text: '看一次' } } as never)
        await t.settle()
        await t.app.mcp.call('line_deliver', t.s.actorForSession(t.sid(lineId)) as never, { text: 'OK，无告警', request_id: t.rid() })
        await t.turn(t.sid(lineId))
        expect((t.rt.standings().of(t.s.line(lineId)!) as { place: string }).place).not.toBe('given')
    })

    test('a question put away stays away when only a remark in brackets changes', async () => {
        const t = await desk(at(12, 3, 21, 0)), item = await t.item(t.mainId, '橱窗方案')
        t.report('R1', '方案', DECIDE('橱窗的灯要不要也换？', '换：坏一盏就整排换（推荐）', '先不换'), { sessionId: item.sessionId })
        const id = (await t.http('GET', '/asks')).body.items[0].id
        expect((await t.http('POST', '/ask-marks', { op: 'close', ids: [id], requestId: t.rid() })).status).toBe(200)
        t.clock.advance(3 * MIN)
        t.db.query("UPDATE reports SET markdown = ?, updated_at = ? WHERE id = 'R1'").run(DECIDE('橱窗的灯要不要也换？（昨天坏过一次）', '换：整排换（推荐）', '先不换'), t.clock.now())
        expect((await t.http('GET', '/asks')).body.items.map((a: any) => a.question)).toEqual([])
    })

    test('woken while the old process still ends: not an empty session', async () => {
        const h = await linesHarness()
        const M = await h.u.ensureEmployeeMain('E', h.runner.add().id, 'E')
        const main = typeof M === 'string' ? M : (h.db.query("SELECT line_id FROM line_slots WHERE slot_key='main' AND employee_id='E'").get() as any).line_id
        const { lineId } = await h.s.open(user as never, { kind: 'clone', requestId: 'c', parentId: main, upstream: 'user', employeeId: 'E', title: '花材', brief: '查', message: { text: '查' } } as never)
        await h.s.drain()
        const first = h.s.line(lineId)!.current_session_id!
        await h.turn(first)
        const spawn = h.runner.spawn.bind(h.runner)
        let tries = 0
        // While the old process has not ended, the runner cannot take the conversation up. The first try fails, the next one works.
        const { ResumeLater } = await import('../lines/errors') as any
        h.runner.spawn = async (req: any) => {
            if (req.resumeFrom && tries++ === 0) throw new (ResumeLater ?? Error)('原会话的进程还没退出')
            return { ...(await spawn(req)), ...(req.resumeFrom ? { resumed: true } : {}) } as never
        }
        h.runner.session(first).presence = 'offline'; h.s.noteSessionEnded(first as never)
        h.clock.advance(31_000); await h.s.tick()
        await h.s.post(user as never, { requestId: 'u', to: [lineId], kind: 'message', text: '接着说', workLineId: lineId } as never)
        for (let i = 0; i < 8; i++) { h.clock.advance(MIN); await h.s.tick(); await h.s.drain(); await new Promise((r) => setTimeout(r, 3)); await h.s.drain() }
        const now = h.s.line(lineId)!.current_session_id!
        expect(h.runner.session(now).rounds.flatMap((r) => r.items.map((i) => i.text)).join()).toContain('接着说')
        expect(h.runner.spawns.at(-1)!.resumeFrom).toBeDefined()
    })

    test('a session that says it is busy without a round still gets the words', async () => {
        const t = await desk(at(12, 4, 21, 0))
        const sid = t.main.id
        await t.say(t.mainId, '第一句'); await t.turn(sid)
        t.runner.session(sid).presence = 'busy'; t.rt.sessionBusy(sid)
        ;(t.runner as any).busyFrom?.set(sid, t.clock.now())
        // The CLI says busy with every heartbeat.
        const presence = t.runner.presence; t.runner.presence = (id: string) => (id === sid ? 'busy' : presence(id)) as never
        await t.say(t.mainId, '今天的花单呢')
        for (let i = 0; i < 72; i++) await t.settle(10 * MIN)
        expect(t.heard(sid)).toContain('今天的花单呢')
    })

    test.each(['clone', 'run'] as const)('the user goes on with a finished %s', async (kind) => {
        const t = await desk(at(12, 5, 8, 0))
        const { lineId } = await t.s.open((kind === 'run' ? { kind: 'system', component: 'schedule' } : user) as never, { kind, requestId: t.rid(), parentId: t.mainId, upstream: kind === 'run' ? 'schedule' : 'user', employeeId: 'E', title: '巡检', brief: '看', message: { text: '看' } } as never)
        await t.settle()
        await t.s.update({ kind: 'rule', ruleKey: 'patrol.archive_stale_run' } as never, { requestId: t.rid(), lineId, action: 'close' }); await t.s.drain()
        const r = await t.say(lineId, '这个怎么又出现了，原因呢')
        await t.settle()
        expect(r.status).toBe(200)
        expect(t.row('这个怎么又出现了')?.status).not.toBe('canceled')
        expect(t.everHeard('这个怎么又出现了')).toBe(true)
    })

    test.each([['accept', 'waits'], ['close', 'waits'], ['close', 'runs']] as const)('a colleague may not end a thing (%s) over words of the user that nobody answered (%s)', async (action, his) => {
        const t = await desk(at(12, 6, 16, 0)), boss = t.s.actorForSession(t.main.id) as never
        const { lineId } = await t.s.open(boss, { kind: 'clone', requestId: t.rid(), title: '菜单样式', brief: '出样张', message: { text: '出样张' } } as never)
        await t.settle(); const sid = t.sid(lineId)
        await t.app.mcp.call('line_deliver', t.s.actorForSession(sid) as never, { text: '样张做好了', request_id: t.rid() })
        if (his === 'runs') await t.turn(sid)
        t.clock.advance(3000)
        await t.say(lineId, '新菜单 地址给我一份')
        t.clock.advance(13_000)
        const res = await t.app.mcp.call('line_update', boss, { line_id: lineId, op: action, ...(action === 'accept' ? { delivery_id: t.s.store.spec(lineId)!.final_delivery_id } : {}), request_id: t.rid() })
        expect(res).toMatchObject({ status: 200, body: { next: expect.stringContaining('用户刚在这件里说了话') } })
        await t.turn(sid); await t.settle(MIN)
        expect(t.heard(sid)).toContain('地址给我一份')
        expect(t.row('地址给我一份')!.status).not.toMatch(/canceled|uncertain/)
        // Once they are answered, the colleague can close it.
        if (his === 'waits') await t.turn(sid)
        await t.app.mcp.call('line_update', boss, { line_id: lineId, op: 'close', request_id: t.rid() })
        expect(t.s.line(lineId)!.status).toBe('closed')
    })

    test('stopped, and the agent does not answer: the next words arrive, at the latest after 放开它', async () => {
        const t = await desk(at(12, 7, 16, 0)), item = await t.item(t.mainId, '片头动画'); await t.online()
        const r = t.runner.lastRound(item.sessionId)
        await t.s.onRoundAck(item.sessionId as never, r.roundId, r.bindingVersion, 'running'); t.runner.session(item.sessionId).ledger.set(r.roundId, 'running')
        await t.settle(5 * MIN)
        await t.s.stopRounds(user as never, { requestId: t.rid(), lineId: item.lineId }); await t.s.drain()
        // The runner is connected, but the round never ends.
        const presence = t.runner.presence; t.runner.presence = (id: string) => (id === item.sessionId ? 'busy' : presence(id)) as never
        await t.say(item.lineId, '现在做到哪了')
        let waited = -1
        for (let i = 1; i <= 36; i++) { await t.settle(5 * MIN); if (t.everHeard('现在做到哪了')) { waited = i * 5; break } }
        // When the session does not end it, the page offers 放开它. After that the words must arrive.
        if (waited < 0) { await (t.s as any).release(user, { requestId: t.rid(), lineId: item.lineId }); for (let i = 0; i < 4; i++) await t.settle(MIN) }
        expect({ byItself: waited > 0, arrived: t.everHeard('现在做到哪了') }).toMatchObject({ arrived: true })
    })
})
