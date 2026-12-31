/** A question that somebody who sees only its card cannot answer. The hint comes after the card stands. */
import { describe, expect, test } from 'bun:test'
import { lacksOf } from './lacks'
import { DECIDE, deskApp } from './testkit'

const q = (question: string, ...labels: string[]) => ({ question, options: (labels.length ? labels : ['可以（推荐：最稳，已经试过）', '还要改（代价：多等一天）']).map((label, i) => ({ id: `o${i}`, label })) })

test('what is about looks needs a picture: in the question, by a link, or in a report of the same item', () => {
    for (const text of ['用哪款海报？\n三款都画好了。', '这套海报满意吗？\n一共 12 张。', '首图用哪张？\n右边留白更多。', '第 3 张画面要不要加边框？要不要加影子？\n每张多 5 分钟。']) expect([text, lacksOf(q(text), false), lacksOf(q(text), true)]).toEqual([text, ['picture'], []])
    for (const text of ['首图用哪张？\n![甲](asset://1)', '首图用哪张？\n都在 https://matemind.example.com/share/r/x', '新界面今天上线吗？\n先给你看截图。', '传单还查不查？\n只看文字。', '定价可以吗？（和首图一起改）\n先卖一个月。']) expect([text, lacksOf(q(text), false)]).toEqual([text, []])
})
test('a few words with nothing behind them have no background; a line below, or a remark behind an option, is one', () => {
    expect(lacksOf(q('怎么推进？', '快', '稳'), false)).toEqual(['background'])
    expect([lacksOf(q('怎么推进？\n只剩两天，三步都做来不及。', '快', '稳'), false), lacksOf(q('怎么推进？', '快（代价：少一轮检查）', '稳'), false), lacksOf(q('场地租约快到期了，这一次续一年，还是先续一个月，等看过新场地再说？', '续', '搬'), false)]).toEqual([[], [], []])
})

describe('ask_user', () => {
    const start = async () => {
        const t = await deskApp({ gate: 'off', hints: true }), { mainId } = await t.employee('E'), x = await t.item(mainId, '改首页')
        await t.rt.sessionOnline(x.sessionId); await t.s.drain()
        const ask = async (question: string, ...labels: string[]) => { t.clock.advance(1000); return (await t.app.mcp.call('ask_user', x.actor as never, { ...q(question, ...labels), request_id: t.rid() })) as { status: number; body: any } }
        return { ...t, x, ask }
    }
    test('the card stands at once; its employee reads which question lacks what, and may leave it', async () => {
        const t = await start(), r = await t.ask('首图用哪张？', '甲', '乙')
        expect((await t.asks()).map((a) => a.question)).toEqual(['首图用哪张？'])
        expect([r.status, r.body.code, r.body.message]).toEqual([409, 'conflict', '题已经发给用户了，在等他定。'])
        expect(r.body.next).toContain('「首图用哪张？」这题他可能看不懂。没有图：'); expect(r.body.next).toContain('没有背景：'); expect(r.body.next).toContain('确实不用补，就不管这条')
        // Asked again with the background: the way to put the old one into it comes along.
        expect((await t.ask('首图用哪张？\n甲留白多，乙有人像。图在 https://matemind.example.com/share/r/x', '甲', '乙')).body.next).toContain('option 填 98')
    })
    test('nothing to say: the plain answer, also when a report of the item has the pictures', async () => {
        const t = await start()
        expect(await t.ask('场地续租吗？\n还有两天到期。')).toMatchObject({ status: 200, body: { inbox_item_id: expect.any(String) } })
        t.report('R1', '两张首图', `![甲](asset://1)\n${DECIDE('标题呢？', '甲', '乙')}`, { sessionId: t.x.sessionId })
        expect((await t.ask('首图用哪张？\n甲留白多。', '甲', '乙')).status).toBe(200)
    })
})
