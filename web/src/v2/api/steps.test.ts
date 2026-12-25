import { describe, expect, it } from 'vitest'
import { liveSteps, spent, stepWords, stepsShown, workLine, type Work } from './steps'

const s = (tool: string, about: string | null = null, done = true) => ({ at: 1, tool, about, done })
const w = (steps: Work['steps'], until: number | null = 41_000): Work => ({ since: 0, until, steps })

describe('what an employee did', () => {
    it('in words, while it runs and after', () => {
        expect([s('WebSearch', 'Mac 评价', false), s('WebSearch', 'Mac 评价'), s('WebFetch', 'techradar.com', false), s('Read'), s('mcp__matemind__line_open', '查资料'), s('think'), s('SomeNew')].map(stepWords))
            .toEqual(['在搜「Mac 评价」', '搜了「Mac 评价」', '在看 techradar.com', '看了文件', '派了分身：查资料', '想了一会', '用了一个工具'])
        expect(stepWords(s('WebSearch', 'a $& b'))).toBe('搜了「a $& b」')
    })
    it('while it works the last line is what goes on now', () => {
        const of = (...l: Work['steps']) => liveSteps(w(l, null)).map(stepWords)
        expect(of()).toEqual(['在想'])
        expect(of(s('think'))).toEqual(['在想'])
        expect(of(s('think'), s('WebSearch', 'a'))).toEqual(['想了一会', '搜了「a」', '在想'])
        expect(of(s('WebSearch', 'a'), s('WebSearch', 'b', false))).toEqual(['搜了「a」', '在搜「b」'])
    })
    it('one line for all of it; the answer itself is no step', () => {
        const all = w([s('think'), s('WebSearch', 'a'), s('WebSearch', 'b'), s('WebFetch', 'x.com'), s('Bash', 'ls'), s('say', '答案')])
        expect(workLine(all)).toBe('搜了 2 次，看了 1 份，做了 1 步，用时 41 秒')
        expect(stepsShown(all).at(-1)!.tool).toBe('Bash')
        expect(workLine(w([s('say', '好')]))).toBe('用时 41 秒')
        expect(workLine({ ...w([s('say', '好')]), model: 'gpt-6.2-sol' })).toBe('用时 41 秒，GPT-6.2 Sol')
        expect(workLine({ ...w([s('say', '好')]), model: 'gemini-4-neon-low' })).toBe('用时 41 秒，Gemini 4 Neon（低）')
        expect([spent(59_400), spent(60_000), spent(125_000)]).toEqual(['59 秒', '1 分', '2 分 5 秒'])
    })
})
