import { describe, expect, test } from 'bun:test'
import { decisionText } from './module'

describe('inbox.answered → the text the waiting line reads', () => {
    test('question and choice label: readable, with the option key in brackets and the note on its own line', () => {
        expect(decisionText({ choice: 'a', note: '先停 vm', question: '要不要重启 runner？', choiceLabel: '重启' })).toBe('[decision] 问题：要不要重启 runner？\n你的决定：重启（a）\n先停 vm')
        expect(decisionText({ choice: 'a', note: null, question: '要不要重启 runner？', choiceLabel: '重启' })).toBe('[decision] 问题：要不要重启 runner？\n你的决定：重启（a）')
    })
    test('without the new fields: the short form as before', () => {
        expect(decisionText({ choice: 'a', note: null })).toBe('[decision] a')
        expect(decisionText({ choice: 'a', note: 'ok', question: undefined, choiceLabel: null })).toBe('[decision] a\nok')
    })
    test('only one of the new fields', () => {
        expect(decisionText({ choice: 'b', note: null, question: '换哪个号？' })).toBe('[decision] 问题：换哪个号？\n你的决定：b')
        expect(decisionText({ choice: 'b', note: null, choiceLabel: '账号二' })).toBe('[decision] 你的决定：账号二（b）')
    })
    test('「不用再问，按自己的判断做」 between two employees says how far it goes; no other answer does', () => {
        const own = { choice: 'own', note: null, question: 'A和B互相提问 6 次，还要让他们接着问吗？', choiceLabel: '不用再问，按自己的判断做' }
        const said = decisionText({ ...own, source: 'talk:l1' })
        expect(said).toStartWith('[decision] 问题：A和B互相提问 6 次，还要让他们接着问吗？\n你的决定：不用再问，按自己的判断做（own）\n')
        for (const w of ['只管你们两人商量的这件事', '原本在等用户定的事', '推送', '部署', '花钱', '对外发送', '仍要等用户']) expect(said).toContain(w)
        for (const x of [{ ...own, source: 'followup:l1' }, { ...own, source: 'ask_user:l1' }, { ...own, choice: 'go', source: 'talk:l1' }, own]) expect(decisionText(x)).not.toContain('只管')
    })
})
