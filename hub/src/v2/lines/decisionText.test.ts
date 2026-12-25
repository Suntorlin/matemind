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
})
