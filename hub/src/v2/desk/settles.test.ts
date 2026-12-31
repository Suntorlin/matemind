/** Which words of the user settle a card without a press, and which leave it. The cards are made up. */
import { describe, expect, test } from 'bun:test'
import { lockOf } from './locks'
import { answersHandIn, named, saysTaken, settles } from './settles'
import { pickedOnPage, sentenceOf } from './words'

const card = (question: string, labels: string[], why: string | null = null) => ({ question, why, options: labels.map((label, i) => ({ id: `o${i}`, label, recommended: i === 0 })), lock: lockOf(question, labels) })
type Card = ReturnType<typeof card>
/** option from 1, as an employee gives it. quote: the first sentence when it is left out. */
const says = (c: Card, option: number, text: string, x: { quote?: string; later?: string[]; others?: Card[] } = {}) => {
    const quote = x.quote ?? text.split(/[。！？?\n]/)[0]!, { sentence, rest } = sentenceOf(text, quote), r = settles(c, option - 1, { sentence, rest, later: x.later ?? [], quote }, x.others ?? [])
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

/** Spoken words have commas and no full stops, and people name an option by its mark. */
describe('spoken words', () => {
    const SIGN = card('招牌用哪一款？', ['A1 白底', 'A4 蓝底', 'B2 新样子', '都不要，另外画'])
    test('the mark an option begins with names it, when they take it', () => {
        for (const text of ['A4 吧', '我看A4可以', '就 A4', 'a4', '选A4更合适']) expect([text, says(SIGN, 2, text)]).toEqual([text, 'goes'])
        for (const text of ['A4 有点丑', 'A4 要改', '除了 A4 都可以', 'A4 不好', 'A4 和 B2 都行', 'A5 吧', 'A4 那个', '看了 page-a4 的图']) expect([text, says(SIGN, 2, text) === 'goes']).toEqual([text, false])
        expect(says(SIGN, 1, '我看A4可以')).toBe('other')
        const layout = card('用哪版排版？', ['A，字在上面', 'B，字在下面', '都不行，另写'])
        expect(says(layout, 2, '我看选B更合适')).toBe('goes')
        // Another option speaks of the mark: it may be meant as well.
        expect(says(card('用哪一款？', ['A1 白底，A6 木纹', '只用 A1', 'A4 蓝底']), 1, 'A1 吧')).not.toBe('goes')
        // The b of a word is no mark.
        expect(says(layout, 2, '网页 web 那边没问题')).not.toBe('goes')
    })
    test('a doubt about something else in the same breath does not hold it up', () => {
        for (const [quote, text] of [['A4不错', '菜单的字太小，A4不错，价目表放左边'], ['A4吧', 'A4吧，但是边框太粗，角上的图标去掉']] as const) expect([text, says(SIGN, 2, text, { quote })]).toEqual([text, 'goes'])
        expect(says(COVER, 2, '标题是不是太长了，用海边日出', { quote: '用海边日出' })).toBe('goes')
    })
    test('a condition, another option, a question behind it, a doubt about this very thing, or a change of mind does', () => {
        for (const text of ['A4吧，如果边框能改的话', 'A4不错，B2也不错', 'A4不错，是不是有点太亮了', 'A4不错，但是先不定', 'A4吧，等我看完再说', 'A4不错，蓝底好像不行', 'A4吧，还是算了', 'A4吧，重新画几张', 'A4不错，A1呢']) expect([text, says(SIGN, 2, text, { quote: text.split('，')[0]! }) === 'goes']).toEqual([text, false])
        expect(says(SIGN, 2, 'A4吧，边框有点粗', { quote: 'A4吧', later: ['换一个'] })).toBe('changed')
        // 「可以」 alone fits anything.
        expect(says(card('标题再短一点吗？', ['短一点', '不改']), 1, '图是不是糊了，可以的', { quote: '可以的' })).toBe('unsure')
    })
    test('another open question with the same mark: which one?', () => {
        expect(says(SIGN, 2, '我看A4可以', { others: [card('菜单用哪一款？', ['A4 黑字', 'A5 银字'])] })).toBe('which')
        expect(says(SIGN, 2, '我看A4可以', { others: [card('封面用哪张？', ['雪夜', '海边'])] })).toBe('goes')
    })
    test('merging our own work: the mark says which, the words say merge. Nothing else that needs their word is read more freely', () => {
        const merge = card('用哪版排版？', ['A，字在上面；查过就合并', 'B，字在下面；查过就合并'])
        expect(says(merge, 2, '选B更合适，改好以后合并进开发分支', { quote: '选B更合适' })).toBe('goes')
        expect(says(merge, 2, '我看选B更合适')).toBe('lock:publish')
        expect(says(merge, 2, '用B，是不是要合并', { quote: '用B' })).not.toBe('goes')
        for (const step of ['推送到公开仓库', '删掉旧数据', '发给供应商', '花 200 元', '改生产数据', '合并后推送到公开仓库']) {
            const c = card('用哪版？', [`A，字在上面；${step}`, `B，字在下面；${step}`])
            expect([step, says(c, 2, '我看选B更合适') === 'goes', says(c, 2, 'B吧，图是不是大了，合并、推送、删掉、发给、花 200', { quote: 'B吧' }) === 'goes']).toEqual([step, false, false])
        }
    })
    test('what they picked on the page of a report and sent as one message', () => {
        const text = '《修改》批注\n\n一、批注（1 条）\n1. 【首页】图要换！\n\n二、待决问题\n1. 标题也一起改吗？：一起改\n2. 菜单页一起换字体吗？：未选\n3. 封面用哪张？：海边（先别急）'
        expect(pickedOnPage(text, '标题也一起改吗？', ['一起改', '先只改首页'])).toEqual({ line: '标题也一起改吗？：一起改', option: 0 })
        // Not picked, with a remark, and the same words outside that list.
        expect(pickedOnPage(text, '菜单页一起换字体吗？', ['一起改', '不改'])).toBeNull()
        expect(pickedOnPage(text, '封面用哪张？', ['雪夜', '海边'])).toBeNull()
        expect(pickedOnPage('1. 标题也一起改吗？：一起改', '标题也一起改吗？', ['一起改', '先只改首页'])).toBeNull()
    })
})

describe('「按推荐做」', () => {
    const SIGN = card('招牌用哪一款？', ['A1 白底', 'A4 蓝底'])
    test('takes the recommended option of a card without a step', () => {
        for (const text of ['按推荐做', '按照你的推荐做', '就按你推荐的来吧', '都按推荐', '好的，按你的建议办', '用你推荐的那张吧']) expect([text, says(COVER, 1, text)]).toEqual([text, 'goes'])
        expect(says(SIGN, 1, '按照你的推荐做，菜单再查一遍错字', { quote: '按照你的推荐做' })).toBe('goes')
        // Also when it is to leave things: it is the option that is recommended, not the one that says yes.
        const leave = card('标题要不要短一点？', ['不改（推荐）', '短一点'])
        expect([says(leave, 1, '按推荐做'), says(leave, 2, '按推荐做')]).toEqual(['goes', 'other'])
    })
    test('not without a recommended option, not with a doubt or a no, and not for the other option', () => {
        expect(says({ ...COVER, options: COVER.options.map((o) => ({ ...o, recommended: false })) }, 1, '按推荐做')).toBe('other')
        for (const text of ['不按推荐做', '按推荐做吗', '除了封面都按推荐', '如果来得及就按推荐做', '你按推荐做了什么', '推荐的有点贵', '配乐按推荐做']) expect([text, says(COVER, 1, text) === 'goes']).toEqual([text, false])
        expect(says(COVER, 2, '按推荐做')).toBe('other')
        expect(says(COVER, 1, '按推荐做。算了，先放着')).toBe('changed')
    })
    test('with others open: 「都」, or a word of the question; it never reaches a question about a step', () => {
        const others = [card('配乐用哪首？', ['钢琴', '吉他'])]
        expect([says(COVER, 1, '按推荐做', { others }), says(COVER, 1, '都按推荐做', { others }), says(COVER, 1, '封面按推荐', { others })]).toEqual(['which', 'goes', 'goes'])
        // One sentence, four questions: it names none of them.
        for (const [q, labels] of [['订单 7：退 50 元，并回复客人？', ['退，并发回复', '不退，只回复说明']], ['两张单：先回复，还是先退款？', ['两张都先回复', '两张都直接退']], ['后端修复现在上线吗？', ['上线', '先不上']], ['旧图要不要删？', ['先不删', '删掉旧图']]] as const) {
            const c = card(q, [...labels])
            for (const text of ['按照你的推荐做', '都按推荐做', '按推荐做，菜单改动可以上线']) expect([q, text, says(c, 1, text, { others }) === 'goes']).toEqual([q, text, false])
        }
    })
})

/** Words that come near an open question. The number is the option an employee might take them for. */
describe('near misses', () => {
    test('the option is named', () => {
        const live = card('书店新网页可以上线吗？', ['上线，整站一起上', '先上首页，其他再等等', '先不上线，还要改'])
        expect([says(live, 1, '上线吧'), says(live, 3, '上线吧')]).toEqual(['goes', 'other'])
        expect(says(card('入口放在最上面，行不行？', ['行，就放这里', '位置要改（写在图上）', '不放最上面']), 1, '可以的')).toBe('goes')
        // Two that say yes: which one?
        expect(says(card('这段文案可以吗？', ['可以，放正文', '可以，单独一页', '文案要改']), 1, '可以的')).toBe('other')
    })
    test('nothing is settled by words that only come near it', () => {
        const near: [Card, number, string][] = [
            // A thing wanted is no answer to 「怎么处理」.
            [card('黑麦面包问的人最多，但还没有面粉，怎么处理？', ['同时去找两家磨坊', '先不找']), 1, '黑麦当然要做，问的人这么多'],
            [card('这套方案先按哪一步做？', ['先做第一步', '顺序还要调，我来写']), 2, '先把这几步列清楚吧'],
            // What should be better is not 「可以」, and not 「还要改」.
            [card('这块招牌可以吗？', ['可以，就用这块', '要改（写明哪里）']), 2, '颜色偏亮'],
            [card('这块招牌可以吗？', ['可以，就用这块', '要改（写明哪里）']), 1, '还可以，边角可以更圆'],
            [card('这一页可以用了吗？', ['可以，就这样', '还要改，我写明哪里']), 2, '上边太空'],
            [card('这套包装怎么样？', ['可以，修掉小毛病就印', '还要改']), 1, '挺好的，先做一份样品，字偏细'],
            // 「原来的」 may be either.
            [card('橱窗按哪一套做？', ['整面书墙', '一张长桌']), 2, '做吧，灯用原来的'],
            // 「全都发布」 can be about something else.
            [card('新菜单要不要和海报一起发布？', ['一起发布', '先发布海报']), 1, '全都发布吧'],
            // A yes to something else.
            [card('试印一次，最多花 50 元，可以吗？', ['可以，最多 50 元', '先不试印']), 1, '好的，检查一遍，下周开张'],
            [card('旧冰箱要不要停掉？', ['停掉旧冰箱', '不动']), 1, '你看着处理'],
            [card('下一步先做什么？', ['写第 1 张菜单', '先起名']), 1, '可以，先想个店名'],
        ]
        for (const [c, option, text] of near) expect([text, says(c, option, text) === 'goes']).toEqual([text, false])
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
        // The step, said of another thing.
        expect(says(card('后端修复现在上线吗？', ['上线', '先不上']), 1, '按推荐做，菜单可以上线')).toBe('which')
        for (const text of ['后端修复上线吧', '现在直接上线', '都上线吧']) expect([text, says(card('后端修复现在上线吗？', ['上线', '先不上']), 1, text)]).toEqual([text, 'goes'])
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
