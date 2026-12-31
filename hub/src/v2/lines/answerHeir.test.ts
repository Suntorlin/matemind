/** The line that asked is over when the user answers: somebody still does it. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { DECIDE, deskApp } from '../desk/testkit'
import { getLinesRuntime } from './runtime'

const USER = { kind: 'user' } as const
async function world() {
    const t = await deskApp(), a = await t.employee('A', 'Oven Planner'), item = await t.item(a.mainId, '换新菜单')
    let n = 0
    const card = (lineId: string, question = '新菜单今天开卖吗？', source = `line:${lineId}`) => {
        const key = `d${n++}`
        t.kernel.inbox.put({ kind: 'decision', title: question, lineId: lineId as never, employeeId: 'A', dedupeKey: key, payload: { question, options: [{ id: 'a', label: '今天就卖' }, { id: 'b', label: '先不卖' }], source } } as never)
        return (t.db.query('SELECT id FROM inbox_items WHERE dedupe_key = ?').get(key) as { id: string }).id
    }
    const answer = async (id: string, optionId = 'a') => expect((await t.http('POST', `/asks/${encodeURIComponent(`inbox:${id}`)}/answer`, { optionId, requestId: `a${n++}` })).status).toBe(200)
    /** What the outbox does with the answer; it may do it more than once. */
    const pass = async () => {
        for (const row of t.db.query("SELECT id, payload FROM outbox WHERE topic = 'inbox.answered' ORDER BY rowid").all() as { id: string; payload: string }[]) await t.kernel.outboxHandlers.find('inbox.answered')!(JSON.parse(row.payload), { id: row.id, attempt: 1 })
        await t.s.drain()
    }
    const close = (lineId: string, actor: object = USER) => t.s.update(actor as never, { requestId: `x${n++}`, lineId, action: 'close', force: true })
    const heard = (lineId = a.mainId) => t.queued(lineId).map((q) => q.text).filter((x) => x.includes('你的决定') || x.includes('我定了'))
    return { t, a, item, card, answer, pass, close, heard }
}

describe('the line that asked is closed', () => {
    test('an answer on a card: to the main dialogue of who answers for it, with the question, the choice and that the line is closed', async () => {
        const w = await world(), id = w.card(w.item.lineId)
        await w.close(w.item.lineId)
        await w.answer(id); await w.pass()
        expect(w.heard()).toHaveLength(1)
        const [words, under] = w.heard()[0]!.split(BACKGROUND_MARK)
        expect(words).toContain('问题：新菜单今天开卖吗？'); expect(words).toContain('你的决定：今天就卖')
        expect(under).toContain('那条线已经关了：《换新菜单》'); expect(under).toContain(`line/${w.item.lineId}`)
        expect(under).toContain('只做这道题里写明的'); expect(under).toContain('他没点名的照旧先问')
        expect(w.t.runner.lastRound(w.a.session.id).items.at(-1)!.text).toContain('你的决定：今天就卖') // read, not only queued
    })

    test('an answer in a report: the same, and the words of the user stay as they are', async () => {
        const w = await world()
        w.t.report('r1', '菜单稿', DECIDE('现在上线吗？', '上线', '先不上'), { sessionId: w.item.sessionId })
        await w.close(w.item.lineId)
        const ask = (await w.t.asks()).find((x) => x.question === '现在上线吗？')!
        expect((await w.t.http('POST', `/asks/${encodeURIComponent(ask.id)}/answer`, { optionId: ask.options[0]!.id, requestId: 'r' })).status).toBe(200)
        await w.t.s.drain()
        expect(w.heard()).toHaveLength(1)
        const [words, under] = w.heard()[0]!.split(BACKGROUND_MARK)
        expect(words).toBe('《菜单稿》我定了：现在上线吗？ → 上线。'); expect(under).toContain('那条线已经关了：《换新菜单》')
    })

    test('a helper asked and the item above it is open: that one takes it; still open itself: it gets the plain words', async () => {
        const w = await world()
        const helper = (await w.t.s.open(w.item.actor, { kind: 'clone', requestId: 'h', title: '小图', brief: '小图', message: { text: '小图' } } as never)).lineId
        await w.t.s.drain()
        const own = w.card(w.item.lineId), id = w.card(helper, '小图用哪张？')
        await w.close(helper)
        await w.answer(id); await w.answer(own); await w.pass()
        expect(w.heard()).toEqual([])
        const got = w.heard(w.item.lineId)
        expect(got).toHaveLength(2)
        expect(got[0]).toContain('《小图》'); expect(got[1]).not.toContain(BACKGROUND_MARK)
    })

    test('nobody is left there: the supervisor; not even one: an error, so it is not lost in silence', async () => {
        const w = await world(), id = w.card(w.item.lineId)
        const boss = await w.t.employee('SUP', '主管')
        await w.close(w.item.lineId); await w.close(w.a.mainId)
        await w.answer(id); await w.pass()
        expect(w.heard(boss.mainId)).toHaveLength(1)
        await w.close(boss.mainId)
        await expect(w.t.s.userAnswered(w.item.lineId, '[decision] a', 'k')).rejects.toThrow('nobody can take the answer')
    })

    test('「还要让他们接着问吗」 of a line that is over: nothing goes on, nobody is told', async () => {
        const w = await world(), id = w.card(w.item.lineId, '还要让他们接着问吗？', `talk:${w.item.lineId}`)
        await w.close(w.item.lineId); await w.answer(id); await w.pass()
        expect(w.heard()).toEqual([])
    })
})

describe('twice, at the same time, and over a restart', () => {
    test('passed on twice, also after the line came back: one message', async () => {
        const w = await world(), id = w.card(w.item.lineId)
        await w.close(w.item.lineId); await w.answer(id)
        await Promise.all([w.pass(), w.pass()])
        await w.t.s.update(USER as never, { requestId: 're', lineId: w.item.lineId, action: 'reopen' }); await w.pass()
        expect(w.heard()).toHaveLength(1); expect(w.heard(w.item.lineId)).toEqual([])
    })

    test('it closed after the answer and before that went out, or before a restart: the same', async () => {
        const w = await world(), id = w.card(w.item.lineId)
        await w.answer(id); await w.close(w.item.lineId)
        w.t.kernel.outboxHandlers.find('inbox.answered') // the row is in the table; whoever runs next passes it on
        await w.pass()
        expect(w.heard()).toHaveLength(1)
        expect(getLinesRuntime(w.t.kernel).scheduler.isPaused(w.a.mainId)).toBe(false)
    })

    test('the answer waits in the line and a colleague closes it at that moment: it stays open until that is read', async () => {
        const w = await world(), id = w.card(w.item.lineId)
        await w.answer(id); await w.pass()
        expect(await w.close(w.item.lineId, w.t.s.actorForSession(w.a.session.id)!)).toMatchObject({ closed: false, userSpeaks: true })
        expect(w.t.queued(w.item.lineId).at(-1)).toMatchObject({ status: 'pending' })
    })

    test('taken back before it was read: gone from the dialogue it went to', async () => {
        const w = await world(), id = w.card(w.item.lineId)
        await w.close(w.item.lineId); w.t.rt.sessionBusy(w.a.session.id)
        await w.answer(id); await w.pass()
        w.t.db.query("UPDATE outbox SET status = 'done' WHERE topic = 'inbox.answered'").run()
        expect((await w.t.http('POST', `/asks/${encodeURIComponent(`inbox:${id}`)}/reopen`, { requestId: 'back' })).status).toBe(200)
        expect(w.t.queued(w.a.mainId).find((q) => q.text.includes('你的决定'))).toMatchObject({ status: 'canceled' })
    })
})
