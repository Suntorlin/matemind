import { describe, expect, it } from 'vitest'
import { buildAiToneRules, checkAiTone, formatAiToneNotice, renderAiToneGuide } from './aiTone'

describe('checkAiTone', () => {
    it('passes plain technical writing', () => {
        const text = [
            '# 结论',
            'CI 挂在 test_packages，和这次改动无关：main 上同一提交也挂了。',
            '修复后单测 12 个全过，PR #4711 已推送。'
        ].join('\n')

        expect(checkAiTone(text)).toEqual([])
    })

    it('flags stock phrases, flip sentences and staged openings', () => {
        const text = [
            '本文将从成本、速度、质量三个维度展开。',
            '值得注意的是，问题不是模型太弱，而是提示词太长。',
            '这才是工程化的真正价值。'
        ].join('\n')

        const labels = checkAiTone(text).map((hit) => hit.label)

        expect(labels).toContain('"本文将从"：删掉或换成具体内容')
        expect(labels).toContain('"值得注意的是"：删掉或换成具体内容')
        expect(labels.some((label) => label.startsWith('"不是 A，而是 B"'))).toBe(true)
        expect(labels.some((label) => label.startsWith('报幕式开场'))).toBe(true)
        expect(labels.some((label) => label.startsWith('段尾金句'))).toBe(true)
    })

    it('flags a filler phrase only from its third use', () => {
        expect(checkAiTone('说实话，A。说实话，B。')).toEqual([])

        const hits = checkAiTone('说实话，A。说实话，B。说实话，C。')

        expect(hits).toHaveLength(1)
        expect(hits[0]!.label).toBe('"说实话"出现 3 次：最多留两次')
        expect(hits[0]!.count).toBe(3)
    })

    it('skips code, quoted bad examples and HTML markup', () => {
        const text = [
            '```',
            'const note = "值得注意的是"',
            '```',
            '行内代码 `综上所述` 不算。',
            '- ❌ 综上所述，这是降维打击。',
            '<script>const s = "至关重要"</script><p class="至关重要">页面正文。</p>'
        ].join('\n')

        expect(checkAiTone(text)).toEqual([])
    })

    it('catches English filler', () => {
        const labels = checkAiTone("It's worth noting that we delve into the logs.").map((hit) => hit.label)

        expect(labels).toHaveLength(2)
    })
})

describe('formatAiToneNotice', () => {
    it('is empty for clean text', () => {
        expect(formatAiToneNotice([])).toBe('')
    })

    it('lists the hits with an excerpt and names the report to update', () => {
        const notice = formatAiToneNotice(checkAiTone('总之，综上所述，这个方案可行。'), 'rep_1')

        expect(notice).toContain('AI 腔检查：正文有 1 处 AI 腔')
        expect(notice).toContain('report_update（report_id rep_1）')
        expect(notice).toContain('"综上所述"：删掉或换成具体内容（总之，综上所述，这个方案可行。）')
    })

    it('caps the list at ten hits', () => {
        const text = ['众所周知', '不言而喻', '毋庸置疑', '不可否认', '显而易见', '不难看出', '值得注意的是', '值得一提的是', '综上所述', '总而言之', '归根结底', '至关重要'].join('。')

        const notice = formatAiToneNotice(checkAiTone(text))

        expect(notice).toContain('正文有 12 处')
        expect(notice).toContain('另有 2 处')
    })
})

describe('the guide and the rules', () => {
    it('keeps the always-on rules short', () => {
        expect(buildAiToneRules('/Users/me/.matemind/writing/ai-tone-guide.md').length).toBeLessThan(500)
    })

    it('fills the scan rules into the guide, and its own examples pass the scan', () => {
        const guide = renderAiToneGuide()

        expect(guide).not.toContain('{LITERALS}')
        expect(guide).toContain('众所周知')
        expect(checkAiTone(guide.split('## 自动扫描的规则')[0]!)).toEqual([])
    })
})
