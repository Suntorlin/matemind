import { describe, expect, it } from 'bun:test'
import type { Database } from 'bun:sqlite'

import { Store } from '../../store'
import { leadOf } from './gallery'
import { createPublicReportsRoutes } from './publicReports'
import { REPORT_GUIDE_MD } from './reportGuide'
import { LONG_CSS, takeLongMark } from './reportLong'
import { REPORT_CSS, REPORT_JS } from './reportTheme'
import { TOC_JS } from './reportToc'

const MARK = '[//]: # (matemind:long)'

async function pageOf(markdown: string): Promise<string> {
    const store = new Store(':memory:')
    const report = store.reports.createReport({ namespace: 'default', title: '标题', markdown })
    const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
    const html = await (await createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' }).request(`http://localhost/share/r/${share.token}`)).text()
    ;(store as unknown as { db: Database }).db.close()
    return html
}

describe('the long-text look', () => {
    it('is off unless the text asks for it', async () => {
        const html = await pageOf('# 手册\n\n正文。')
        expect(html).toContain(REPORT_CSS)
        expect(html).not.toContain(LONG_CSS)
    })

    it('goes on with the line, and the line is not on the page', async () => {
        for (const text of [`# 手册\n\n${MARK}\n\n正文。`, `# 手册\n${MARK}\n正文。`, `${MARK}\n\n# 手册\n\n正文。`, `# 手册\r\n\r\n${MARK}\r\n\r\n正文。`]) {
            const html = await pageOf(text)
            expect(html).toContain(LONG_CSS)
            expect(html).not.toContain('matemind:long')
            expect(html).toContain('<p>正文。</p>')
            // The markdown writes the title itself, also when the line stands above it.
            expect(html.match(/<h1/g)?.length).toBe(1)
        }
    })

    it('leaves the line alone in a code example and inside a sentence', async () => {
        const fenced = `# 说明\n\n\`\`\`markdown\n${MARK}\n\`\`\`\n`
        expect(takeLongMark(fenced)).toEqual({ long: false, markdown: fenced })
        expect(takeLongMark(`写一行 \`${MARK}\` 就行。`).long).toBe(false)
        expect(takeLongMark(REPORT_GUIDE_MD).long).toBe(false)
    })

    it('does not take the line for the first paragraph on a gallery card', () => {
        expect(leadOf(`# 手册\n\n${MARK}\n\n从头读到尾的一本手册。`)).toBe('从头读到尾的一本手册。')
        expect(leadOf(`# 手册\n\n${MARK}\n从头读到尾的一本手册。`)).toBe('从头读到尾的一本手册。')
    })
})

describe('the contents of a report', () => {
    it('is valid script and style after the parts are put together', () => {
        expect(() => new Function(REPORT_JS)).not.toThrow()
        expect(REPORT_JS).toContain(TOC_JS)
        // eslint-disable-next-line no-control-regex
        expect(REPORT_CSS + LONG_CSS).toMatch(/^[\x00-\x7F]*$/)
        for (const css of [REPORT_CSS, LONG_CSS]) expect(css.split('{').length).toBe(css.split('}').length)
    })

    it('writes no heading of a report as HTML', () => {
        // mk(tag, attrs, html) sets innerHTML: inside the contents its html is fixed text only.
        const html = [...TOC_JS.matchAll(/mk\('[a-z]+',\{[^}]*\},([^;]*)\)/g)].map((m) => m[1]!)
        expect(html.length).toBeGreaterThan(0)
        for (const part of html) expect(part).toMatch(/^'[^']*'$/)
        expect(TOC_JS).not.toContain('innerHTML')
    })

    it('shows the shadow of the notes drawer only while the drawer is open', () => {
        expect(/#drawer\{[^}]*\}/.exec(REPORT_CSS)![0]).not.toContain('box-shadow')
        expect(/#drawer\.on\{[^}]*\}/.exec(REPORT_CSS)![0]).toContain('box-shadow')
    })
})
