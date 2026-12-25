import { describe, expect, it } from 'vitest'
import { parseReport, refsFor, sameQuestion, shownParts } from './reportParts'

/* Short samples in the shapes real reports use (12 shapes, seen in 759 reports with a decide block). The words are made up. */
const F = '```'
const one = (md: string) => parseReport(md).decisions[0]!
const opts = (md: string) => one(md).options.map((o) => `${o.label}${o.primary ? '*' : ''}`)

describe('decide blocks', () => {
    it('a question and options, one recommended', () => {
        const d = one(`${F}decide\n用哪张封面？\n- 用 A\n- 用 B（推荐）\n${F}`)
        expect(d).toMatchObject({ id: 'q0', question: '用哪张封面？' })
        expect(d.options).toEqual([{ id: 'o0', label: '用 A', primary: false }, { id: 'o1', label: '用 B', primary: true }])
    })
    it('the reason inside the mark stays, before or after it', () => {
        expect(opts(`${F}decide\n先做哪个？\n- 改按钮（推荐，半天能好）\n- 重做（已做，推荐）\n- 只改字 (recommended)\n${F}`)).toEqual(['改按钮（半天能好）*', '重做（已做）*', '只改字*'])
    })
    it('「不推荐」 and 「按推荐执行」 are not a recommendation', () => {
        expect(opts(`${F}decide\n怎么做？\n- 全部按推荐执行\n- 重做（不推荐）\n${F}`)).toEqual(['全部按推荐执行', '重做（不推荐）'])
    })
    it('several questions in one block, numbered', () => {
        const d = parseReport(`${F}decide\n1. 先上吗？\n- 上\n- 不上\n2. 谁来看？\n- 我\n- 你\n${F}`).decisions
        expect(d.map((x) => [x.id, x.question, x.options.length])).toEqual([['q0', '先上吗？', 2], ['q1', '谁来看？', 2]])
    })
    it('several blocks count on', () => expect(parseReport(`${F}decide\n甲？\n- 1\n${F}\n字\n${F}decide\n乙？\n- 2\n${F}`).decisions.map((d) => d.id)).toEqual(['q0', 'q1']))
    it('checkbox options and a second line of the question', () => {
        const d = one(`${F}decide\n要改价吗？\n现在 299。\n- [ ] 改\n- [x] 不改\n${F}`)
        expect([d.question, ...d.options.map((o) => o.label)]).toEqual(['要改价吗？ 现在 299。', '改', '不改'])
    })
    it('the fields of the tool: question, label, description', () => {
        const d = one(`${F}decide\nquestion: 先修哪批？\noptions:\n  - label: 第一批（推荐）\n    description: 改动小\n  - label: 都不修\n${F}`)
        expect(d.question).toBe('先修哪批？')
        expect(d.options).toEqual([{ id: 'o0', label: '第一批', primary: true, note: '改动小' }, { id: 'o1', label: '都不修', primary: false }])
    })
    it('one line with bars', () => expect(one(`${F}decide\n先做哪件 | 加角标（推荐） | 改提示\n${F}`)).toMatchObject({ question: '先做哪件', options: [{ label: '加角标', primary: true }, { label: '改提示' }] }))
    it('a numbered list with a recommended item is the options, with its explanations', () => {
        const d = one(`${F}decide\n1. 自己回帖（推荐，零成本）\n   补上真实故事\n2. 找人转发\n${F}`)
        expect(d.options.map((o) => [o.label, o.note])).toEqual([['自己回帖（零成本）', '补上真实故事'], ['找人转发', undefined]])
    })
    it('questions without options stay questions', () => expect(parseReport(`${F}decide\n要补发吗？\n谁来发？\n${F}`).decisions.map((d) => [d.question, d.options.length])).toEqual([['要补发吗？', 0], ['谁来发？', 0]]))
    it('inside a fold, and written as raw html details', () => {
        expect(one(`${F}\`details 更多\n${F}decide\n要吗？\n- 要\n${F}\n${F}\`\n`).question).toBe('要吗？')
        const p = parseReport(`<details><summary>来源</summary>\n\n字\n\n</details>\n\n${F}decide\n要吗？\n- 要\n${F}`)
        expect(p.parts.map((x) => x.kind)).toEqual(['details', 'decide'])
    })
    it('a log in a longer fence does not swallow the rest', () => {
        const p = parseReport(`${F}details 日志\n${F}\`\nline\n${F}\`\n${F}\n\n## 下一步\n\n${F}decide\n上吗？\n- 上\n${F}`)
        expect(p.parts.map((x) => x.kind)).toEqual(['details', 'head', 'decide'])
    })
    it('a decide example in a code block is code; an unclosed block still reads', () => {
        expect(parseReport(`${F}\`markdown\n${F}decide\n例子？\n- 甲\n${F}\n${F}\``).decisions).toEqual([])
        expect(one(`${F}decide\n上吗？\n- 上`).options).toHaveLength(1)
    })
})

describe('the text', () => {
    const md = `# 标题\n\n开头。\n\n## 数据\n\n${F}stats\n1 | 甲\n${F}\n\n## 数据\n\n字\n\n## 要你定的\n\n${F}decide\n上线吗？\n- 上\n${F}`
    it('leaves the title out, and gives every heading its own id', () => {
        const p = parseReport(md)
        expect(p.title).toBe('标题')
        expect(p.outline).toEqual([{ id: 's-数据', label: '数据' }, { id: 's-数据-2', label: '数据' }, { id: 's-要你定的', label: '要你定的' }])
    })
    it('a question beside the text leaves the text, with its empty heading; any other question stays', () => {
        const { parts } = parseReport(md)
        expect(shownParts(parts, ['上线吗'])).toHaveLength(parts.length - 2)
        expect(shownParts(parts, ['别的事'])).toBe(parts)
        expect(sameQuestion('上线吗？', '上线吗')).toBe(true)
    })
    it('points to the sections about the question, at most 4, in reading order', () => {
        const p = parseReport('## 封面停步率\n\n画了人的高。\n\n## 预算\n\n钱。\n\n## 二、三张封面的问题\n\nB 没有写书名。\n\n## 附录\n\n没有。')
        expect(refsFor(p, '冬季用哪张封面？推荐 B，画了人的封面停步率高').map((r) => r.label)).toEqual(['封面停步率', '三张封面的问题'])
        expect(refsFor(p, '要不要给权限')).toEqual([])
    })
})
