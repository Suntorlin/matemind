import { describe, expect, test } from 'bun:test'
import type { JudgePort, JudgeQuestion } from '@matemind/protocol/v2'
import { cleanNoun, dutyText } from './duty'
import { fieldTeam, loadGold, longTeam } from './evaluate'
import { buildPlan, LIMITS, namedEmployee, refusedEmployees, type PlanContext, type PlanEmployee } from './route'

const emp = (id: string, name: string, role: string, domains: string[] = [], position: PlanEmployee['position'] = 'staff', recent: string[] = []): PlanEmployee => ({ id, name, role, domains, position, recent })
export const team = (over: Partial<PlanContext> = {}): PlanContext => ({
    employees: [
        emp('video', '橱窗编辑', '负责短视频和封面', ['账号运营']),
        emp('web', '网站工程师', '负责网站页面、按钮和登录', ['官网']),
        emp('data', '数据分析师', '负责数据报表和指标', ['增长数据']),
        emp('boss', '主管', '没有指定员工的杂活都由我做', [], 'supervisor'),
        emp('xh', '小哈', '跟员工要总结，跟用户对话', [], 'overseer'),
    ],
    lines: [], samples: [], ...over,
})
const fake = (fn: (q: JudgeQuestion) => Record<string, number>): JudgePort & { calls: JudgeQuestion[][] } => {
    const calls: JudgeQuestion[][] = []
    return { calls, async ask(qs) { calls.push(qs); return qs.map((q) => ({ id: q.id, probabilities: fn(q) })) } }
}
const dos = async (text: string, ctx = team(), opts = {}) => (await buildPlan(text, ctx, opts)).parts.filter((p) => p.kind === 'do')

describe('who does it', () => {
    test('a) the employee the user picked', async () => {
        expect((await dos('帮我订个周三的会议室', team(), { employeeId: 'data' }))[0]).toMatchObject({ employeeId: 'data', reason: '你选了它' })
    })
    test('a) a name in the words wins over duties, also with one wrong character', async () => {
        expect((await dos('让数据分析师看一下短视频的封面'))[0]).toMatchObject({ employeeId: 'data', reason: '你点了名' })
        expect((await dos('让橱床编辑把标题改短'))[0]).toMatchObject({ employeeId: 'video', reason: '你点了名' })
        expect(namedEmployee('不要让数据分析师做', team().employees)).toBeNull()
    })
    test('a) a name in English words: 「Ask X to …」, 「X, …」; a product of the same name is no address', () => {
        const staff = [emp('draw', 'Illustrator', 'Posters'), emp('promo', 'Promo Planner', 'Newsletter'), emp('app', 'Cloudy', 'Weather app')], who = (t: string) => namedEmployee(t, staff)?.id ?? null
        const said: Record<string, string | null> = {
            'Illustrator, make a poster': 'draw', 'Ask Illustrator to make a poster': 'draw', 'Could you ask Promo Planner to make a poster?': 'promo', 'Have Illustrator make a poster': 'draw', 'Tell Cloudy to launch': 'app',
            'Make a poster and give it to Promo Planner': 'promo', 'Don’t ask Illustrator, make a poster': null, "Don't let Illustrator do it, ask Promo Planner": 'promo', 'Do not ask Illustrator or Promo Planner': null,
            'Change the Cloudy home page': null, "Ask Cloudy's users what they think": null, 'I have Cloudy on my phone': null,
        }
        expect(Object.fromEntries(Object.keys(said).map((t) => [t, who(t)]))).toEqual(said)
    })
    test('a) asked by name in English: it goes to them, and the reason says so', async () => {
        const ctx = team({ employees: [...team().employees, emp('draw', 'Illustrator', 'Posters')] })
        expect((await dos('Ask Illustrator to make a poster', ctx))[0]).toMatchObject({ employeeId: 'draw', reason: '你点了名' })
    })
    test('b) an item in progress goes on instead of a new one', async () => {
        const ctx = team({ lines: [{ id: 'L1', title: '竞品价格对比表', about: '', employeeId: 'data', updatedAt: 1 }] })
        expect((await dos('竞品价格对比表再加两家', ctx))[0]).toMatchObject({ employeeId: 'data', lineId: 'L1', reason: '它手上正在做「竞品价格对比表」' })
        expect((await dos('接着刚才那个价格对比改', ctx))[0]).toMatchObject({ lineId: 'L1' })
        expect((await dos('网站的价格页面改一下', ctx))[0]).toMatchObject({ employeeId: 'web', lineId: null })
    })
    test('b) the same way of asking is not the same thing', async () => {
        const ctx = team({ lines: [{ id: 'L1', title: '让数据分析师用一句话解释什么是潮汐，直接回答，不写报告', about: '', employeeId: 'data', updatedAt: 1 }] })
        for (const t of ['让数据分析师列出三种常见的云，直接回答，不写报告', '让数据分析师查一下上周的退款，直接回答，不写报告']) expect((await dos(t, ctx))[0]).toMatchObject({ employeeId: 'data', lineId: null })
        expect((await dos('让数据分析师接着刚才那个潮汐，解释再短一点', ctx))[0]).toMatchObject({ lineId: 'L1' })
        const poem = team({ lines: [{ id: 'L2', title: '让数据分析师写一首冬天的诗，并做成一份报告交给我', about: '', employeeId: 'data', updatedAt: 1 }] })
        expect((await dos('让数据分析师写一段店铺介绍，并做成一份报告交给我', poem))[0]).toMatchObject({ lineId: null })
    })
    test('c) duties and domains, with a reason the user can read', async () => {
        expect((await dos('把短视频的封面换一张'))[0]).toMatchObject({ employeeId: 'video', reason: '短视频和封面归它', lineId: null })
        expect((await dos('登录按钮点不动了'))[0]).toMatchObject({ employeeId: 'web' })
    })
    test('c) what someone did lately', async () => {
        const ctx = team()
        ctx.employees[2]!.recent = ['会员积分扣减规则核对']
        expect((await dos('会员积分扣减又错了', ctx))[0]).toMatchObject({ employeeId: 'data', reason: '它做过类似的事' })
    })
    test('d) nobody fits: the supervisor; no supervisor: nobody, and the reason says so', async () => {
        expect((await dos('帮我订个周三的会议室'))[0]).toMatchObject({ employeeId: 'boss', reason: '没有对上哪位员工，先给主管' })
        const ctx = team()
        ctx.employees = ctx.employees.filter((e) => e.id !== 'boss')
        expect((await dos('帮我订个周三的会议室', ctx))[0]).toMatchObject({ employeeId: null, reason: '没有对上哪位员工，也还没有主管，请选一位' })
    })
    test('the overseer never gets work, not even by name or by pick', async () => {
        expect((await dos('让小哈订个会议室'))[0]!.employeeId).toBe('boss')
        expect((await dos('订个会议室', team(), { employeeId: 'xh' }))[0]!.employeeId).toBe('boss')
    })
    test('a corrected hand-over is remembered for the next message like it', async () => {
        const samples = [{ words: '把新品海报的文案润色一下', employeeId: 'web', suggestedId: 'boss' }]
        expect((await dos('新品海报的文案再改短点', team()))[0]!.employeeId).toBe('boss')
        expect((await dos('新品海报的文案再改短点', team({ samples })))[0]).toMatchObject({ employeeId: 'web', reason: '上次类似的事你给了它' })
        // Left as suggested is not a lesson: the user may not have looked, and a mistake must not confirm itself.
        const accepted = [{ words: '把新品海报的文案润色一下', employeeId: 'web', suggestedId: 'web' }]
        expect((await dos('新品海报的文案再改短点', team({ samples: accepted })))[0]!.employeeId).toBe('boss')
    })
})

describe('what belongs together', () => {
    test('the same employee and subject become one part with points', async () => {
        const [p, ...rest] = await dos('把短视频标题改短一点，封面也换一张，对了短视频的字幕对齐一下')
        expect(rest).toHaveLength(0)
        expect(p).toMatchObject({ employeeId: 'video', title: '把短视频标题改短一点，等 3 处', points: ['把短视频标题改短一点', '封面也换一张', '短视频的字幕对齐一下'], segments: [0, 1, 2] })
    })
    test('two unrelated things for one employee stay two', async () => {
        expect(await dos('把登录按钮改大一点，另外帮我把官网底部的备案号补上')).toHaveLength(2)
    })
    test('a sentence with no subject follows the one before it', async () => {
        expect(await dos('网站首页的按钮改大一点，颜色也调亮')).toHaveLength(1)
    })
    test('background goes with the work next to it', async () => {
        const plan = await buildPlan('昨天我看过首页了。登录按钮太小了。', team())
        expect(plan.parts).toHaveLength(1)
        expect(plan.parts[0]!.segments).toEqual([0, 1])
    })
    test(`more than ${LIMITS.parts} parts are merged once more`, async () => {
        const text = ['把登录按钮改大', '另外把短视频重新剪一下', '另外把报表发出来', '另外把官网底部补上备案号', '另外帮我订个会议室', '另外把封面换掉', '另外把指标口径写清楚', '另外帮我买张高铁票'].join('。')
        const parts = await dos(text)
        expect(parts.length).toBeLessThanOrEqual(LIMITS.parts)
        expect(parts.flatMap((p) => p.segments).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    })
    test('a question with a model named in it is an item for that model, not for 小哈', async () => {
        const of = async (t: string) => (await buildPlan(t, team())).parts.map((p) => [p.kind, p.employeeId, p.with?.model])
        expect(await of('用 Codex，你是什么模型？')).toEqual([['do', null, 'gpt-6.3-astra']])
        expect(await of('你是什么模型？')).toEqual([['question', 'xh', undefined]])
    })
    test('「你是…」 keeps its 你, a request loses it', async () => {
        expect((await buildPlan('你是什么模型？', team())).parts[0]!.title).toBe('你是什么模型')
        expect((await buildPlan('你帮我把封面换一张', team())).parts[0]!.title).toBe('把封面换一张')
    })
    test('how to answer goes with the question, not lost as a 「好的」 (「一周有几天？只回数字」 lost its second half)', async () => {
        const plan = await buildPlan('一周有几天？只回数字', team())
        expect(plan.parts.map((p) => [p.kind, p.title, p.words])).toEqual([['question', '一周有几天', '一周有几天？只回数字']])
        expect((await buildPlan('辛苦了。一周有几天？', team())).parts.map((p) => p.kind)).toEqual(['ack', 'question'])
    })
    test('rules, questions and praise are parts of their own', async () => {
        const plan = await buildPlan('这版不错。把封面换一张。以后封面都不要用红色。上周的数据怎么样？', team())
        expect(plan.parts.map((p) => [p.kind, p.employeeId])).toEqual([['ack', null], ['do', 'video'], ['rule', null], ['question', 'xh']])
    })
})

describe('nothing gets lost', () => {
    test('a comma chain is cut where the work goes to someone else', async () => {
        const parts = await dos('短视频的发布时间挪到晚上八点，报表的事找数据分析师要')
        expect(parts.map((p) => p.employeeId)).toEqual(['video', 'data'])
    })
    test('a statement nobody understands is shown as work, not as 不用做什么', async () => {
        expect((await dos('会议室门口那盆绿植都快干死了'))[0]).toMatchObject({ employeeId: 'boss' })
    })
    test('the first words of an open item name it', async () => {
        const ctx = team({ lines: [{ id: 'L1', title: '新手引导流程改版', about: '', employeeId: 'web', updatedAt: 1 }] })
        expect((await dos('新手引导第三步卡住了好多人', ctx))[0]).toMatchObject({ lineId: 'L1' })
    })
})

describe('judge', () => {
    test('asked once, only about what is not sure, and its choice is taken', async () => {
        const judge = fake((q): Record<string, number> => (q.id === 'who:0' ? { 'employee:video': 0.95 } : q.id.startsWith('who:') ? { 'employee:data': 0.8, none: 0.2 } : { do: 0.9 }))
        const plan = await buildPlan('把封面换一张。另外帮我把增量那块看一下。', team(), { judge })
        expect(judge.calls).toHaveLength(1)
        expect(judge.calls[0]!.map((q) => q.id)).toEqual(['who:all', 'who:0', 'who:1'])
        expect(new Set(judge.calls[0]!.map((q) => q.candidate)).size).toBe(1)
        expect(plan.parts.map((p) => p.employeeId)).toEqual(['video', 'data'])
        expect(plan.judged).toBe(true)
    })
    test('not asked when the rules are sure', async () => {
        const judge = fake(() => ({}))
        await buildPlan('让橱窗编辑把封面换一张', team(), { judge })
        expect(judge.calls).toHaveLength(0)
    })
    test('down, unsure or slow: the rules answer, inside the time limit', async () => {
        const rules = (await buildPlan('帮我把增量那块看一下', team())).parts
        const down: JudgePort = { ask: async () => { throw new Error('down') } }
        const slow: JudgePort = { ask: () => new Promise(() => {}) }
        const throwsAtOnce = { ask() { throw new Error('paid calls refused') } } as JudgePort
        expect((await buildPlan('帮我把增量那块看一下', team(), { judge: down })).parts).toEqual(rules)
        expect((await buildPlan('帮我把增量那块看一下', team(), { judge: throwsAtOnce })).parts).toEqual(rules)
        expect((await buildPlan('帮我把增量那块看一下', team(), { judge: fake(() => ({ 'employee:data': 0.2, none: 0.4 })) })).parts[0]).toMatchObject({ employeeId: 'boss', reason: '不太有把握，先给主管' })
        const t = performance.now()
        expect((await buildPlan('帮我把增量那块看一下', team(), { judge: slow, judgeMs: 50 })).parts).toEqual(rules)
        expect(performance.now() - t).toBeLessThan(300)
    })
})

describe('duties as they are really written', () => {
    const real = async (text: string) => (await buildPlan(text, longTeam())).parts
    test('one common word (搜索) does not decide: the memory page belongs to who builds this program', async () => {
        const [p] = await real('把记忆页的搜索框再调大一点')
        expect(p).toMatchObject({ kind: 'do', employeeId: 'matemind', reason: 'Matemind 归它' })
        expect((await real('看下我们网站在谷歌上收录了几本书'))[0]).toMatchObject({ employeeId: 'seo', reason: '搜索收录归它' })
    })
    test('one breath, four things: two jobs, a rule and a question', async () => {
        const parts = await real('事项列表拖动的时候会闪，然后 TikTok 那个账号周末的视频脚本写两条，对了以后发图都要配一句说明，上周的盘点到底做完了没有？')
        expect(parts.map((p) => [p.kind, p.employeeId])).toEqual([['do', 'matemind'], ['do', 'growth'], ['rule', null], ['question', 'xh']])
    })
    test('buttons of a page named before belong to that page', async () => {
        const parts = await real('Pinecone 的购物车页在手机上伸出去了，那个按钮也换一下')
        expect(parts.map((p) => p.employeeId)).toEqual(['bookweb'])
    })
    test('who builds the program is read from the duty, not from a name', async () => {
        const ctx = longTeam()
        ctx.employees = ctx.employees.map((e) => (e.id === 'matemind' ? { ...e, name: '小工', role: '我负责 Matemind 的网页和后台。' } : e))
        expect((await buildPlan('收件箱拖动的时候老是闪', ctx)).parts[0]).toMatchObject({ employeeId: 'matemind', reason: 'Matemind 归它' })
    })
    test('a defect told next to a question is still work', async () => {
        const parts = await real('分身做完了还占着位置，云朵新版什么时候能给我试')
        expect(parts.map((p) => [p.kind, p.employeeId])).toEqual([['do', 'matemind'], ['question', 'xh']])
    })
    test('something fits a little: the supervisor, and the reason says so', async () => {
        const ctx = longTeam()
        const parts = (await buildPlan('促销会那边帮我问一声', ctx)).parts
        expect(parts[0]).toMatchObject({ employeeId: 'boss', reason: '不太有把握，先给主管' })
    })
    test('every reason is one of the fixed sentences, and every blank is a whole noun', async () => {
        const fixed = /^(?:你点了名|你选了它|按职责分给它|它做过类似的事|上次类似的事你给了它|没有对上哪位员工，先给主管|不太有把握，先给主管|(?:它|主管)手上正在做(?:这件|「[^」]{2,18}」)|小哈来答|记成规矩，大家都照做|不用做什么)$/
        for (const g of loadGold(`${import.meta.dir}/__fixtures__/eval-long.jsonl`)) {
            for (const p of await real(g.text)) {
                if (fixed.test(p.reason)) continue
                const m = /^(.+?) ?归它$/.exec(p.reason)
                expect([p.reason, !!m && (cleanNoun(m[1]!) || m[1]!.split('和').every((n) => cleanNoun(n) || n === '文案'))]).toEqual([p.reason, true])
            }
        }
    })
    test('cleanNoun refuses pieces cut out of a sentence', () => {
        for (const bad of ['的检索助理', '有人在搜索引擎', '让 Google', '把它做成对外发布', '产品', '面包怎么烤出来', '找到我们', '花多少钱']) expect([bad, cleanNoun(bad)]).toEqual([bad, false])
        for (const good of ['搜索引擎', '配方市场', '短视频', 'Matemind', 'Pinecone', '促销会', '礼盒']) expect([good, cleanNoun(good)]).toEqual([good, true])
    })
    test('dutyText keeps 我是谁 with its list, and leaves out guesses, limits and standards', () => {
        const text = dutyText('# X\n\n- 我是谁：A 的经理。我管两件事。\n  1. 甲体系\n  2. 乙规范\n- 我的判断标准：\n  - 别看这行\n- 我的职责：丙（我猜：没写）\n- 我的边界：\n  - 不碰丁')
        expect(text).toBe('A 的经理。我管两件事。\n甲体系\n乙规范\n丙')
    })
})

describe('picked by hand', () => {
    const lines = [{ id: 'L1', title: '竞品价格对比表', about: '', employeeId: 'data', updatedAt: 1 }]
    test('another name in the words changes nothing, and an item of someone else is not joined', async () => {
        for (const text of ['参考数据分析师上次那版，把封面重画一张', '让数据分析师把竞品价格对比表再加两家', '竞品价格对比表再加两家', '别让橱窗编辑弄了，把封面重画一张']) {
            const parts = await dos(text, team({ lines }), { employeeId: 'video' })
            expect([text, parts.map((p) => [p.employeeId, p.reason, p.lineId])]).toEqual([text, [['video', '你选了它', null]]])
        }
    })
    test('all the work of one message goes to the one who was picked', async () => {
        expect((await dos('让数据分析师出个报表，另外登录按钮改大一点', team(), { employeeId: 'video' })).every((p) => p.employeeId === 'video')).toBe(true)
    })
    test('words that look like small talk still go to them; thanks do not', async () => {
        for (const text of ['买牛奶', '牛奶', '刚才那个', '你看看这个']) expect([text, (await dos(text, team(), { employeeId: 'data' })).map((p) => p.employeeId)]).toEqual([text, ['data']])
        for (const text of ['谢谢', '辛苦了', '好的，收到', '这版做得不错', '嗯嗯', '👍']) expect([text, await dos(text, team(), { employeeId: 'data' })]).toEqual([text, []])
    })
    test('a judge that calls it small talk does not take it away', async () => {
        const judge = fake((q): Record<string, number> => (q.id.startsWith('kind:') ? { ack: 0.9 } : {}))
        expect(await dos('牛奶', team(), { employeeId: 'data', judge })).toHaveLength(1)
    })
})

describe('short orders with nobody named', () => {
    test('a verb and its object is work', async () => {
        for (const text of ['把地拖了', '买牛奶', '倒垃圾', '取快递', '交电费', '遛狗', '还书']) expect([text, (await dos(text)).map((p) => p.employeeId)]).toEqual([text, ['boss']])
    })
    test('thanks and small talk are not', async () => {
        for (const text of ['谢谢', '辛苦了', '好的', '干得漂亮，辛苦啦', '开心', '还行', '打扰了', '谢谢数据分析师']) expect([text, await dos(text)]).toEqual([text, []])
    })
})

describe('别让某人做', () => {
    const names = (text: string) => [...refusedEmployees(text, team().employees)]
    test('who is refused', () => {
        for (const text of ['别让数据分析师做', '不要给数据分析师', '不用找数据分析师了', '这个别把它交给数据分析师', '数据分析师就别管了', '不是让数据分析师做', '除了数据分析师谁都行', '不让数据分析师碰', '别再给数据分析师了']) expect([text, names(text)]).toEqual([text, ['data']])
        expect(names('别给数据分析师和橱窗编辑')).toEqual(['data', 'video'])
        expect(names('别让数据分析师弄了，给橱窗编辑')).toEqual(['data'])
    })
    test('who is not', () => {
        for (const text of ['要不要让数据分析师看看', '能不能让数据分析师看看', '分别给数据分析师和橱窗编辑', '特别是数据分析师那版', '让数据分析师别用红色', '字不清楚，让数据分析师改', '不要红色，让数据分析师改', '要不让数据分析师来']) expect([text, names(text)]).toEqual([text, []])
    })
    test('「别让 A 弄了，给 B，…」 is one job for B, and the title is the job', async () => {
        const parts = (await buildPlan('别让店面设计师弄了，给插画师，把橱窗海报重画一张', fieldTeam())).parts
        expect(parts).toHaveLength(1)
        expect(parts[0]).toMatchObject({ kind: 'do', employeeId: 'visual', title: '把橱窗海报重画一张', reason: '你点了名', words: '别让店面设计师弄了，给插画师，把橱窗海报重画一张' })
    })
    test('not by duty, not by an open item, not by the judge', async () => {
        const lines = [{ id: 'L1', title: '竞品价格对比表', about: '', employeeId: 'data', updatedAt: 1 }]
        for (const text of ['别给数据分析师，把报表的指标核对一遍', '报表的指标核对一遍，别让数据分析师做', '竞品价格对比表再加两家，不要给数据分析师']) {
            const seen: string[] = []
            const judge: JudgePort = { async ask(qs) { seen.push(...qs.flatMap((q) => Object.keys((q as { options?: object }).options ?? {}))); return [] } }
            const parts = await dos(text, team({ lines }), { judge })
            expect([text, parts.map((p) => [p.employeeId, p.reason])]).toEqual([text, [['boss', '你说了不给数据分析师，先给主管']]])
            expect(seen.filter((o) => o === 'employee:data' || o === 'line:L1')).toEqual([])
        }
    })
    test('refused in one sentence, asked for in another', async () => {
        const parts = await dos('文案别让橱窗编辑写。让橱窗编辑把封面换掉。')
        expect(parts.map((p) => p.employeeId)).toEqual(['boss', 'video'])
    })
    test('the supervisor refused and nobody else fits: nobody, and the reason says so', async () => {
        expect((await dos('别给主管，帮我订个会议室'))[0]).toMatchObject({ employeeId: null, reason: '你说了不给主管，请选一位' })
    })
})

describe('a name that only tells whose work it was', () => {
    test('「参考 A 上次那版」 does not give A work', async () => {
        expect((await dos('参考数据分析师上次那版，把封面重画一张')).map((p) => p.employeeId)).toEqual(['video'])
        expect(namedEmployee('按数据分析师说的改', team().employees)).toBeNull()
    })
    test('a name with spaces is found, and it does not count as the name of an item', async () => {
        const [p] = (await buildPlan('让 Oven Planner Owner 看下网关', fieldTeam())).parts
        expect(p).toMatchObject({ employeeId: 'oven', reason: '你点了名', lineId: null })
    })
})
