/** One goal for several people, or several things in one breath. */
import { describe, expect, test } from 'bun:test'
import { buildPlan, isSibling } from './route'
import { team } from './route.test'

const plan = (text: string, ctx = team()) => buildPlan(text, ctx)
const groups = async (text: string) => { const p = await plan(text); return (p.groups ?? []).map((g) => ({ title: g.title, who: g.partIds.map((id) => p.parts.find((x) => x.id === id)!.employeeId) })) }

describe('goalsOf', () => {
    test('one sentence that deals it out by name: one goal, called after what stands in front', async () => {
        expect(await groups('官网要改版，文案让橱窗编辑写，页面让网站工程师做')).toEqual([{ title: '官网要改版', who: ['video', 'web'] }])
        expect(await groups('圣诞活动：封面让橱窗编辑出，落地页让网站工程师做，数据让数据分析师盯')).toMatchObject([{ who: ['video', 'web', 'data'] }])
    })
    test('what stands in front is no item of its own; real work in front is', async () => {
        for (const t of ['官网要改版，文案让橱窗编辑写，页面让网站工程师做', '我们准备搞圣诞活动，封面让橱窗编辑出，落地页让网站工程师做']) expect((await plan(t)).parts.map((p) => p.employeeId)).toEqual(['video', 'web'])
        expect((await plan('首页要改版，把按钮修一下，封面让橱窗编辑出，落地页让网站工程师做')).parts.find((p) => p.employeeId === 'web')!.words).toContain('把按钮修一下')
        expect((await plan('官网要改版。')).parts).toHaveLength(1)
    })
    test('about the same thing, or one leans on the other', async () => {
        expect(await groups('让橱窗编辑给新手引导写一版短视频脚本。让网站工程师把新手引导的页面改一下')).toMatchObject([{ who: ['video', 'web'] }])
        expect(await groups('让数据分析师出一份渠道对比。让网站工程师等他做完再改页面')).toMatchObject([{ who: ['data', 'web'] }])
    })
    test('unrelated things stay apart, also in one breath', async () => {
        for (const t of ['让橱窗编辑把视频剪短。让网站工程师修一下登录按钮', '让橱窗编辑把视频剪短，另外让网站工程师修一下登录按钮', '把短视频的封面换一张，登录按钮点不动了也修一下', '让数据分析师出上周的报表']) expect(await groups(t)).toEqual([])
    })
    test('one employee: no group', async () => { expect(await groups('让网站工程师改首页，再让网站工程师改首页的按钮')).toEqual([]) })
})

describe('what may go along', () => {
    test('an open item near the words is offered, not carried', async () => {
        const ctx = team({ lines: [{ id: 'L1', title: '竞品价格对比表', about: '', employeeId: 'data', updatedAt: 1 }] })
        const [part] = (await plan('让网站工程师按竞品价格改一下价格页', ctx)).parts
        expect(part).toMatchObject({ employeeId: 'web', lineId: null, related: [{ lineId: 'L1', title: '竞品价格对比表' }] })
        expect(part!.carry).toBeUndefined()
        // A finished one is as good to bring along.
        expect((await plan('让网站工程师按竞品价格改一下价格页', team({ over: ctx.lines }))).parts[0]!.related).toEqual([{ lineId: 'L1', title: '竞品价格对比表' }])
        expect((await plan('让网站工程师修登录按钮', ctx)).parts[0]!.related).toBeUndefined()
    })
})

describe('what is behind the colon belongs to the order', () => {
    test('no part of it becomes a question to 小哈', async () => {
        const p = await plan('让数据分析师查一下：他名下现在有哪些事，各到哪一步，最近的结论是什么。直接回答，不写报告。')
        expect(p.parts.map((x) => [x.kind, x.employeeId])).toEqual([['do', 'data']])
        expect(p.parts[0]!.words).toContain('各到哪一步，最近的结论是什么')
    })
})

describe('isSibling', () => {
    test('another name before the same words is another thing', () => {
        for (const [a, b] of [['出一份灯笼海报配色单', '出一份粽子海报配色单'], ['圣诞活动页要上线', '端午活动页要上线']] as const) expect(isSibling(a, b)).toBe(true)
        for (const [a, b] of [['出一份灯笼海报配色单', '灯笼海报配色单再加两种红色'], ['短视频数据对比表', '做一张短视频数据对比表'], ['首页改版', '改一下首页改版的按钮'], ['修登录按钮', '登录按钮还是点不动']] as const) expect(isSibling(a, b)).toBe(false)
    })
    test('it does not go into the open one, unless the user says so', async () => {
        const ctx = team({ lines: [{ id: 'L1', title: '出一份灯笼海报配色单', about: '', employeeId: 'video', updatedAt: 1 }] })
        expect((await plan('让橱窗编辑出一份粽子海报配色单', ctx)).parts[0]!.lineId).toBeNull()
        expect((await plan('灯笼海报配色单再加两种红色', ctx)).parts[0]!.lineId).toBe('L1')
    })
})

describe('one message, several employees', () => {
    const L = (id: string, title: string, about = '') => ({ id, title, about, employeeId: 'video', updatedAt: 1 })
    const lines = [L('cafe', '让橱窗编辑给一家咖啡店起三个名字，写成一份很短的报告。起名前先问我想要什么感觉'), L('cat', '顺便写一句关于猫的俏皮话，直接回答'), L('tree', '让橱窗编辑列出三种常见的树，直接回答，不写报告', '松树、柳树、杨树')]
    const over = [L('tide', '让橱窗编辑用一句话解释什么是潮汐，直接回答，不写报告'), L('poem', '让橱窗编辑写一首关于冬天的四行短诗，等 3 处')]
    const one = async (t: string) => (await plan(t, team({ lines, over }))).parts
    test('birds do not go into the trees; the tide does come back; the cafe is offered', async () => {
        expect((await one('让橱窗编辑列两种常见的鸟，直接回答'))[0]).toMatchObject({ lineId: null })
        expect((await one('让橱窗编辑列两种常见的鸟，直接回答'))[0]!.past).toBeUndefined()
        expect((await one('让橱窗编辑把潮汐那句解释再改短一点，直接回答'))[0]!.past).toMatchObject({ lineId: 'tide' })
        expect((await one('让橱窗编辑写一句咖啡店门口的招牌文案，要带上店名，直接回答'))[0]).toMatchObject({ lineId: null, related: [{ lineId: 'cafe' }] })
        expect((await one('让橱窗编辑把常见的树再列一次，单独一件'))[0]).toMatchObject({ lineId: null })
        expect((await one('让橱窗编辑写一句咖啡店门口的招牌文案，直接回答。再让橱窗编辑列两种常见的鸟，单独一件')).map((p) => p.lineId)).toEqual([null, null])
        expect((await one('让橱窗编辑写一首春天的诗'))[0]!.past).toBeUndefined()
    })
})

test('the name of a model does not make two things one', async () => {
    const lines = [{ id: 'fruit', title: '用 haiku 列三种常见的水果，直接回答', about: '', employeeId: 'video', updatedAt: 1 }]
    expect((await plan('让橱窗编辑派一个分身（模型 haiku）去列两种常见的花，你只核对它交回的结果，然后直接回答我', team({ lines }))).parts[0]!.lineId).toBeNull()
})
