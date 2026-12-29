/** The script of the share page (hub reportToc.ts) on a page, and the line that asks for the long-text look in the app. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REPORT_JS } from '../../../../hub/src/web/routes/reportTheme'
import { ReportBody } from './Report'

const page = (body: string) => { document.body.innerHTML = `<div class="layout"><main class="doc">${body}</main></div>`; new Function(REPORT_JS)() }
const rows = () => [...document.querySelectorAll('nav.toc li')].map((li) => { const a = li.querySelector('a')!; return `${li.className} ${a.getAttribute('href')} ${a.textContent}` })
const plain = (n: number) => Array.from({ length: n }, (_, i) => `<h2>第${i + 1}节</h2><p>文</p>`).join('')

beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }))
    Element.prototype.scrollIntoView = () => {}
    window.scrollTo = () => {}
    localStorage.clear()
    history.replaceState(null, '', '/share/r/x')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ''; document.documentElement.className = '' })

describe('the contents of a shared report', () => {
    it('has three levels; ## keeps its old link, a number or the words make the others', () => {
        page('<h2>甲</h2><h3>3.1 说中烦恼</h3><h4>细节</h4><h3>3.1 说中烦恼</h3><h2>乙</h2><h4>跳了一级</h4><h2>丙</h2><div class="card"><h3>卡片里的</h3></div><h5>更深</h5>')
        expect(rows().map((r) => r.replace(/#h\w+/, '#h'))).toEqual(['l1 #s1 甲', 'l2 #3.1 3.1 说中烦恼', 'l3 #h 细节', 'l2 #3.1-2 3.1 说中烦恼', 'l1 #s2 乙', 'l3 #h 跳了一级', 'l1 #s3 丙'])
    })

    it('stays away below three ##, however many ### there are', () => {
        page('<h2>甲</h2><h3>一</h3><h3>二</h3><h2>乙</h2><h3>三</h3>')
        expect(document.querySelector('nav.toc,.secbar,.skip')).toBeNull()
    })

    it('shows a title with HTML in it as words', () => {
        page(`<h2>&lt;img src=x onerror=alert(1)&gt; &amp; "引号"</h2>${plain(2)}`)
        expect(document.querySelector('nav.toc img')).toBeNull()
        expect(document.querySelector('nav.toc a')!.textContent).toBe('<img src=x onerror=alert(1)> & "引号"')
    })

    it('counts the notes of a part at its entry', () => {
        localStorage.setItem('matemind-report-notes:/share/r/x', JSON.stringify({ comments: [{ id: 'a', cid: 'b2', text: '改一下', ts: 1 }] }))
        page(plain(3))
        expect([...document.querySelectorAll('nav.toc .cnt')].map((x) => x.parentNode!.textContent)).toEqual(['第1节1'])
    })

    it('sends the app the ## only, as before, and draws no contents of its own there', () => {
        history.replaceState(null, '', '/share/r/x?embed=1')
        const sent = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
        page(`${plain(3)}<h3>小节</h3>`)
        const msg = sent.mock.calls.map((c) => c[0] as { type: string; items?: { id: string; title: string }[] }).find((m) => m.type === 'matemind-report-toc')!
        expect(Object.keys(msg)).toEqual(['type', 'items'])
        expect(msg.items!.map((i) => `${i.id} ${i.title}`)).toEqual(['s1 第1节', 's2 第2节', 's3 第3节'])
        expect(document.querySelector('nav.toc,.secbar')).toBeNull()
        sent.mockRestore()
    })
})

it('the app does not show the line that asks for the long-text look', () => {
    const { container } = render(<ReportBody markdown={'# 手册\n\n[//]: # (matemind:long)\n\n正文。\n\n## 一\n\n文'} />)
    expect(container.textContent).toBe('正文。一文')
})
