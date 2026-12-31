/** Who waits for a line (waiting_on) is woken once when that line hands in elsewhere, ends or stands still. */
import { describe, expect, test } from 'bun:test'
import { LineScheduler } from './scheduler'
import { linesHarness } from './testkit'
import { LineUsages } from './usages'
import { markWait, STILL_MS } from './waits'

const USER = { kind: 'user' } as const
/** E has two items of the user, W and T. W sent out a helper H, and W and T are parts of one main dialogue. */
async function world() {
    const h = await linesHarness()
    const e = h.runner.add()
    const main = await h.u.ensureEmployeeMain('E', e.id, 'main') as string
    const E = h.s.actorForSession(e.id)!
    let n = 0
    const w = { h, main, E, s: h.s as LineScheduler, u: h.u as LineUsages }
    const item = async (title: string, upstream: 'user' | 'line' = 'user', by: any = USER, parentId = main) => {
        const { lineId } = await w.s.open(by, { kind: 'clone', requestId: `o${n++}`, parentId, upstream, title, brief: title, message: { text: title } } as never)
        await w.s.drain()
        const sid = h.s.line(lineId)!.current_session_id!
        return { lineId, sid, actor: h.s.actorForSession(sid)! }
    }
    const later = async (ms: number) => { h.clock.advance(ms); await w.s.tick(); await w.s.drain() }
    const W = await item('合并手册'), T = await item('改登录')
    /** In a round of W: it marks whom it waits for, and the round ends. */
    const waits = async (who: string, what = '做完', minutes = 720) => {
        const r = h.runner.lastRound(W.sid)
        await w.s.onRoundAck(W.sid, r.roundId, r.bindingVersion, 'running')
        const res = markWait(h.kernel, h.s.actorForSession(W.sid)!, { who, what, minutes })
        h.clock.advance(1_000)
        h.runner.session(W.sid).presence = 'idle'
        await w.s.onReady({ sessionId: W.sid, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'm' }); await w.s.drain()
        return res
    }
    return Object.assign(w, {
        W, T, item, later, waits,
        turn: h.turn,
        /** What woke W. */
        woken: () => h.db.query<{ text: string }, [string]>("SELECT text FROM line_queue WHERE destination_line_id = ? AND kind = 'notice' AND text LIKE '%你在等%' ORDER BY created_at, rowid").all(W.lineId).map((r) => r.text),
        restart: async () => { w.s = new LineScheduler(h.kernel); w.u = new LineUsages(w.s); await w.s.recover(); await w.s.drain() },
        close: (lineId: string, actor: any = USER) => w.s.update(actor, { requestId: `x${n++}`, lineId, action: 'close', force: true }),
        cards: () => h.db.query<{ n: number }, []>('SELECT count(*) AS n FROM inbox_items').get()!.n,
    })
}

describe('what it waits for is over', () => {
    test('a line it names by number hands in to somebody else: woken once, with what was handed in; the user gets no card for it', async () => {
        const w = await world()
        const res = await w.waits(`改登录的同事（line/${w.T.lineId.slice(0, 8)}）`, '给新提交号')
        expect(res.who).toContain(`line/${w.T.lineId}`); expect(res.who).toContain('会叫醒你')
        await w.later(60_000); expect(w.woken()).toEqual([])
        await w.s.deliver(w.T.actor, { requestId: 'd', text: '新提交号是 abc1234，测试都过' })
        await w.turn(w.T.sid)
        const cards = w.cards()
        await w.later(2_000); expect(w.woken()).toEqual([]) // more may follow at once
        await w.later(8_000)
        expect(w.woken()).toHaveLength(1)
        expect(w.woken()[0]).toContain('你在等「改登录的同事'); expect(w.woken()[0]).toContain('《改登录》'); expect(w.woken()[0]).toContain('新提交号是 abc1234')
        expect(w.h.runner.lastRound(w.W.sid).items.at(-1)!.text).toContain('新提交号是 abc1234')
        expect(w.cards()).toBe(cards)
    })

    test('it is closed without a hand-in: by the user, by a colleague; the words of the mark need not name it when it was sent out by the one who waits', async () => {
        const w = await world(), H = await w.item('做网页', 'line', w.W.actor, w.W.lineId)
        await w.turn(H.sid); await w.waits('分身')
        await w.close(H.lineId, w.E); await w.later(9_000)
        expect(w.woken()).toHaveLength(1)
        expect(w.woken()[0]).toContain('《做网页》'); expect(w.woken()[0]).toContain('被同事关了'); expect(w.woken()[0]).toContain('没有交付')
        await w.waits(`line/${w.T.lineId}`); await w.close(w.T.lineId); await w.later(9_000)
        expect(w.woken().at(-1)).toContain('被用户关了，不要重开')
    })

    test('it stands still: said after 10 minutes, with why; not while it works, waits itself, or asks the user', async () => {
        const w = await world()
        await w.waits(`line/${w.T.lineId}`)
        await w.later(STILL_MS + 60_000); expect(w.woken()).toEqual([]) // its round runs
        const r = w.h.runner.lastRound(w.T.sid)
        await w.s.onRoundAck(w.T.sid, r.roundId, r.bindingVersion, 'running')
        markWait(w.h.kernel, w.T.actor, { who: 'CI', what: '跑完', minutes: 30 })
        await w.turn(w.T.sid)
        await w.later(STILL_MS + 60_000); expect(w.woken()).toEqual([]) // it waits for the CI
        w.h.kernel.inbox.put({ kind: 'decision', title: '？', lineId: w.T.lineId as never, employeeId: 'E', dedupeKey: 'q', payload: { question: '？', options: [], source: 'x' } } as never)
        await w.later(20 * 60_000); expect(w.woken()).toEqual([]) // the user has its question
        w.h.db.exec("UPDATE inbox_items SET status = 'dismissed'")
        await w.later(6_000)
        expect(w.woken()).toHaveLength(1)
        expect(w.woken()[0]).toMatch(/停住 \d+ 分钟了，没有人在动：上一轮做完了，没有交付/)
        await w.waits(`line/${w.T.lineId}`); await w.later(60 * 60_000)
        expect(w.woken()).toHaveLength(1) // told of this standstill already
    })

    test('a paused one says so', async () => {
        const w = await world()
        await w.turn(w.T.sid); await w.waits(`line/${w.T.lineId}`)
        await w.s.update(USER, { requestId: 'p', lineId: w.T.lineId, action: 'pause', reason: 'user' })
        await w.later(STILL_MS + 10_000)
        expect(w.woken()[0]).toContain('它被暂停着')
    })

    test('nothing to tell: the hand-in came to it by itself, a helper that had handed in is put away, a name nobody can place, the time is over', async () => {
        const w = await world(), H = await w.item('做网页', 'line', w.W.actor, w.W.lineId)
        await w.waits('分身')
        await w.s.deliver(H.actor, { requestId: 'd', text: '网页好了' }); await w.turn(H.sid)
        await w.later(9_000); expect(w.woken()).toEqual([]) // the result woke it
        await w.waits('店面设计师', '看稿'); await w.close(H.lineId, { kind: 'rule', ruleKey: 'patrol' } as never)
        await w.close(w.T.lineId); await w.later(STILL_MS + 60_000)
        expect(w.woken()).toEqual([])
        expect((await world().then((x) => x.waits('店面设计师'))).who).toBe('店面设计师')
        const v = await world(); await v.waits(`line/${v.T.lineId}`, '做完', 5); await v.later(6 * 60_000); await v.close(v.T.lineId); await v.later(9_000)
        expect(v.woken()).toEqual([])
    })
})

describe('twice, at the same time, and over a restart', () => {
    test('two of them within seconds: one message with both', async () => {
        const w = await world(), H = await w.item('做网页', 'line', w.W.actor, w.W.lineId)
        await w.turn(H.sid); await w.waits(`分身和 line/${w.T.lineId}`)
        await w.close(H.lineId, w.E); await w.later(4_000); await w.close(w.T.lineId, w.E); await w.later(5_000); await w.later(9_000)
        expect(w.woken()).toHaveLength(1)
        expect(w.woken()[0]).toContain('《做网页》'); expect(w.woken()[0]).toContain('《改登录》')
    })

    test('told once: also when it marks the same again, and when the hub starts again before or after', async () => {
        const w = await world()
        await w.waits(`line/${w.T.lineId}`); await w.close(w.T.lineId, w.E)
        await w.restart(); await w.later(9_000)
        expect(w.woken()).toHaveLength(1)
        await w.restart(); await w.later(9_000); expect(w.woken()).toHaveLength(1)
        await w.waits(`line/${w.T.lineId}`); await w.later(9_000); await w.later(STILL_MS)
        expect(w.woken()).toHaveLength(1) // else it would be woken every few seconds for nothing
    })

    test('other words came at the same moment: they woke it, so there is no second message', async () => {
        const w = await world()
        await w.waits(`line/${w.T.lineId}`); await w.close(w.T.lineId, w.E)
        await w.s.post(USER, { requestId: 'u', to: [w.W.lineId], kind: 'message', text: '怎么样了', workLineId: w.W.lineId }); await w.s.drain()
        await w.later(9_000); await w.later(9_000)
        expect(w.woken()).toEqual([])
    })
})
