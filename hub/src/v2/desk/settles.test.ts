/** Which words of the user settle a card without a press, and which leave it. The cards are made up. */
import { describe, expect, test } from 'bun:test'
import { lockOf } from './locks'
import { answersHandIn, named, saysTaken, settles } from './settles'
import { sentenceOf } from './words'

const card = (question: string, labels: string[], why: string | null = null) => ({ question, why, options: labels.map((label, i) => ({ id: `o${i}`, label, recommended: i === 0 })), lock: lockOf(question, labels) })
type Card = ReturnType<typeof card>
/** option from 1, as an employee gives it. quote: the first sentence when it is left out. */
const says = (c: Card, option: number, text: string, x: { quote?: string; later?: string[]; others?: Card[] } = {}) => {
    const quote = x.quote ?? text.split(/[。！？?\n]/)[0]!, { sentence, rest } = sentenceOf(text, quote), r = settles(c, option - 1, { sentence, rest, later: x.later ?? [] }, x.others ?? [])
    return r.ok ? 'goes' : r.why
}
const COVER = card('封面用哪张？', ['雪夜窗边（推荐：最安静）', '海边日出', '都不要，重画'])

describe('a card that costs nothing', () => {
    test('goes when the words name the option: its label, a part only it has, its place, or a plain yes to a yes-no question', () => {
        for (const [option, text] of [[2, '用海边日出那张'], [2, '海边吧'], [1, '第一个'], [2, '选 2'], [3, '都不要，重画']] as const) expect([text, says(COVER, option, text)]).toEqual([text, 'goes'])
        expect(says(card('标题再短一点吗？', ['短一点', '不改']), 1, '可以的')).toBe('goes')
        expect(says(card('标题再短一点吗？', ['短一点', '不改']), 2, '不改')).toBe('goes')
        expect(says(COVER, 2, '用海边日出那张。为什么今天这么慢？')).toBe('goes')
    })
    test('stays when the employee and the words do not mean the same, or the words mean none', () => {
        for (const [option, text] of [[1, '用海边日出那张'], [1, '挺好看的'], [1, '可以的'], [3, '画质有点糊的感觉'], [1, '不要雪夜窗边'], [2, '雪夜和海边都行']] as const) expect([text, says(COVER, option, text) === 'goes']).toEqual([text, false])
        // Numbers in the options: 「2 号」 is one of them, not the second.
        expect(named('用 2 号', card('用几号？', ['5 号', '2 号']))).toBe(1); expect(named('第二个', card('用几号？', ['5 号', '2 号']))).toBeNull()
        expect(named('不修', card('要不要修？', ['修', '不修']))).toBe(1)
    })
    test('stays with a condition, a question, a guess, or a change of mind behind it', () => {
        for (const text of ['如果不贵就用海边日出', '海边日出怎么样？', '海边日出好像不错', '等我看过再用海边日出', '海边日出吗']) expect([text, says(COVER, 2, text)]).toEqual([text, 'unsure'])
        expect(says(COVER, 2, '用海边日出。算了，先放着')).toBe('changed')
        expect(says(COVER, 2, '用海边日出', { later: ['等等'] })).toBe('changed')
        expect(says(COVER, 2, '用海边日出', { later: ['雪夜是不是更好'] })).toBe('changed')
        expect(says(COVER, 2, '用海边日出', { later: ['标题写好了发我看看'] })).toBe('goes')
    })
    test('stays when another open question fits as well', () => {
        const back = card('封底用哪张？', ['雪夜窗边', '海边日出'])
        expect(says(COVER, 2, '用海边日出', { others: [back] })).toBe('which')
        expect(says(COVER, 2, '都用海边日出', { others: [back] })).toBe('goes')
        expect(says(card('标题短一点吗？', ['短一点', '不改']), 1, '可以的', { others: [COVER] })).toBe('which')
        expect(says(COVER, 2, '用海边日出', { others: [card('配乐要不要？', ['要', '不要'])] })).toBe('goes')
    })
})

describe('a card about a step', () => {
    test('putting our own work live: the words name the step', () => {
        const live = card('菜单修好了，再测一遍通过就上线吗？', ['测过就上线（推荐：不用再确认）', '测完给我看截图', '先改样式'])
        expect(says(live, 1, '上线吧')).toBe('goes')
        expect(says(live, 1, '可以的')).not.toBe('goes')
        expect(says(card('修复要不要上线？', ['上线', '先不上']), 1, '可以的')).toBe('lock:publish')
        expect(says(card('修复要不要上线？', ['上线', '先不上']), 1, '先上线，但是要查查为什么打开这么慢')).toBe('goes')
        expect(says(card('修复要不要上线？', ['上线', '先不上']), 1, '先不要上线')).not.toBe('goes')
    })
    test('money, deleting, sending, pushing, public, production, no way back: the same step and the same thing, or it stays', () => {
        const cases: [Card, string, string][] = [
            [card('README 现在推到公开仓库吗？', ['行，推到公开仓库', '还要改']), '做吧 上线吧', 'README 推到公开仓库吧'],
            [card('旧封面图要删掉吗？', ['删掉旧封面图', '先留着']), '删吧', '旧封面图删掉'],
            [card('这封邮件发给供应商吗？', ['发给供应商', '先不发']), '发吧', '发给供应商吧'],
            [card('春季模板的 50 万积分现在补吗？', ['补 50 万积分', '先不补']), '补积分吧', '补 50 万积分'],
            [card('PR 120 现在合并吗？', ['合并 PR 120', '先不合']), '合并吧', '合并 PR 120'],
            [card('结账页今天上线到正式站吗？', ['结账页上线', '先看截图']), '那你上线吧', '结账页上线吧'],
        ]
        for (const [c, thin, full] of cases) expect([thin, says(c, 1, thin) === 'goes', full, says(c, 1, full)]).toEqual([thin, false, full, 'goes'])
        // A yes, a condition, a question back, another amount, or anything they wrote since.
        const pay = card('春季模板的 50 万积分现在补吗？', ['补 50 万积分', '先不补'])
        for (const text of ['可以的', '好', '便宜的话就补 50 万积分', '补 50 万积分要多久？', '补 10 万积分']) expect([text, says(pay, 1, text) === 'goes']).toEqual([text, false])
        expect(says(pay, 1, '补 50 万积分', { later: ['标题写好了发我看看'] })).toBe('lock:money')
        // To leave it spends nothing.
        expect(says(pay, 2, '先不补')).toBe('goes')
    })
    test('what is lost by it may stand in the background or in the remark', () => {
        expect(says(card('新版要不要上线？', ['上线', '先不上'], '上线会清空旧数据。'), 1, '上线吧')).not.toBe('goes')
        expect(says(card('新版要不要上线？', ['上线（代价：旧数据会删掉）', '先不上']), 1, '上线吧')).not.toBe('goes')
    })
})

test('a hand-in that says the step was taken, and one that says it is not needed', () => {
    for (const t of ['已经删掉了', '上线完成', '刚刚推送了', '已付款', '已处理', '都弄好了']) expect([t, saysTaken(t)]).toEqual([t, true])
    for (const t of ['不用发了', '规矩里写着用第二张', '客户取消订单', '不上线了，改做别的', '已经改成随大版本走']) expect([t, saysTaken(t)]).toEqual([t, false])
})
test('words that answer a hand-in', () => {
    for (const t of ['可以的', '第二段再短些', '再加两种', '上线吧啊']) expect([t, answersHandIn(t)]).toEqual([t, true])
    for (const t of ['如何了', '新的草图有了吗', 'https://example.com/a', '（Matemind 代转）可以', '对了，日程表放在哪', '首页那个呢，横的那张', '刚才那句不算这件的：「写一句」']) expect([t, answersHandIn(t)]).toEqual([t, false])
})
