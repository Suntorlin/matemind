import { describe, expect, test } from 'bun:test'
import { parseDecisions, parseOption } from './decide'
import { DECIDE } from './testkit'

describe('parseOption', () => {
    const cases: [string, { label: string; recommended: boolean; why: string | null }][] = [
        ['重启（推荐）', { label: '重启', recommended: true, why: null }],
        ['重启 (recommended)', { label: '重启', recommended: true, why: null }],
        ['免费试一次（推荐，直接打在最大的流失上）', { label: '免费试一次', recommended: true, why: '直接打在最大的流失上' }],
        ['停（推荐：0 注册（9/10 没标赞助））', { label: '停', recommended: true, why: '0 注册（9/10 没标赞助）' }],
        ['MIT（推荐）：更容易被收录', { label: 'MIT', recommended: true, why: '更容易被收录' }],
        ['先合（改动小，推荐）', { label: '先合', recommended: true, why: '改动小' }],
        ['不动（约 1.5 万）', { label: '不动（约 1.5 万）', recommended: false, why: null }],
        ['全部按推荐执行', { label: '全部按推荐执行', recommended: false, why: null }],
        ['[x] A 连载', { label: 'A 连载', recommended: true, why: null }],
        ['[ ] B 拍贴', { label: 'B 拍贴', recommended: false, why: null }],
    ]
    for (const [source, want] of cases) test(source, () => expect(parseOption(source)).toMatchObject(want))
})

describe('parseDecisions', () => {
    test('one question; the reason comes from the nearest recommending sentence above', () => {
        const md = `## 选型\n表格如下。我建议用 A，因为它少一次请求。\n\n${DECIDE('用哪个？', 'A（推荐）', 'B')}`
        expect(parseDecisions(md)).toEqual([expect.objectContaining({ n: 1, question: '用哪个？', why: '我建议用 A，因为它少一次请求。' })])
    })
    test('no reason anywhere: null, also when it is under another heading', () => {
        expect(parseDecisions(`我建议 X。\n\n## 另一节\n${DECIDE('用哪个？', 'A（推荐）', 'B')}`)[0]!.why).toBeNull()
        expect(parseDecisions(DECIDE('用哪个？', 'A', 'B'))[0]!.why).toBeNull()
    })
    test('several questions in one block, with list numbers', () => {
        const md = '```decide\n1. 先做哪块？\n- 甲（推荐）\n- 乙\n\n2、什么顺序？\n- 顺着\n- 倒着\n```'
        expect(parseDecisions(md).map((q) => [q.n, q.question, q.options.map((o) => o.label)])).toEqual([[1, '先做哪块？', ['甲', '乙']], [2, '什么顺序？', ['顺着', '倒着']]])
    })
    test('numbers run on over blocks; an example inside other code is not a question', () => {
        const md = [DECIDE('一？', 'a', 'b'), '````md', DECIDE('示例？', 'x', 'y'), '````', '````details 展开', DECIDE('二？', 'c', 'd'), '````'].join('\n')
        expect(parseDecisions(md).map((q) => [q.n, q.question])).toEqual([[1, '一？'], [2, '二？']])
    })
    test('question: / options: / label: form', () => {
        const md = '```decide\nid: x\nquestion: 可以吗？\noptions:\n  - label: 可以（推荐）\n    description: 改动小\n  - label: 要改\n    description: 告诉我哪里\n```'
        expect(parseDecisions(md)[0]).toMatchObject({ question: '可以吗？', why: '改动小', options: [{ label: '可以', recommended: true }, { label: '要改', recommended: false }] })
    })
    test('one line cut by bars; only options; only open questions; numbered options', () => {
        expect(parseDecisions('```decide\n先做哪件 | 角标（推荐，改动小） | 文案\n```')[0]).toMatchObject({ question: '先做哪件', why: '改动小', options: [{ label: '角标' }, { label: '文案' }] })
        expect(parseDecisions('### 这次怎么合？\n```decide\n- 先选（推荐）\n- 不合\n```')[0]!.question).toBe('这次怎么合？')
        expect(parseDecisions('```decide\n谁来做？\n要催吗？\n```').map((q) => q.question)).toEqual(['谁来做？', '要催吗？'])
        expect(parseDecisions('下一步\n```decide\n1. 回帖（推荐，零成本）\n   写真实故事\n2. 重做\n   画质更好\n```')[0]!.options.map((o) => o.label)).toEqual(['回帖', '重做'])
    })
    test('two recommended options: neither is, so 「以后别问我」 cannot take one', () => {
        expect(parseDecisions(DECIDE('选？', 'A（推荐）', 'B（推荐）'))[0]!.options.some((o) => o.recommended)).toBe(false)
    })
    test('an unclosed fence and an empty block do not throw', () => {
        expect(parseDecisions('```decide\n选？\n- a')).toHaveLength(1)
        expect(parseDecisions('```decide\n```')).toEqual([])
    })
})
