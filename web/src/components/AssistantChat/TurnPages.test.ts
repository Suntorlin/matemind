import { describe, expect, it } from 'vitest'

import { currentPart, dotWindow, flipForKey, isTurnRunning, reportTokensOf, shownReport, splitQuestion, turnReportTokens } from './TurnPages'
import type { ConversationTurn } from '@/types/api'

describe('reportTokensOf', () => {
    it('finds every report a reply names, once each, in order', () => {
        const reply = [
            '原型：https://matemind.example.com/share/r/protoTokenAAAAAAAAAAAAAAAAAAAAAA',
            '说明：https://matemind.example.com/share/r/notesTokenBBBBBBBBBBBBBBBBBBBBBB',
            '再说一次原型 https://matemind.example.com/share/r/protoTokenAAAAAAAAAAAAAAAAAAAAAA'
        ].join('\n')
        expect(reportTokensOf(reply)).toEqual(['protoTokenAAAAAAAAAAAAAAAAAAAAAA', 'notesTokenBBBBBBBBBBBBBBBBBBBBBB'])
    })

    it('returns nothing for a reply without a report', () => {
        expect(reportTokensOf('没有链接')).toEqual([])
        expect(reportTokensOf(null)).toEqual([])
    })
})

describe('splitQuestion', () => {
    it('turns attached file paths into a count', () => {
        expect(splitQuestion('@/var/folders/a/IMG_1.jpg\n这个移动端不够好')).toEqual({ text: '这个移动端不够好', files: 1 })
        expect(splitQuestion('只有文字')).toEqual({ text: '只有文字', files: 0 })
    })
})

describe('dotWindow', () => {
    it('draws every dot for a short session', () => {
        expect(dotWindow(5, 4)).toEqual({ start: 0, end: 5 })
    })
    it('keeps nine dots around the current turn for a long one', () => {
        expect(dotWindow(40, 20)).toEqual({ start: 16, end: 25 })
        expect(dotWindow(40, 0)).toEqual({ start: 0, end: 9 })
        expect(dotWindow(40, 39)).toEqual({ start: 31, end: 40 })
    })
})

describe('isTurnRunning', () => {
    const turn = { status: 'open' } as ConversationTurn
    it('is not running when the agent is idle, even if the last turn is open', () => {
        expect(isTurnRunning(turn, 4, 5, false)).toBe(false)
    })
    it('is running only for the last open turn while the agent works', () => {
        expect(isTurnRunning(turn, 4, 5, true)).toBe(true)
        expect(isTurnRunning(turn, 3, 5, true)).toBe(false)
        expect(isTurnRunning({ status: 'closed' } as ConversationTurn, 4, 5, true)).toBe(false)
    })
    it('counts a just-sent turn without a reply as running before the agent reports thinking', () => {
        const fresh = { status: 'open', assistantPreview: null, createdAt: 1_000_000 } as ConversationTurn
        expect(isTurnRunning(fresh, 4, 5, false, 1_000_000 + 5_000)).toBe(true)
        expect(isTurnRunning(fresh, 4, 5, false, 1_000_000 + 10 * 60_000)).toBe(false)
        expect(isTurnRunning({ ...fresh, assistantPreview: '好了' }, 4, 5, false, 1_000_000 + 5_000)).toBe(false)
    })
})

describe('currentPart', () => {
    const items = [{ id: 'a', title: 'A', top: 100 }, { id: 'b', title: 'B', top: 600 }, { id: 'c', title: 'C', top: 1200 }]
    it('names no part above the first heading, then the last heading passed', () => {
        expect(currentPart(items, 50)).toBe(-1)
        expect(currentPart(items, 700)).toBe(1)
        expect(currentPart(items, 5000)).toBe(2)
    })
})


describe('flipForKey', () => {
    const key = (k: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) =>
        ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods })

    it('maps ← and → to the previous and the next page', () => {
        expect(flipForKey(key('ArrowLeft'), false)).toBe(-1)
        expect(flipForKey(key('ArrowRight'), false)).toBe(1)
        expect(flipForKey(key('ArrowUp'), false)).toBe(0)
    })

    it('leaves the keys alone while typing or with a modifier', () => {
        expect(flipForKey(key('ArrowLeft'), true)).toBe(0)
        expect(flipForKey(key('ArrowRight', { metaKey: true }), false)).toBe(0)
        expect(flipForKey(key('ArrowLeft', { altKey: true }), false)).toBe(0)
        expect(flipForKey(key('ArrowRight', { shiftKey: true }), false)).toBe(0)
    })
})

describe('shownReport', () => {
    it('shows the last report until the reader picks another', () => {
        expect(shownReport([], undefined)).toBeNull()
        expect(shownReport(['a', 'b', 'c'], undefined)).toEqual({ index: 2, token: 'c' })
        expect(shownReport(['a', 'b', 'c'], 0)).toEqual({ index: 0, token: 'a' })
        expect(shownReport(['a'], 3)).toEqual({ index: 0, token: 'a' })
    })
})

describe('turnReportTokens', () => {
    const reply = '性能报告：https://matemind.example.com/share/r/perfTokenCCCCCCCCCCCCCCCCCCCCCCC'

    it('shows no report when the reply only names an older one again', () => {
        expect(turnReportTokens({ assistantPreview: reply, reportTokens: [] })).toEqual([])
    })

    it('keeps the reports the turn made', () => {
        expect(turnReportTokens({ assistantPreview: reply, reportTokens: ['perfTokenCCCCCCCCCCCCCCCCCCCCCCC'] })).toEqual(['perfTokenCCCCCCCCCCCCCCCCCCCCCCC'])
    })

    it('falls back to every named report for a turn from an older hub', () => {
        expect(turnReportTokens({ assistantPreview: reply })).toEqual(['perfTokenCCCCCCCCCCCCCCCCCCCCCCC'])
    })
})
