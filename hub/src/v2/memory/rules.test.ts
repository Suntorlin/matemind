/** The standing rules of a session: two sources, each rule once. */
import { describe, expect, test } from 'bun:test'
import { mergeRules, sameRule, type RulesFile } from './rules'

const FILE: RulesFile = { changedAt: 1000, text: ['## 执行', '- 禁止自动 push：任何 session 不得往远程分支主动推送。push 仅在我当轮明确说“推送”时执行。', '- 自主推进：能自己查证的直接做完再汇报。', '', '## 语言', '- 所有输出用中文。'].join('\n') }
const entry = (id: string, text: string, over: object = {}) => ({ id, text, status: 'active', version: 1, updatedAt: 500, ...over }) as never

describe('mergeRules', () => {
    test('a rule in both places is said once, in the fuller words of the file; the others follow', () => {
        const short = entry('m1', '禁止自动push：任何session不得往远程分支主动推送。'), other = entry('m2', '报告里的用户写邮箱，不写 uid。')
        const r = mergeRules(FILE, [short, other], [short, other])
        expect(r.count).toBe(4)
        expect(r.markdown.match(/禁止自动/g)).toHaveLength(1)
        expect(r.markdown).toContain('仅在我当轮明确说')
        expect(r.markdown).toContain('报告里的用户写邮箱')
        expect(r.markdown.indexOf('### 执行')).toBeLessThan(r.markdown.indexOf('### 另外'))
    })
    test('changed in the memory page since: the new words stand in the place of the old ones', () => {
        const e = entry('m1', '禁止自动push：任何session不得推送，除了 docs 仓库。', { version: 2, updatedAt: 2000 })
        const r = mergeRules(FILE, [e], [e])
        expect(r.markdown).toContain('除了 docs 仓库')
        expect(r.markdown).not.toContain('当轮明确说')
        expect(r.count).toBe(3)
    })
    test('a sentence only the database has is kept with the rule of the file; one an employee wrote is not', () => {
        const text = '禁止自动push：任何session不得往远程分支主动推送。推送 docs 仓库会自动部署文档站，每次都要问我。'
        const said = (origin: string) => { const e = entry('m1', text, { origin }); return mergeRules(FILE, [e], [e]) }
        expect(said('user_edit').markdown).toContain('时执行。 推送 docs 仓库会自动部署文档站，每次都要问我。')
        expect(said('user_edit').markdown.match(/主动推送/g)).toHaveLength(1)
        expect(said('user_edit').count).toBe(3)
        expect(said('agent').markdown).not.toContain('docs')
    })
    test('switched off since: gone. A copy tidied away while the rule itself is on, or switched off before the file was written: stays', () => {
        const off = (updatedAt: number) => entry('x', '自主推进：能自己查证的直接做完再汇报。', { status: 'archived', updatedAt })
        expect(mergeRules(FILE, [], [off(2000)]).markdown).not.toContain('自主推进')
        expect(mergeRules(FILE, [], [off(2000), entry('y', '自主推进：能自己查证的直接做完再汇报。')]).markdown).toContain('自主推进')
        expect(mergeRules(FILE, [], [off(500)]).markdown).toContain('自主推进')
    })
    test('no file: only what the database gives, without its ids: nobody reads them there', () => { expect(mergeRules(null, [entry('m', '甲乙丙丁')], [])).toMatchObject({ markdown: '- 甲乙丙丁', count: 1 }) })
    test('short texts are never taken for each other', () => { expect(sameRule('用中文', '用中文回复')).toBe(false) })
})
