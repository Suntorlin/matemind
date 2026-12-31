/** What the same sender wrote next stands under the words of a round. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK, type InjectRound } from '@matemind/protocol/v2'
import { BEHIND_ALL, BEHIND_EACH, BEHIND_MAX } from './behind'
import { renderRound } from './render'
import { linesHarness } from './testkit'

/** Two employees, E and F, and the busy clone of E. */
async function busy(opts: Parameters<typeof linesHarness>[0] = {}) {
    const h = await linesHarness(opts)
    const e = h.runner.add(), f = h.runner.add()
    const main = await h.u.ensureEmployeeMain('E', e.id, 'main'), other = await h.u.ensureEmployeeMain('F', f.id, 'main')
    const E = h.s.actorForSession(e.id)!, F = h.s.actorForSession(f.id)!
    const { lineId } = await h.u.spawnClone(E, { requestId: 'c', task: 'job' })
    await h.s.drain()
    const sid = h.s.line(lineId)!.current_session_id!, C = h.s.actorForSession(sid)!, to = `line/${lineId}`
    let n = 0
    const tick = () => h.clock.advance(1_000)
    const tell = async (text: string, by = E) => { tick(); const r = await h.u.tell(by, { requestId: `t${n++}`, to, text }); await h.s.drain(); return r.lineId }
    const ask = async (text: string, by = E) => { tick(); const r = await h.u.ask(by, { requestId: `a${n++}`, to, text }); await h.s.drain(); return r.lineId }
    /** The words of a round, and what stands under them. */
    const next = async () => { tick(); await h.turn(sid); return read(h.runner.lastRound(sid)) }
    return { h, e, f, main, other, E, F, C, lineId, sid, tell, ask, next }
}
const read = (r: InjectRound) => {
    const last = r.items.at(-1)!.text.split(BACKGROUND_MARK)
    return { r, words: r.items.map((i) => i.text.split(BACKGROUND_MARK)[0]), under: last.slice(1).join('') }
}

describe('what the same sender wrote next', () => {
    test('the tell goes first, and the ask that takes it back is read with it; both still come, each on its own line', async () => {
        const t = await busy()
        const go = await t.tell('接着印，每次 50 张以内'), stop = await t.ask('叫停，不要再印。印了没有？')
        const first = await t.next()
        expect(first.words).toEqual(['接着印，每次 50 张以内'])
        expect(first.under).toContain('叫停，不要再印')
        expect(first.under).toContain('以后发的为准')
        expect(first.under).toMatch(/\d\d:\d\d:\d\d ask\] 叫停/)
        expect(first.r.items).toHaveLength(1)
        expect(renderRound(first.r).indexOf('叫停')).toBeGreaterThan(renderRound(first.r).indexOf('接着印'))
        // Nothing moved: the ask still waits, and comes in its own round with its own thread.
        expect(t.h.s.store.pendingFor(t.lineId).map((q) => q.work_line_id)).toEqual([stop])
        const second = await t.next()
        expect(t.h.s.line(go)!.status).toBe('closed')
        expect(second.r.items.map((i) => [i.kind, i.thread as string | undefined])).toEqual([['ask', stop]])
        expect(second.under).toBe('')
    })

    test('each answer goes to its own ask, also when one is answered before its round', async () => {
        const t = await busy(), asks = [await t.ask('一？'), await t.ask('二？'), await t.ask('三？')]
        const first = await t.next()
        expect(first.under).toContain('二？'); expect(first.under).toContain('三？')
        await t.h.u.answer(t.C, { requestId: 'r1', askLineId: asks[0]!, text: '答一' })
        await t.h.u.answer(t.C, { requestId: 'r3', askLineId: asks[2]!, text: '答三' }) // early: its question is not asked again
        const second = await t.next()
        expect(second.words).toEqual(['二？']); expect(second.under).toBe('')
        await t.h.u.answer(t.C, { requestId: 'r2', askLineId: asks[1]!, text: '答二' })
        const got = t.h.db.query<{ line_id: string; text: string; to_line_id: string }, []>("SELECT line_id, text, to_line_id FROM deliveries WHERE kind = 'answer' ORDER BY rowid").all()
        expect(got.map((d) => [d.line_id, d.text, d.to_line_id])).toEqual([[asks[0]!, '答一', t.main], [asks[2]!, '答三', t.main], [asks[1]!, '答二', t.main]])
        t.h.clock.advance(1_000); await t.h.turn(t.sid)
        expect(t.h.s.store.pendingFor(t.lineId)).toEqual([])
    })

    test('a turn that fails takes only its own message with it', async () => {
        const t = await busy(); await t.tell('先做甲'); const stop = await t.ask('先别做甲')
        await t.next()
        await t.h.turn(t.sid, 'failed')
        const now = read(t.h.runner.lastRound(t.sid))
        expect(now.r.items.map((i) => i.workLineId as string)).toEqual([stop])
    })

    test('somebody else, the user and Matemind are not the same sender', async () => {
        const t = await busy()
        await t.tell('甲的话'); await t.tell('乙的话', t.F)
        t.h.clock.advance(1_000)
        await t.h.s.post({ kind: 'user' } as never, { requestId: 'u', to: [t.lineId], kind: 'message', text: '用户的话', workLineId: t.lineId })
        expect((await t.next()).under).toBe('')
        const second = await t.next()
        expect(second.words).toEqual(['乙的话']); expect(second.under).toBe('')
        const third = await t.next()
        expect(third.words).toEqual(['用户的话']); expect(third.under).toBe('')
    })

    test('two senders in one round: each has its own part', async () => {
        const t = await busy()
        const say = async (by: typeof t.E, id: string, text: string) => { t.h.clock.advance(1_000); await t.h.s.post(by, { requestId: id, to: [t.lineId], kind: 'message', text, workLineId: t.lineId }) }
        t.h.s.store.addMember('m', t.lineId, t.other, 'worker' as never, t.h.clock.now())
        await say(t.E, 'p1', '甲一'); await say(t.F, 'p2', '乙一')
        await t.tell('甲二'); await t.tell('乙二', t.F)
        const { words, under } = await t.next()
        expect(words).toEqual(['甲一', '乙一'])
        expect(under.split('上面的话发于')).toHaveLength(3)
        expect(under).toContain(`employee/E, line/${t.main}`); expect(under).toContain(`employee/F, line/${t.other}`)
    })

    test('what is paused or closed does not come, so it is not shown', async () => {
        const t = await busy()
        await t.tell('第一条')
        const held = await t.ask('暂停的'), gone = await t.ask('取消的'); await t.ask('还在的')
        await t.h.s.update(t.E, { requestId: 'h', lineId: held, action: 'pause', reason: 'x' })
        await t.h.s.update(t.E, { requestId: 'g', lineId: gone, action: 'close' })
        const { under } = await t.next()
        expect(under).toContain('还在的')
        expect(under).not.toContain('暂停的'); expect(under).not.toContain('取消的')
        expect(under).toContain('又发了 1 条')
        // A paused destination gets nothing at all, as before.
        const p = await busy(); await p.tell('一'); await p.tell('二')
        await p.h.s.update(p.E, { requestId: 'h', lineId: p.lineId, action: 'pause', reason: 'x' })
        const before = p.h.runner.session(p.sid).rounds.length
        await p.h.turn(p.sid)
        expect(p.h.runner.session(p.sid).rounds).toHaveLength(before)
    })

    test('a scheduled run neither shows nor is shown', async () => {
        const t = await busy(), scope = (id: string, s: string) => t.h.db.query('UPDATE line_queue SET scope = ? WHERE work_line_id = ?').run(s, id)
        await t.tell('平常的'); const run = await t.tell('定时的'); scope(run, `run:${run}`); await t.tell('后来的')
        const first = await t.next()
        expect(first.under).toContain('后来的'); expect(first.under).not.toContain('定时的')
        const second = await t.next()
        expect(second.words).toEqual(['定时的']); expect(second.under).toBe('')
    })

    test('many: the newest are shown, in order, and the rest are counted', async () => {
        const t = await busy(); await t.tell('头一条')
        for (let i = 1; i <= BEHIND_MAX + 3; i++) await t.tell(`后面第${i}条。`)
        const { under } = await t.next()
        expect(under).toContain(`又发了 ${BEHIND_MAX + 3} 条`)
        expect(under).toContain(`只列最近的 ${BEHIND_MAX} 条，另外 3 条更早`)
        expect(under).not.toContain('后面第3条'); expect(under).toContain('后面第4条'); expect(under).toContain(`后面第${BEHIND_MAX + 3}条`)
        expect(under.indexOf('后面第4条')).toBeLessThan(under.indexOf('后面第5条'))
    })

    test('long: head and end of each are kept, all together stay in bounds, the last word always stands', async () => {
        const t = await busy(); await t.tell('头一条')
        for (let i = 1; i <= 8; i++) await t.tell(`开头${i} ${'长😀'.repeat(4_000)} 结尾${i}`)
        const { under } = await t.next()
        expect(under).toContain('开头8'); expect(under).toContain('结尾8'); expect(under).toContain('中间略去')
        expect(under).not.toContain('开头1 ')
        expect(under.length).toBeLessThan(BEHIND_ALL + BEHIND_EACH * 2 + 1_000)
        expect(under).not.toContain('\uFFFD'); expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(under)).toBe(false)
    })

    test('its background and its marker stay out', async () => {
        const t = await busy(); await t.tell('一'); await t.tell(`二 [m:zz1]${BACKGROUND_MARK}只是背景`)
        const { r, under } = await t.next()
        expect(under).toContain('二'); expect(under).not.toContain('[m:zz1]'); expect(under).not.toContain('只是背景')
        expect(renderRound(r).split(BACKGROUND_MARK)).toHaveLength(2)
    })

    test('the same round sent again reads the same, also when more came in between', async () => {
        const t = await busy(); await t.tell('一'); await t.tell('二')
        t.h.runner.injectDown.add(t.sid)
        t.h.clock.advance(1_000); await t.h.turn(t.sid) // the round is claimed, the send is lost
        const sent: InjectRound[] = [], real = t.h.runner.inject.bind(t.h.runner)
        t.h.runner.inject = async (s, r, o) => { sent.push(structuredClone(r)); return real(s, r, o) }
        t.h.clock.advance(26_000); await t.h.s.tick(); await t.h.s.drain()
        t.h.runner.injectDown.delete(t.sid)
        await t.tell('三')
        t.h.clock.advance(26_000); await t.h.s.tick(); await t.h.s.drain()
        expect(sent).toHaveLength(2)
        expect(sent[1]!.roundId).toBe(sent[0]!.roundId)
        expect(sent[1]!.items).toEqual(sent[0]!.items)
        expect(read(sent[0]!).under).toContain('二'); expect(read(sent[0]!).under).not.toContain('三')
        expect((await t.next()).under).toContain('三')
    })
})
