import { describe, expect, test } from 'bun:test'
import { HABITS, habitOf, kindOf, type Past } from './habits'

const DAY = 86_400_000, NOW = 100 * DAY
const ALL = ['5 处都改', '只改标题，其他先不动', '除了换海报，其他都改'], GO = ['行，照这个做', '还要改，我写在批注里']
const past = (n: number, question: string, options: string[], choice = options[0]!, from = 0): Past[] => Array.from({ length: n }, (_, i) => ({ ref: `decision:${question}${from + i}`, question, options, choice, at: NOW - (from + i + 1) * DAY }))
const onward = '菜单和价目，照这个样子往下做吗？'

describe('the two kinds', () => {
    test.each([
        ['菜单上那几处，要一起改吗？', ALL], ['这些问题怎么改？', ['两批都改，说明页只留一段', '只改第一批']], ['两条提议，要不要做？', ['都做：做完一件接着下一件', '只做第一条', '都先不做']],
    ])('all: %s', (q, o) => expect(kindOf(q, o)).toEqual({ kind: 'all', at: 0 }))
    test.each([
        [onward, GO], ['照这个方向，把剩下的页面做完，行吗？', GO], ['要不要接着做？', ['接着做完', '方向要改，我来写', '不做了']],
    ])('go: %s', (q, o) => expect(kindOf(q, o)?.kind).toBe('go'))
    test.each([
        // A look at something finished: they say what to change.
        ['这版菜单能定稿吗？', ['可以，定稿', '还要改']], ['这个画面方向对吗？', ['对，接着做', '不对']],
        // To choose what comes next, or whether to look into a thing: they often decide otherwise.
        ['下一步先做哪个？', ['先做竖的', '先做横的']], ['还要不要查慢的原因？', ['查，再量两个数字', '先不查']],
        // 「都」 that says something else, and a whole that is not the first thing offered.
        ['城东和城西有谈好的磨坊吗？', ['都还没谈，先写到店再问', '只有城东有']], ['要不要限制？', ['每桌最多 2 个，其余排队', '先不改']], ['先做哪几张？', ['先做 3 张', '7 张都做', '都不做']],
    ])('neither: %s', (q, o) => expect(kindOf(q, o)).toBeNull())
})

describe('a habit', () => {
    test('stands on what they decided, and says how often', () => {
        const h = habitOf('这 3 处要不要改？', ['3 处都改', '只改第一处'], '3 处都改', past(6, '菜单上 5 处，要一起改吗？', ALL), NOW, false)
        expect(h).toMatchObject({ kind: 'all', option: '3 处都改', ref: 'decision:菜单上 5 处，要一起改吗？0' })
        expect(h!.how).toContain('6 次里 6 次选了「全做」')
        expect(h!.because).toContain('他')
    })
    const ask = (p: Past[], x: { q?: string; o?: string[]; rec?: string | null; asked?: boolean } = {}) => habitOf(x.q ?? onward, x.o ?? GO, x.rec === undefined ? (x.o ?? GO)[0]! : x.rec, p, NOW, x.asked ?? false)
    test('too few, too often otherwise, too long ago, or of the other kind: none', () => {
        expect(ask(past(HABITS.least, onward, GO))).not.toBeNull()
        expect(ask(past(HABITS.least - 1, onward, GO))).toBeNull()
        expect(ask([...past(4, onward, GO), ...past(2, onward, GO, '价目还要能打印', 4)])).toBeNull()
        expect(ask(past(6, onward, GO, GO[0], 40))).toBeNull()
        expect(ask(past(6, '菜单上 5 处，要一起改吗？', ALL))).toBeNull()
    })
    test('not when the employee recommends something else, or nothing', () => {
        expect(ask(past(6, onward, GO), { rec: GO[1] })).toBeNull()
        expect(ask(past(6, onward, GO), { rec: null })).toBeNull()
    })
    test('money, publishing, deleting, pushing, access and production data are never a habit, however often they said yes', () => {
        for (const q of ['照这个样子往下做，花 $5 试印一张，行吗？', '照这个做完就上线，行吗？', '照这个方向做，把旧数据删掉，行吗？', '照这个做，推送到 main，行吗？', '照这个做，直接改生产库，行吗？']) expect(ask(past(9, onward, GO), { q })).toBeNull()
        expect(ask(past(9, onward, GO), { o: ['行，照这个做，做完发布', '还要改'] })).toBeNull()
        // And their yes to those is no ground for the others.
        expect(ask(past(9, '照这个做完就上线，行吗？', GO))).toBeNull()
    })
    test('words such as 「一次做完」 count when they were asked in this item within a day, and only for going on', () => {
        const said: Past = { ref: 'decision:said', question: '这一版行吗？', options: ['可以', '还要改'], choice: '一次做完，再给我看', at: NOW - DAY }
        expect(ask([said], { asked: true })).toMatchObject({ ref: 'decision:said', how: expect.stringContaining('一次做完') })
        expect(ask([said])).toBeNull()
        expect(ask([said], { asked: true, q: '菜单上 5 处，要一起改吗？', o: ALL })).toBeNull()
        expect(ask([said], { asked: true, q: '下一步先做哪个？', o: ['先做竖的', '先做横的'] })).toBeNull()
    })
})
