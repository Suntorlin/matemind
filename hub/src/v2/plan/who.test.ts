/** Messages that are easy to give to the wrong employee. */
import { describe, expect, test } from 'bun:test'
import type { JudgePort } from '@matemind/protocol/v2'
import { buildPlan, type PlanContext, type PlanEmployee } from './route'

const e = (id: string, name: string, role: string | null, position: PlanEmployee['position'] = 'staff'): PlanEmployee => ({ id, name, role, domains: [], recent: [], position })
const ctx: PlanContext = {
    employees: [
        e('matemind', 'Matemind', '我负责 Matemind 本身的迭代：hub、CLI、网页和数字员工机制。'),
        e('window', '社媒经理', null),
        e('notes', '店长助理', '老板的秘书，负责会议纪要、待办和日报'),
        e('boss', '主管', '没有指定员工的杂活都由我做', 'supervisor'),
        e('xh', '小哈', '跟员工要总结，跟用户对话', 'overseer'),
    ],
    lines: [], samples: [],
}
const who = async (text: string, judge?: JudgePort) => (await buildPlan(text, ctx, { judge })).parts.map((p) => `${p.kind}:${p.employeeId}`)

describe('who gets it', () => {
    test('a list of fields for everyone is not work of one of them; the thing it makes goes where the next sentence puts it', async () => {
        expect(await who('让所有员工都写一份指南，搜索 短视频 各个部门的，然后把这份指南放到员工页上')).toEqual(['do:matemind'])
    })
    test('something all employees are to do is for the supervisor, and the judge is not asked', async () => {
        let asked = 0
        const judge: JudgePort = { ask: async (q) => { asked += q.length; return q.map((x) => ({ id: x.id, probabilities: { 'employee:notes': 0.9 } })) } }
        expect(await who('请全体员工都把这个月的小结交给我', judge)).toEqual(['do:boss'])
        expect(asked).toBe(0)
    })
    test('「他的粉丝、短视频」 does not make it work of who runs our accounts', async () => {
        expect(await who('这位插画师的画风不错。先看看他的粉丝和短视频再说')).not.toContain('do:window')
        expect(await who('这个月涨粉太慢，拍两条烤面包的短视频')).toEqual(['do:window'])
    })
    test('a defect of this program put as a question goes to who builds it; a plain question stays with 小哈', async () => {
        for (const t of ['事项页上为什么还有关掉的那件', '收件箱里怎么没有筛选按钮呢', '这份报告为什么不能全屏打开']) expect(await who(t)).toEqual(['do:matemind'])
        for (const t of ['定时任务今天早上跑了没有', '后门的钥匙放在哪里来着', '隔壁面包房为什么突然降价了']) expect(await who(t)).toEqual(['question:xh'])
    })
})
