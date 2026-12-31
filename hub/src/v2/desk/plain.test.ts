/** Two sentences on the card, the rest under 「详细」. */
import { describe, expect, test } from 'bun:test'
import { lacksOf } from './lacks'
import { sentencesOf, shortly } from './plain'
import { DECIDE, deskApp } from './testkit'

const LONG = '主会话整理。面包 #12「加糖」少一种口味，要你选一次。#13 换纸袋。#14 换标签。分支还没建。选前两项，也同意把旧价目换掉。preview 明天看。'
const short = (text: string, about = '') => shortly([sentencesOf(text)], about)

describe('two sentences', () => {
    test('those the user can read, without the number beside the words for it; and what a yes also allows, though it stands far behind', () => {
        expect(short(LONG)).toEqual({ short: '面包「加糖」少一种口味，要你选一次。选前两项，也同意把旧价目换掉。', more: true })
    })
    test('a number that is the thing itself is not cut out: the sentence goes under 详细', () => {
        expect(short('#34 早已上线。按钮改成了深色。关掉 #5 和 #6。').short).toBe('按钮改成了深色。')
        expect(short('只改了 feat/x 分支。提交 abc12345 测过。')).toEqual({ short: '', more: true })
    })
    test('never hidden: what a yes sets off, what cannot be taken back, and the only place that says the price', () => {
        const rest = '页面改好了。两种语言都看过。手机也看过。'
        for (const s of ['同意后我会推送、合并、部署。', '寄出去以后，收不回来。', '删除后都不能恢复。', '同意就包括建快照。']) expect(short(`${rest}${s}`).short).toBe(`页面改好了。${s}`)
        expect(short(`${rest}一共 1,200 元。`).short).toBe('页面改好了。一共 1,200 元。'); expect(short(`${rest}一共 1,200 元。`, '花 1,200 元吗？').short).toBe('页面改好了。两种语言都看过。')
        expect(short('删掉后找不回来。同意后我会推送。寄出去收不回来。页面改好了。').short).toBe('删掉后找不回来。同意后我会推送。寄出去收不回来。')
    })
    test('two or fewer stay as they are; 。 inside 「…」 ends no sentence; one point of a list is none', () => {
        expect(short('改了一处。检查全过。')).toEqual({ short: '改了一处。检查全过。', more: false })
        expect(sentencesOf('改成「先看这几页。再预约」就行。好了')).toEqual(['改成「先看这几页。再预约」就行。', '好了'])
        expect(short('有三处。\n1. 标题。\n2. 按钮。\n都测过。').short).toBe('有三处。都测过。')
    })
})

test('the card has the two, and every word under 详细; its employee is told to write the first two for the user', async () => {
    const t = await deskApp({ gate: 'off', hints: true }), { mainId } = await t.employee('E'), x = await t.item(mainId, '按钮修复'), options = [{ id: 'a', label: '不带（少一个改动）' }, { id: 'b', label: '带（代价：多测一天）' }]
    await t.rt.sessionOnline(x.sessionId); await t.s.drain()
    const r = await t.app.mcp.call('ask_user', x.actor as never, { question: `菜单语言要不要一起带？\n${LONG}`, options, request_id: t.rid() }) as { body: { next?: string } }
    expect((await t.asks())[0]).toMatchObject({ detail: LONG, background: expect.stringMatching(/^面包.*旧价目换掉。$/) })
    expect(r.body.next).toContain('题目或背景的前两句有编号或内部说法'); expect(r.body.next).toContain('要定的是什么、选了会怎样')
    t.report('R1', '首页', `首页改好了。两种语言都看过。\n\n## 上线\n\n手机也看过。选了就等于同意推送。\n\n${DECIDE('首页上线吗？', '上线', '先不上')}`, { sessionId: x.sessionId })
    expect((await t.asks()).find((a) => a.question === '首页上线吗？')).toMatchObject({ background: '首页改好了。选了就等于同意推送。', detail: '首页改好了。两种语言都看过。手机也看过。选了就等于同意推送。' })
})
test('the hint is for the question and the first two sentences alone', () => {
    const q = (rest: string) => lacksOf({ question: `现在上线吗？\n${rest}`, options: [{ label: '上线（代价：没试过真手机）' }, { label: '先不上（代价：多等一天）' }] }, true)
    expect(lacksOf({ question: '修复（#12）上线吗？\n检查全过。', options: [] }, true)).toEqual(['plain'])
    expect(q('分支还没建。按钮改了。')).toEqual(['plain']); expect(q('按钮改了。检查全过。提交 abc12345。')).toEqual([])
})
