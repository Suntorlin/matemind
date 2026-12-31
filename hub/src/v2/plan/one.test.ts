/** One message is one thing for one employee. What a sentence is and who fits it has its own tests: split.test.ts, route.test.ts. */
import { describe, expect, test } from 'bun:test'
import type { JudgePort, JudgeQuestion } from '@matemind/protocol/v2'
import { splitsWork } from './one'
import { buildPlan, type PlanContext, type PlanEmployee, type PlanOptions } from './route'

const person = (id: string, name: string, role: string, position: PlanEmployee['position'] = 'staff'): PlanEmployee => ({ id, name, role, domains: [], position, recent: [] })
const team = (over: Partial<PlanContext> = {}): PlanContext => ({ employees: [
    person('poster', '橱窗编辑', '负责海报和封面'), person('web', '网站工程师', '负责网站页面、按钮和登录'),
    person('boss', '主管', '没有指定员工的杂活都由我做', 'supervisor'), person('x', '小哈', '跟员工要总结', 'overseer'),
], lines: [], samples: [], ...over })
const plan = (text: string, ctx = team(), opts: PlanOptions = {}) => buildPlan(text, ctx, { ...opts, whole: true })
const one = async (text: string, ctx = team(), opts: PlanOptions = {}) => { const p = await plan(text, ctx, opts); expect(p.parts).toHaveLength(1); return p.parts[0]! }
/** Says these odds for whose it is, and `kind` for every sentence it is asked about. */
const judge = (who: Record<string, number>, kind?: string, seen: JudgeQuestion[][] = []): JudgePort => ({ async ask(qs) { seen.push(qs); return qs.map((q) => ({ id: q.id, probabilities: q.id.startsWith('kind:') ? (kind ? { [kind]: 0.9 } : {}) : who })) } })

describe('one message, one thing', () => {
    test('what was cut in two before is one: the words as they were written, no points, no 「等 N 处」', async () => {
        const text = '把门口海报换一张，标题也改短一点，另外登录按钮点不动了'
        expect((await buildPlan(text, team())).parts).toHaveLength(2)
        const p = await plan(text)
        expect(p).toMatchObject({ segments: [text], whole: true })
        expect(p.groups).toBeUndefined()
        expect(p.parts).toHaveLength(1)
        expect(p.parts[0]).toMatchObject({ kind: 'do', words: text, points: [], segments: [0] })
        expect(p.parts[0]!.title).not.toMatch(/等 \d+ 处/)
    })
    test('a voice message of half sentences, whatever the judge makes of each', async () => {
        const text = '首页的菜单太长，登录旁边的按钮留两个，营业时间没显示。底部的链接颜色太浅。这几处按钮和页面都看一下'
        for (const kind of [undefined, 'do', 'question', 'context']) expect(await one(text, team(), { judge: judge({ 'employee:web': 0.9 }, kind) })).toMatchObject({ kind: 'do', employeeId: 'web', words: text, points: [], title: '首页的菜单太长，登录旁边的按钮留两个，营业时间没显示。底部的链接颜色太浅' })
    })
    test('off unless switched on', () => {
        const was = process.env.MATEMIND_V2_SPLIT_WORK
        try {
            delete process.env.MATEMIND_V2_SPLIT_WORK
            expect(splitsWork()).toBe(false)
            process.env.MATEMIND_V2_SPLIT_WORK = '1'
            expect(splitsWork()).toBe(true)
        } finally { if (was === undefined) delete process.env.MATEMIND_V2_SPLIT_WORK; else process.env.MATEMIND_V2_SPLIT_WORK = was }
    })
})

describe('what it is', () => {
    test('nothing but questions: 小哈. A question beside work is asked of who does the work', async () => {
        expect(await one('上周的数据怎么样？一周有几天？')).toMatchObject({ kind: 'question', employeeId: 'x', reason: '小哈来答' })
        expect(await one('辛苦了。一周有几天？说个数就行')).toMatchObject({ kind: 'question' })
        expect(await one('一周有几天？（只是试试）')).toMatchObject({ kind: 'question' })
        expect(await one('上周的数据怎么样？把门口海报换一张。')).toMatchObject({ kind: 'do', employeeId: 'poster' })
    })
    test('a rule among work stays in the words of that work; a rule alone is kept as one, without the praise beside it', async () => {
        const text = '把门口海报换一张。以后封面都不要用红色。'
        expect(await one(text)).toMatchObject({ kind: 'do', employeeId: 'poster', words: text })
        expect(await one('这版不错。以后封面都不要用红色。')).toMatchObject({ kind: 'rule', employeeId: null, title: '以后封面都不要用红色', words: '以后封面都不要用红色' })
        // 小哈 only answers, so with a rule beside it the question is work.
        expect(await one('以后封面都不要用红色。上周的数据怎么样？')).toMatchObject({ kind: 'do' })
    })
    test('thanks alone are nothing; a statement alone is shown as work, never dropped', async () => {
        expect(await one('这版不错，辛苦了')).toMatchObject({ kind: 'ack' })
        expect(await one('昨天说的那张桌子')).toMatchObject({ kind: 'do' })
    })
    test('the title is how it begins, without praise and links in front', async () => {
        expect((await one('这版不错。把门口海报换一张')).title).toBe('把门口海报换一张')
        expect((await one('https://example.com/a?b=c 这个页面的登录按钮点不动')).title).toBe('这个页面的登录按钮点不动')
        expect((await one('别让橱窗编辑弄了，给网站工程师，把封面换一张')).title).toBe('把封面换一张')
    })
})

describe('who gets it', () => {
    test('picked, named, refused', async () => {
        expect(await one('把门口海报换一张。另外登录按钮点不动了', team(), { employeeId: 'web' })).toMatchObject({ employeeId: 'web', reason: '你选了它' })
        expect(await one('登录按钮点不动了。让橱窗编辑看看，顺便把标题改短')).toMatchObject({ employeeId: 'poster', reason: '你点了名' })
        expect((await one('别让橱窗编辑弄了，把门口海报换一张')).employeeId).not.toBe('poster')
    })
    test('it goes on with the open item the words are about, also when they say more', async () => {
        const lines = [{ id: 'l1', title: '海报尺寸对比表', about: '', employeeId: 'poster', updatedAt: 1 }]
        expect(await one('海报尺寸对比表再加两列。颜色也调一下。', team({ lines }))).toMatchObject({ lineId: 'l1', employeeId: 'poster', lineTitle: '海报尺寸对比表' })
    })
    test('a finished item is offered, and never taken by itself', async () => {
        const over = [{ id: 'l1', title: '海报尺寸对比表', about: '', employeeId: 'poster', updatedAt: 1 }]
        expect(await one('海报尺寸对比表再加两列', team({ over }))).toMatchObject({ lineId: null, past: { lineId: 'l1' } })
    })
    test('the judge says it for the message; of several sentences an open item it is not sure of gets nothing', async () => {
        const text = '帮我把菜单那块看一下。颜色也调一下。'
        expect(await one(text, team(), { judge: judge({ 'employee:web': 0.8, none: 0.1 }) })).toMatchObject({ employeeId: 'web', basis: 'judge' })
        expect(await one(text, team(), { judge: judge({ none: 0.9 }) })).toMatchObject({ employeeId: 'boss' })
        const lines = [{ id: 'l1', title: '报价单', about: '', employeeId: 'web', updatedAt: 1 }]
        expect(await one(text, team({ lines }), { judge: judge({ 'line:l1': 0.5 }) })).toMatchObject({ employeeId: 'web', lineId: null })
        expect(await one(text, team({ lines }), { judge: judge({ 'line:l1': 0.8 }) })).toMatchObject({ employeeId: 'web', lineId: 'l1' })
    })
    test('a judge that is down changes nothing', async () => {
        const text = '帮我把菜单那块看一下。颜色也调一下。', down: JudgePort = { ask: async () => { throw new Error('down') } }
        expect((await plan(text, team(), { judge: down })).parts).toEqual((await plan(text)).parts)
    })
})

test('the judge is asked less: once for the whole, never sentence by sentence, and not at all when it changes nothing', async () => {
    const seen: JudgeQuestion[][] = [], ask = judge({ 'employee:web': 0.8 }, undefined, seen)
    await plan('帮我把菜单那块看一下。另外颜色也调一下。然后把价格也对一下。', team(), { judge: ask })
    expect(seen.map((qs) => qs.map((q) => q.id))).toEqual([['who:all']])
    seen.length = 0
    await plan('让橱窗编辑把封面换一张。昨天那版我看过了。', team(), { judge: ask })
    await plan('上周的数据怎么样？', team(), { judge: ask })
    expect(seen).toEqual([])
})
