/** Whom a new memory is for: the employee it was said to, unless the user clearly means everybody. */
import { describe, expect, test } from 'bun:test'

import { named, namesOf, whyOwn } from './reach'
import { makeService } from './testkit'

const LINE = { user: 'default', employee: 'e1' }
const NAMES = ['acme', 'Acme 网页', 'PA', '店面设计师', 'Loafy', '橱窗']
const own = (text: string, whole = text, byUser = true) => whyOwn(text, whole, byUser, NAMES)

describe('whyOwn', () => {
    test('clearly for everybody, and no project named: it may hold for all', () => {
        for (const text of ['以后都用中文回复。', '所有人写报告都先写结论。', '所有员工推送前都要问我。', '每位员工一天只报一次进度。', '以后部署完都要刷新真实页面。', '你们都不要用感叹号。', 'All agents answer in Chinese.']) expect(own(text)).toBeNull()
    })
    test('no word for everybody: it stays', () => { for (const text of ['标题用蓝色。', '界面要符合设计原则。', '不要推荐没获批的项目。', '两周以后提醒我。']) expect(own(text)).toBe('用户没有明说给所有人') })
    test('not for everybody, or only asked', () => { for (const text of ['不是所有人都要这样写。', '不用全员都改。', '以后都要这样吗？', '以后每回都这样吗，还是就这一回。', '以后画的所有的那批草图都看一遍。']) expect(own(text)).toBe('用户没有明说给所有人') })
    test('a project or an employee in the words, also in the sentence next to it: it stays', () => {
        expect(own('Loafy 的页面以后都不写折扣。')).toBe('提到了「Loafy」')
        expect(own('以后都不写折扣。', '看一下 Loafy 的首页。以后都不写折扣。')).toBe('提到了「Loafy」')
        expect(own('以后都让店面设计师先看。')).toBe('提到了「店面设计师」')
        expect(named('the same page', NAMES)).toBeNull()
        expect(named('改 PA 的首页', NAMES)).toBe('PA')
    })
    test('the sentence was put in other words: the words of the user next to it count', () => {
        expect(own('推送前先问用户。', '改一下标题。所有员工推送前都要先问我。')).toBeNull()
        expect(own('标题用蓝色。', '标题用蓝色。所有员工推送前都要先问我。')).not.toBeNull()
    })
    test('of a decision only what they picked counts; what an employee passes on never does', () => {
        expect(own('所有员工都要先问吗 —— 选了：这件事先问', '所有员工都要先问吗 —— 选了：这件事先问')).not.toBeNull()
        expect(own('推送前要先问吗 —— 选了：所有员工都先问', '推送前要先问吗 —— 选了：所有员工都先问')).toBeNull()
        expect(own('以后所有员工都用中文。', undefined, false)).toContain('转述')
    })
})

describe('the write pipeline', () => {
    const write = async (text: string, actor = 'user', origin: 'user_said' | 'agent' = 'user_said') => {
        const { service } = makeService({ script: { scope: () => ({ user: 0.95 }) } })
        const [out] = await service.write({ text, origin, coordinates: LINE, actor })
        const id = (out as { id: string }).id, changes = service.changesSince(0).filter((change) => change.memoryId === id)
        return { to: service.get(id)!.coordinates, kept: changes.find((change) => change.action === 'kept_own')?.detail as { why: string; would: unknown } | undefined, widened: changes.some((change) => change.action === 'widen') }
    }
    test('the judge would let it hold for everybody, the user did not say so: the employee keeps it, on record', async () => {
        const got = await write('要有手写卡片的温度。')
        expect(got.to).toEqual(LINE)
        expect(got.widened).toBe(false)
        expect(got.kept).toMatchObject({ why: '用户没有明说给所有人', would: { user: 'default' } })
    })
    test('said for everybody: it holds for all, and the morning report can narrow it back', async () => {
        const got = await write('所有员工写报告都要先写结论。')
        expect(got).toMatchObject({ to: { user: 'default' }, widened: true, kept: undefined })
    })
    test('an employee never makes a note hold for everybody', async () => {
        expect((await write('所有员工写报告都要先写结论。', 'line:l1')).to).toEqual(LINE)
        expect((await write('所有员工写报告都要先写结论。', 'line:l1', 'agent')).to).toEqual(LINE)
    })
    test('names come from the projects and the employees', () => {
        const { db } = makeService()
        db.query("INSERT INTO domains (id, namespace, name, aliases, status, created_at, updated_at, label) VALUES ('d1', 'default', 'cloudy', '[\"yunduo\"]', 'active', 0, 0, '云朵')").run()
        expect(namesOf(db, 'default')).toEqual(expect.arrayContaining(['cloudy', '云朵', 'yunduo']))
    })
})
