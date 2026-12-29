/** Where a message is cut in two. The messages are made up. */
import { describe, expect, test } from 'bun:test'
import type { JudgePort } from '@matemind/protocol/v2'
import { buildPlan, type PlanOptions } from './route'
import { team } from './route.test'

const work = async (text: string, opts: PlanOptions = {}) => (await buildPlan(text, team(), opts)).parts.filter((p) => p.kind === 'do' || p.kind === 'question').map((p) => [p.kind, p.employeeId])

describe('not sure = one thing', () => {
    test('a shared link and what to do with it', async () => {
        expect(await work('7- 长按复制此条消息，打开抖音搜索，查看更多作品。 https://v.example.com/AbCd12/ :2pm  这个短视频账号研究下')).toHaveLength(1)
        expect(await work('https://www.example.com/groups/1/\n官网这个 看下这个帖子， 给他介绍一下这个活动？')).toHaveLength(1)
    })
    test('a defect and the question about it', async () => {
        for (const t of ['网站页面保存之后怎么还要登录，还是会跳回首页，我觉得保存以后应该自动记住了吧', '这个报表我为什么不能放大看，以前有这个功能的，报表还有页码，这里都没有页码', '登录页面又打不开了，是哪里有问题吗']) expect([t, (await work(t)).length]).toEqual([t, 1])
    })
    test('duties of two employees in one request', async () => {
        for (const t of ['让大家都写一份短视频指南，然后把这个指南都挂到官网页面上', '上周做的那组短视频，看看能不能也发出来 放到官网页面上', '看看短视频的数据是不是掉了，换个好一点的封面']) expect([t, (await work(t)).length]).toEqual([t, 1])
    })
    test('a letter that was pasted, with a question in it', async () => {
        expect(await work('Hello!\n\nThis is Example Pay.\n\nYour website needs a checkout page.\n\nCould you please confirm whether your team can build this page?\n\nLooking forward to hearing from you!\n\n这个官网的处理下')).toEqual([['do', 'web']])
    })
    test('its words are the message as it is, without a list of its sentences', async () => {
        const text = '网站页面保存之后怎么还要登录？短视频的封面也不对，我觉得应该自动换掉了吧'
        const { parts } = await buildPlan(text, team())
        expect(parts).toMatchObject([{ kind: 'do', points: [], words: text, title: '网站页面保存之后怎么还要登录' }])
    })
    test('a remark in brackets beside a question', async () => { expect(await work('你是什么模型？（部署验证测试）')).toEqual([['question', 'xh']]) })
    test('an employee was picked: all of it is one thing for them, unless the user changes the subject', async () => {
        expect(await work('1.00 复制打开这个，看看【示例】的作品 https://v.example.com/x/ \n这个能照着做一个我们自己的吗', { employeeId: 'video' })).toEqual([['do', 'video']])
        expect(await work('第一件：列两种水果。第二件：列两种花。', { employeeId: 'video' })).toHaveLength(1)
        expect(await work('把短视频剪短。另外登录按钮改大', { employeeId: 'video' })).toHaveLength(2)
    })
})

test('who is to do it is no thing of its own', async () => {
    expect(await work('短视频的封面太糊了，让网站工程师看看')).toEqual([['do', 'web']])
    expect(await work('登录按钮点不动了，让橱窗编辑处理一下吧')).toEqual([['do', 'video']])
})

describe('the words say that it is another thing', () => {
    test('dealt out by name, a change of subject, counted on, a question about something else', async () => {
        expect(await work('让橱窗编辑剪视频。让数据分析师出上周的报表')).toEqual([['do', 'video'], ['do', 'data']])
        expect(await work('短视频的封面换一张，另外登录按钮点不动了，对了帮我订个会议室')).toEqual([['do', 'video'], ['do', 'web'], ['do', 'boss']])
        expect(await work('短视频的封面换一张，然后登录按钮点不动了')).toEqual([['do', 'video'], ['do', 'web']])
        expect(await work('把短视频的封面换一张。上周的报表什么时候能好？')).toEqual([['do', 'video'], ['question', 'xh']])
    })
})

test('asked of somebody by name: theirs, though it reads as a question', async () => {
    expect(await work('让橱窗编辑写一句标题，不超过十个字。另外让网站工程师说说登录按钮用图里哪个颜色好，只说建议，先不要改代码')).toEqual([['do', 'video'], ['do', 'web']])
    expect(await work('让数据分析师弄的那张表进展怎么样')).toEqual([['question', 'xh']])
})

test('one thing goes to one employee: who is named, else whom the judge gives the whole', async () => {
    const judge = (all: Record<string, number>): JudgePort => ({ ask: async (qs) => qs.map((q) => ({ id: q.id, probabilities: (q.id === 'who:all' ? all : q.id === 'who:0' ? { 'employee:video': 0.95 } : q.id.startsWith('who:') ? { 'employee:web': 0.95 } : {}) as Record<string, number> })) })
    const text = '看下仓库的情况，把那边的余量弄一弄'
    expect(await work(text, { judge: judge({ 'employee:data': 0.8 }) })).toEqual([['do', 'data']])
    expect(await work(`${text}，让网站工程师来做`, { judge: judge({ 'employee:data': 0.8 }) })).toEqual([['do', 'web']])
})
