import { describe, expect, it } from 'vitest'
import { calculate } from './arithmetic'
import { arithmeticReply, explainSource, present } from './dialogue'

describe('on-device calculations', () => {
    it.each([
        ['十七加二十五等于多少？直说答案。', '42。'],
        ['请帮我算一下，三千零六减去十五是几？', '2991。'],
        ['负八乘以五等于几？', '-40。'],
        ['十二除以五', '2.4。'],
        ['0 ÷ 0', '除数不能为零。'],
        ['七乘八等于多少？只说答案。', '56。'],
        ['690 + 81 =', '771。']
    ])('handles %s', (words, expected) => expect(calculate(words)?.text).toBe(expected))

    it('uses only a previous calculated value and can show its source', () => {
        const first = arithmeticReply('十七加二十五')
        const second = arithmeticReply('把刚才的答案减去十二', first)
        expect(second?.answer.text).toBe('30。')
        expect(explainSource('你怎么知道的？', second)?.answer.text).toContain('42 − 12')
        expect(arithmeticReply('再加三', present('你猜', { text: '18。' }))).toBeUndefined()
        expect(arithmeticReply('再加三', arithmeticReply('1 ÷ 0'))).toBeUndefined()
    })

    it('does not evaluate expressions inside work instructions or ambiguous speech', () => {
        for (const words of ['创建任务：17 + 25', '员工有 9 + 6 人', '17 + 25，先别动', '10 + 5 * 2',
            '二百五加三', '九减五，不对，改成九加五', '1+2; alert(3)', '100000000000 * 10000000000']) {
            expect(calculate(words), words).toBeUndefined()
        }
    })
})
