import { describe, expect, it } from 'vitest'
import { reportLayoutHints } from './matemindMcpTools'

describe('reportLayoutHints', () => {
    it('has nothing to say about a well laid out report', () => {
        const markdown = [
            '# 上线完成',
            '',
            '新样式已上线，713 份报告受影响。',
            '',
            '```stats',
            '713 | 报告',
            '```',
            '',
            '![a](asset://1)',
            '![b](asset://2)',
            '![c](asset://3)'
        ].join('\n')
        expect(reportLayoutHints(markdown)).toBe('')
    })

    it('asks for a lead paragraph, a gallery and a folded log', () => {
        const log = Array.from({ length: 25 }, (_, i) => `line ${i}`)
        const markdown = [
            '# 结果',
            '',
            '| a | b |',
            '| --- | --- |',
            '| 1 | 2 |',
            '',
            '![a](asset://1)',
            '',
            '![b](asset://2)',
            '',
            '![c](asset://3)',
            '',
            '```',
            ...log,
            '```'
        ].join('\n')
        const hints = reportLayoutHints(markdown)
        expect(hints).toContain('Start with one paragraph')
        expect(hints).toContain('make a gallery')
        expect(hints).toContain('details block (four backticks')
    })

    it('does not count a log that is already folded', () => {
        const log = Array.from({ length: 25 }, (_, i) => `line ${i}`)
        const markdown = ['结论一句话。', '', '````details 日志', '```', ...log, '```', '````'].join('\n')
        expect(reportLayoutHints(markdown)).toBe('')
    })
})
