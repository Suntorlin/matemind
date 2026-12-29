/** 用户关掉一条线: who opened it hears so, from whom, and that it stays closed. */
import { describe, expect, test } from 'bun:test'
import { withClosed, withoutClosed } from './closeNotice'
import { linesHarness } from './testkit'

const USER = { kind: 'user' } as const
async function world() {
    const h = await linesHarness()
    const main = h.runner.add()
    const mainLine = await h.u.ensureEmployeeMain('E', main.id, 'main')
    const M = () => h.s.actorForSession(main.id)!
    const clone = async (id: string, title: string) => { const c = await h.u.spawnClone(M(), { requestId: id, task: `做 ${title}`, title } as never); await h.s.drain(); return c.lineId }
    const close = (lineId: string, id = `x:${lineId}`, actor: any = USER, over = {}) => h.s.update(actor, { requestId: id, lineId, action: 'close', force: true, ...over })
    const notices = (line = mainLine as string) => h.db.query<{ text: string; status: string }, [string]>(`SELECT text, status FROM line_queue WHERE destination_line_id = ? AND kind = 'notice' ORDER BY created_at, rowid`).all(line)
    /** What the session of the opener got. */
    const heard = () => h.runner.session(main.id).rounds.flatMap((r) => r.items).filter((i) => i.kind === 'notice').map((i) => i.text)
    const later = async (ms: number) => { h.clock.advance(ms); await h.s.tick(); await h.s.drain() }
    return { h, main, mainLine: mainLine as string, M, clone, close, notices, heard, later }
}

describe('the user closes a thing somebody opened', () => {
    test('running or not, the opener hears it once, in these words, after a short wait', async () => {
        const w = await world()
        const idle = await w.clone('a', '夜间底图')
        await w.h.turn(w.h.s.line(idle)!.current_session_id!)
        await w.close(idle)
        await w.later(3_000)
        expect(w.heard()).toEqual([])
        await w.later(6_000)
        expect(w.heard()).toEqual([`[Matemind] 用户关了这条：《夜间底图》（line/${idle}）。停手，不要重开。还差什么，用一句话告诉用户，由他定。`])
    })
    test('its message was being worked on: said in the same notice, with the number of the message', async () => {
        const w = await world()
        const id = await w.clone('a', '夜间底图'), sid = w.h.s.line(id)!.current_session_id!
        await w.h.turn(sid)
        await w.h.s.post(w.M(), { requestId: 'p', to: [id], kind: 'message', text: '[m:k7] 再改一版', workLineId: id })
        await w.h.s.drain()
        const r = w.h.runner.lastRound(sid)
        await w.h.s.onRoundAck(sid as never, r.roundId, r.bindingVersion, 'running')
        await w.close(id)
        await w.later(9_000)
        expect(w.notices()).toHaveLength(1)
        expect(w.heard()[0]).toContain('[uncertain:k7] 用户关了这条')
        expect(w.heard()[0]).toContain('当时正在做，可能做了一半')
    })
    test('several in a row: one notice; one brought back in time is not in it; the line that closed with its parent hears nothing', async () => {
        const w = await world()
        const [a, b, c] = [await w.clone('a', '甲'), await w.clone('b', '乙'), await w.clone('c', '丙')]
        const under = await w.h.u.spawnClone(w.h.s.actorForSession(w.h.s.line(c)!.current_session_id!)!, { requestId: 'u', task: '丙的一部分' })
        await w.h.s.drain()
        for (const id of [a, b, c]) { await w.close(id); await w.later(1_000) }
        await w.h.s.update(USER, { requestId: 're', lineId: b, action: 'reopen' } as never)
        await w.later(9_000)
        expect(w.heard()).toHaveLength(1)
        expect(w.heard()[0]).toBe(`[Matemind] 用户关了这 2 条：\n- 《甲》（line/${a}）\n- 《丙》（line/${c}，连同它下面 1 条）\n停手，不要重开。还差什么，用一句话告诉用户，由他定。`)
        expect(w.notices(c)).toEqual([])
        expect(w.notices(under.lineId)).toEqual([])
    })
    test('nobody is told when it was brought back, when the opener is closed too, or when the user opened it; the user gets no card', async () => {
        const w = await world()
        const a = await w.clone('a', '甲'), b = await w.clone('b', '乙'), own = await w.clone('c', '用户自己开的')
        w.h.db.query("UPDATE work_lines SET upstream = 'user' WHERE id = ?").run(own)
        const inbox = () => w.h.db.query<{ n: number }, []>('SELECT count(*) AS n FROM inbox_items').get()!.n, before = inbox()
        await w.close(a)
        await w.h.s.update(USER, { requestId: 're', lineId: a, action: 'reopen' } as never)
        await w.close(own)
        await w.later(9_000)
        expect(w.heard()).toEqual([])
        const under = await w.h.u.spawnClone(w.h.s.actorForSession(w.h.s.line(b)!.current_session_id!)!, { requestId: 'u', task: '小活' })
        await w.h.s.drain()
        await w.close(under.lineId)
        await w.close(b)
        const spawned = w.h.runner.spawns.length
        await w.later(9_000)
        expect(w.notices(b).every((n) => n.status !== 'pending')).toBe(true)
        expect(w.h.runner.spawns.length).toBe(spawned)
        expect(inbox()).toBe(before)
    })
    test('an ask of an employee, closed by the user: the one who asked hears it', async () => {
        const w = await world()
        const other = w.h.runner.add()
        await w.h.u.ensureEmployeeMain('F', other.id, 'other')
        const to = `line/${(w.h.s.actorForSession(other.id) as { lineId: string }).lineId}`
        const ask = await w.h.u.ask(w.M(), { requestId: 'q', to, text: '用哪张图？' })
        await w.h.s.drain()
        await w.close(ask.lineId)
        await w.later(9_000)
        expect(w.heard()[0]).toContain(`（line/${ask.lineId}`)
    })
})

describe('somebody else closes it', () => {
    test('a colleague or Matemind: as before only for a message that was running, now with who it was, and not 「不要重开」', async () => {
        for (const [actor, who] of [[null, '你'], [{ kind: 'system', component: 'lines' }, '系统']] as const) {
            const w = await world()
            const quiet = await w.clone('q', '安静的'), id = await w.clone('a', '在跑的'), sid = w.h.s.line(id)!.current_session_id!
            await w.h.turn(w.h.s.line(quiet)!.current_session_id!)
            const r = w.h.runner.lastRound(sid)
            await w.h.s.onRoundAck(sid as never, r.roundId, r.bindingVersion, 'running')
            await w.close(quiet, 'x1', actor ?? w.M())
            await w.close(id, 'x2', actor ?? w.M())
            await w.later(9_000)
            const all = w.notices().map((n) => n.text)
            expect(all).toHaveLength(1)
            expect(all[0]).toContain(`${who}关了《在跑的》（line/${id}）`)
            expect(all[0]).not.toContain('不要重开')
        }
    })
})

test('the words: a title with its own brackets, the same line twice, the last one taken out', () => {
    const one = withClosed(null, { lineId: 'a', title: '《书》单', below: 0, ran: false })
    expect(one).toContain('《书单》（line/a）')
    const two = withClosed(`[Matemind] ${one}`, { lineId: 'b', title: '', below: 2, ran: true }, '[uncertain:x]')
    expect(two).toStartWith('[uncertain:x] 用户关了这 2 条：')
    expect(withClosed(two, { lineId: 'a', title: '书单', below: 0, ran: false }).match(/line\/a/g)).toHaveLength(1)
    expect(withoutClosed(two, 'a')).toContain('用户关了这条：《没有标题》（line/b，连同它下面 2 条，当时正在做，可能做了一半）')
    expect(withoutClosed(one, 'a')).toBeNull()
})
