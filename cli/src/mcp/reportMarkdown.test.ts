import { describe, expect, it } from 'vitest'

import { localMediaLinks, replaceMarkdownSection } from './reportMarkdown'

const doc = '结论。\n\n## 1. 背景\n\n旧背景\n\n## 2. 验证\n\n旧验证\n\n## 3. 风险\n\n旧风险'

describe('replaceMarkdownSection', () => {
    it('replaces one part and keeps its heading', () => {
        expect(replaceMarkdownSection(doc, '2. 验证', '新验证')).toBe('结论。\n\n## 1. 背景\n\n旧背景\n\n## 2. 验证\n\n新验证\n\n## 3. 风险\n\n旧风险')
    })
    it('takes a new heading and works on the last part', () => {
        expect(replaceMarkdownSection(doc, '3', '## 3. 风险和下一步\n\n新风险')).toBe('结论。\n\n## 1. 背景\n\n旧背景\n\n## 2. 验证\n\n旧验证\n\n## 3. 风险和下一步\n\n新风险')
    })
    it('prefers the exact heading and skips code fences', () => {
        const md = '## 结论前提\n\n甲\n\n```md\n## 结论\n```\n\n## 结论\n\n乙'
        expect(replaceMarkdownSection(md, '结论', '丙')).toBe('## 结论前提\n\n甲\n\n```md\n## 结论\n```\n\n## 结论\n\n丙')
        expect(() => replaceMarkdownSection(md, '##', 'x')).toThrow('section is empty')
    })

    it('names the parts when the part is missing', () => {
        expect(() => replaceMarkdownSection(doc, '9. 没有', 'x')).toThrow('Parts: 1. 背景 | 2. 验证 | 3. 风险')
    })
})

describe('localMediaLinks', () => {
    it('finds local files, not share or asset links', () => {
        const md = '![a](/tmp/a.png) ![b](file:///tmp/b.mp4) ![c](~/c.png) ![d](asset://x) ![e](/share/r/t/assets/1) ![f](https://x/y.png)'
        expect(localMediaLinks(md).map((m) => m.path)).toEqual(['/tmp/a.png', 'file:///tmp/b.mp4', '~/c.png'])
    })
})
