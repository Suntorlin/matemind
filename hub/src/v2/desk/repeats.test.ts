import { describe, expect, test } from 'bun:test'
import type { JudgeQuestion } from '@matemind/protocol/v2'
import { REPEATS } from './repeats'
import { DECIDE, deskApp } from './testkit'

/** Two employees; the first asked #12 in R1, the second asks it in R2. The judge picks the earlier question that has `like` in it. */
async function two(like = '#12', p = 0.98) {
    const t = await deskApp({ gate: 'off' }), asked: JudgeQuestion[] = []
    t.app.kernel.judge = { ask: async (qs) => { asked.push(...qs); return qs.map((q) => {
        const hit = q.type === 'choice' ? Object.entries(q.options).find(([k, o]) => k !== 'none' && o.covers.includes(like))?.[0] : undefined
        return { id: q.id, probabilities: (hit ? { [hit]: p, none: 1 - p } : { none: 1 }) as Record<string, number> }
    }) } }
    const a = await t.item((await t.employee('emp1')).mainId, '剪辑'), b = await t.item((await t.employee('emp2')).mainId, '测试进度')
    t.report('R1', '剪辑修好了', DECIDE('首页 PR #12 什么时候上线？', '和新菜单一起上', '先上'), { sessionId: a.sessionId })
    const first = (await t.asks())[0]!
    const ask = () => { t.clock.advance(60_000); t.report('R2', '菜单 进度', DECIDE('首页 PR #12 什么时候合进 main？', 'QA 过了就合，不等新菜单', '和新菜单一起上线'), { sessionId: b.sessionId }) }
    const look = async () => { t.clock.advance(REPEATS.everyMs + 1); await t.app.tick(t.clock.now()); return t.asks() }
    const http = (path: string, body: object) => t.http('POST', path, { ...body, requestId: t.rid() })
    return { ...t, a, b, first, ask, look, post: http, asked }
}

describe('the same question in another report', () => {
    test('the user picked an answer: it stays, with what they picked beside it, and nothing is answered for them', async () => {
        const t = await two()
        await t.post(`/asks/${encodeURIComponent(t.first.id)}/answer`, { optionId: t.first.options[0]!.id })
        t.ask()
        const [again, ...rest] = await t.look()
        expect(rest).toEqual([])
        expect(again).toMatchObject({ reportId: 'R2', said: { reportId: 'R1', title: '剪辑修好了', answer: '和新菜单一起上', picked: true } })
        expect((t.db.query('SELECT count(*) AS n FROM report_ask_answers').get() as any).n).toBe(1)
    })
    test('the user closed it: the other goes too, its employee is told, and 撤回 opens it for good', async () => {
        const t = await two()
        await t.post('/ask-marks', { op: 'close', ids: [t.first.id] })
        t.ask()
        const id = (await t.asks())[0]!.id
        expect(await t.look()).toEqual([])
        const note = t.app.kernel.roundNotes!.note(t.b.lineId, 'round-1')
        expect(note).toContain('不是同意任何选项')
        expect(note).toContain('《剪辑修好了》')
        await t.post('/ask-marks', { op: 'open', ids: [id] })
        expect((await t.look()).map((x) => x.id)).toEqual([id])
        expect((await t.look()).map((x) => x.id)).toEqual([id])
    })
    test('both stand there: closing one takes the other along', async () => {
        const t = await two()
        t.ask()
        expect(await t.look()).toHaveLength(2)
        await t.post('/ask-marks', { op: 'close', ids: [t.first.id] })
        expect(await t.look()).toEqual([])
    })
    test('what was closed by itself is no ground for the next one, until the user closes it too', async () => {
        const t = await two()
        await t.post('/ask-marks', { op: 'close', ids: [t.first.id] })
        t.ask()
        const second = (await t.asks())[0]!.id
        expect(await t.look()).toEqual([])
        expect(t.db.query("SELECT question, ref, probability, mode FROM held_asks").all()).toEqual([{ question: '首页 PR #12 什么时候合进 main？', ref: t.first.id, probability: 0.98, mode: 'held' }])
        // The third is like the second only.
        t.app.kernel.judge = { ask: async (qs) => qs.map((q) => { const hit = q.type === 'choice' ? Object.entries(q.options).find(([k, o]) => k !== 'none' && o.covers.includes('菜单'))?.[0] : undefined; return { id: q.id, probabilities: (hit ? { [hit]: 0.99 } : { none: 1 }) as Record<string, number> } }) }
        t.clock.advance(60_000); t.report('R3', '第三份', DECIDE('main 分支现在合吗？ #12', '合', '等等'), { sessionId: t.a.sessionId })
        expect((await t.look()).map((x) => x.reportId)).toEqual(['R3'])
        await t.post('/ask-marks', { op: 'open', ids: [second] })
        t.clock.advance(1000)
        await t.post('/ask-marks', { op: 'close', ids: [second] })
        expect(await t.look()).toEqual([])
    })
    test('nor is one that went because its employee took it back', async () => {
        const t = await two()
        await t.look()
        t.clock.advance(1000)
        await t.s.deliver(t.a.actor, { requestId: t.rid(), text: `不用答了：「${t.first.question}」，已经改成随大版本走` } as never)
        await t.look(); await Bun.sleep(5)
        expect(await t.asks()).toEqual([])
        t.ask()
        await t.look(); await Bun.sleep(5)
        expect((await t.look()).map((x) => x.reportId)).toEqual(['R2'])
    })
    test('not sure, own words, too long ago, or no judge: the question just stands there', async () => {
        const unsure = await two('#12', 0.85)
        await unsure.post('/ask-marks', { op: 'close', ids: [unsure.first.id] }); unsure.ask()
        expect(await unsure.look()).toHaveLength(1)
        const own = await two()
        await own.post(`/asks/${encodeURIComponent(own.first.id)}/answer`, { note: '再出几个方案' }); own.ask()
        expect((await own.look())[0]!.said).toBeUndefined()
        const old = await two()
        await old.post('/ask-marks', { op: 'close', ids: [old.first.id] }); old.clock.advance(4 * 86_400_000); old.ask()
        expect(await old.look()).toHaveLength(1)
        const down = await two()
        await down.post('/ask-marks', { op: 'close', ids: [down.first.id] }); down.ask()
        down.app.kernel.judge = { ask: async () => { throw new Error('down') } }
        expect(await down.look()).toHaveLength(1)
    })
    test('asked once while nothing changes; a secret does not leave the machine', async () => {
        const t = await two()
        await t.post(`/asks/${encodeURIComponent(t.first.id)}/answer`, { optionId: t.first.options[0]!.id }); t.ask()
        await t.look(); await t.look()
        expect(t.asked.filter((q) => q.id === 'repeat')).toHaveLength(1)
        t.report('R3', '登录', DECIDE('用 test@example.com 登录吗？#12', '用', '不用'), { sessionId: t.b.sessionId })
        await t.look()
        expect(t.asked.some((q) => q.id === 'repeat' && q.candidate.includes('example.com'))).toBe(false)
    })
})
