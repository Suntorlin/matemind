/** What counts as giving the whole thing to somebody in plain words. The messages are made up. */
import { describe, expect, test } from 'bun:test'
import { assignedTo } from './assigned'
import { buildPlan, type PlanEmployee } from './route'

const e = (id: string, name: string, role: string, position: PlanEmployee['position'] = 'staff'): PlanEmployee => ({ id, name, role, domains: [], recent: [], position })
const team = [e('matemind', 'Matemind', '我负责 Matemind 本身的功能'), e('des', '店面设计师', '界面和设计体系'), e('grow', '橱窗编辑', '短视频账号'), e('mkt', 'Loafy MKT', 'Loafy 的推广'), e('boss', '主管', '没有指定员工的杂活', 'supervisor'), e('xh', '小哈', '跟用户对话', 'overseer')]
const to = (t: string) => assignedTo(t, team)

describe('the whole thing is given to somebody', () => {
    test('said plainly', () => {
        for (const t of ['给店面设计师做', '还是给店面设计师做吧', '换成店面设计师', '不对，换成店面设计师吧', '这件事交给店面设计师处理', '这个转给店面设计师', '让店面设计师来做', '由店面设计师负责', '店面设计师来做吧', '挺好的。这件给店面设计师做就行']) expect([t, to(t)]).toEqual([t, 'des'])
        for (const t of ['换成 Matemind', '交给matemind去处理下这个菜单吧', '给 @Matemind 做']) expect([t, to(t)]).toEqual([t, 'matemind'])
        expect(to('还是交给 loafy mkt 吧')).toBe('mkt')
    })
    test('a question, a guess, a condition is not', () => {
        for (const t of ['为什么没有让店面设计师去做啊', '为什么不交给店面设计师做呢', '要不要换成店面设计师', '能不能给店面设计师做', '给店面设计师做？', '这个事情应该是店面设计师做吧', '可能要给店面设计师做', '如果做不完，给店面设计师做', '等文案定了再给店面设计师做', '以后给店面设计师做', '怎么是 Matemind 在做，不合理']) expect([t, to(t)]).toEqual([t, null])
    })
    test('one piece of it, a mention, a quote, a comparison, a report on what was done is not', () => {
        for (const t of ['让店面设计师看一下', '让店面设计师从配色角度看下吧', '可以问问橱窗编辑', '让橱窗编辑评估一下', '要记得让店面设计师做好界面设计', '给店面设计师做参考', '给店面设计师做一张图', '给店面设计师和橱窗编辑做', '海报给店面设计师做', '给店面设计师做，你继续写文案',
            '像店面设计师那样做', '他说给店面设计师做', '「给店面设计师做」这句是什么意思', '> 给店面设计师做', '上次给店面设计师做', '已经交给店面设计师做', '标题别写橱窗编辑，换成 Matemind', '把作者换成 Matemind', '店面设计师做的那版不错', '更新 matemind 更新插件', `给店面设计师做。${'这是贴进来的一大段。'.repeat(20)}`]) expect([t, to(t)]).toEqual([t, null])
    })
    test('refused, 小哈, two at once: nobody; and it can be said that it stays', () => {
        for (const t of ['不要给店面设计师做', '别换成店面设计师', '给小哈做', '给店面设计师做。给橱窗编辑做']) expect([to(t) === 'des', to(t) === 'xh', to(t) === 'grow']).toEqual([false, false, false])
        for (const t of ['算了，不用换', '还是你来做']) expect(to(t)).toBe('stays')
        expect(to('主按钮换成绿色好不好')).toBeNull()
    })
})

describe('a new message', () => {
    const plan = async (t: string) => (await buildPlan(t, { employees: team, lines: [], samples: [] }, {})).parts.map((p) => `${p.kind}:${p.employeeId}/${p.basis}`)
    test('「想几个方案」 is work, and who stands at its head is named', async () => {
        expect(await plan('橱窗编辑和店面设计师，一起给官网想几个品牌方案吧')).toEqual(['do:grow/named'])
        for (const t of ['想几个活动方案', '给官网再出几条标题', '你们写几个选题']) expect([t, (await plan(t))[0]!.split(':')[0]]).toEqual([t, 'do'])
    })
    test('a question about how many, or put as one, stays a question', async () => {
        for (const t of ['你们一共想几个方案？', '要想几个方案才够', '有几个方案', '想几个方案合适呢', '他们想几个标题了吗', '橱窗编辑，这个账号的粉丝有多少', '几个方案里哪个好']) expect([t, (await plan(t))[0]!.split(':')[0]]).toEqual([t, 'question'])
    })
    test('a Latin name at the head names the employee; inside the words it is still only the product', async () => {
        for (const t of ['Matemind，改一下海报的颜色', 'Matemind 和橱窗编辑，一起改一下海报的颜色', 'matemind 你改一下海报的颜色']) expect([t, await plan(t)]).toEqual([t, ['do:matemind/named']])
        expect((await plan('改一下海报上 Loafy MKT 的颜色'))[0]).not.toContain('/named')
    })
})
