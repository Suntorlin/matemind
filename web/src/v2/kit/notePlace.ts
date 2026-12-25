import type { Note, NoteKind, Place } from './noteStore'

/** What takes a note as a whole. The nearest one around the pointer counts, with the exceptions in blockOf. */
const BLOCKS = '.m-asked, .m-asset, .m-diagram, .m-table, tbody tr, pre, blockquote, .m-stats > div, li, h2, h3, p, summary'
const bare = (t: string) => t.replace(/\s+/g, '')
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim()
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)

export function blockOf(from: Node | null, root: HTMLElement): HTMLElement | null {
    const at = from instanceof Element ? from : from?.parentElement, el = at?.closest<HTMLElement>(BLOCKS)
    if (!el || !root.contains(el)) return null
    if (el.matches('.m-asset')) return el
    // A question and a callout are one thing. A paragraph of a list item is the item. Pictures side by side share a paragraph without words.
    const outer = el.closest<HTMLElement>('.m-asked') ?? el.closest<HTMLElement>('blockquote') ?? (el.matches('p') ? el.closest<HTMLElement>('li') : null)
    if (outer && root.contains(outer)) return outer
    return el.matches('p') && !textOf(el) ? el.querySelector<HTMLElement>('.m-asset') : el
}

/** The words of a block without those of its pictures: a caption comes later than the text. */
function textOf(el: HTMLElement): string {
    if (!el.querySelector('.m-asset')) return el.textContent ?? ''
    const c = el.cloneNode(true) as HTMLElement
    c.querySelectorAll('.m-asset').forEach((x) => x.remove())
    return c.textContent ?? ''
}
const questionOf = (el: HTMLElement) => el.querySelector('p')?.textContent ?? ''
export const sigOf = (el: HTMLElement) => (el.matches('.m-asset') ? (el.dataset.src ?? '').slice(-80) : bare(el.matches('.m-diagram') ? el.dataset.src ?? '' : el.matches('.m-asked') ? questionOf(el) : textOf(el)).slice(0, 80))
export const questionSig = (question: string) => bare(question).slice(0, 80)

function kindOf(el: HTMLElement): NoteKind {
    // i18n: raw below
    if (el.matches('.m-asked')) return '问题'
    if (el.matches('.m-asset')) return '图'
    if (el.matches('.m-diagram')) return '流程图'
    if (el.matches('.m-table')) return '表格'
    if (el.matches('tr')) return '表格行'
    if (el.matches('pre')) return '代码'
    if (el.matches('blockquote')) return el.dataset.tone ? '提示框' : '引用'
    if (el.matches('.m-stats > div')) return '数字'
    if (el.matches('li')) return '列表项'
    if (el.matches('h2, h3')) return '标题'
    return el.matches('summary') ? '折叠栏' : '段落'
}
function labelOf(el: HTMLElement): string {
    const cells = el.matches('tr') ? [...(el as HTMLTableRowElement).cells] : el.matches('.m-table') ? [...el.querySelectorAll('thead th')] : null
    if (cells) return cut(cells.map((c) => oneLine(c.textContent ?? '')).filter(Boolean).join(' | '), 60)
    if (el.matches('.m-asset')) return cut(oneLine(el.dataset.alt ?? ''), 60) || '没有说明'
    if (el.matches('.m-stats > div')) return cut(oneLine(`${el.querySelector('dd')?.textContent ?? ''} ${el.querySelector('dt')?.textContent ?? ''}`), 60)
    return cut(oneLine(el.matches('.m-asked') ? questionOf(el) : el.matches('.m-diagram') ? el.dataset.src ?? '' : textOf(el)), 60)
}

type Entry = { el: HTMLElement; sig: string; sec: string }
const secOf = (el: HTMLElement) => el.closest<HTMLElement>('.m-sec')
export const blocksIn = (root: HTMLElement): Entry[] => [...root.querySelectorAll<HTMLElement>(BLOCKS)].filter((el) => blockOf(el, root) === el).map((el) => ({ el, sig: sigOf(el), sec: secOf(el)?.id ?? '' }))
const same = (list: Entry[], sig: string, sec: string) => list.filter((x) => x.sig === sig && x.sec === sec)
const foldsOf = (el: HTMLElement, root: HTMLElement) => {
    const out: string[] = []
    // The bar of a fold is not inside it.
    for (let d = (el.matches('summary') ? el.parentElement?.parentElement : el)?.closest('details'); d && root.contains(d); d = d.parentElement?.closest('details')) out.unshift(bare(d.querySelector('summary')?.textContent ?? ''))
    return out
}

export function placeOf(el: HTMLElement, root: HTMLElement): Place {
    const list = blocksIn(root), sec = secOf(el), sig = sigOf(el), folds = foldsOf(el, root)
    return { kind: kindOf(el), sec: sec?.id ?? '', where: oneLine(sec?.querySelector('h2')?.textContent ?? '') || '开头', sig, nth: Math.max(0, same(list, sig, sec?.id ?? '').findIndex((x) => x.el === el)), label: labelOf(el), pos: list.findIndex((x) => x.el === el), ...(folds.length ? { folds } : {}) }
}

/** The block of a note, also in a report that changed a little. closed: it is in a fold that is shut, and el is the bar of that fold. */
export function findBlock(n: Note, list: Entry[], root: HTMLElement): { el: HTMLElement; closed?: HTMLDetailsElement } | null {
    const here = same(list, n.sig, n.sec), hit = here[n.nth] ?? here[0] ?? list.find((x) => x.sig === n.sig)
    if (hit) return hit
    let box: HTMLElement = root
    for (const f of n.folds ?? []) {
        const d = [...box.querySelectorAll('details')].find((x) => bare(x.querySelector('summary')?.textContent ?? '') === f)
        if (!d) break
        if (!d.open || !d.querySelector('summary ~ *')) return { el: d.querySelector('summary')!, closed: d }
        box = d
    }
    const words = n.quote ? bare(n.quote.replace(/…$/, '')) : ''
    return (words && list.find((x) => bare(x.el.textContent ?? '').includes(words))) || null
}

/** Finds the words of a note again, from its block on: a quote may run over several blocks. */
export function quoteRange(n: Note, el: HTMLElement, root: HTMLElement): Range | null {
    const want = bare((n.quote ?? '').replace(/…$/, ''))
    if (!want) return null
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), spots: [Text, number][] = [], inside = bare(el.textContent ?? '').length
    let text = ''
    for (let t = walk.nextNode() as Text | null; t && text.length < inside + want.length; t = walk.nextNode() as Text | null) {
        if (!text && !el.contains(t)) continue
        for (let i = 0; i < t.data.length; i++) if (!/\s/.test(t.data[i]!)) { text += t.data[i]; spots.push([t, i]) }
    }
    let at = -1
    for (let i = text.indexOf(want); i >= 0; i = text.indexOf(want, i + 1)) if (at < 0 || Math.abs(i - (n.from ?? 0)) < Math.abs(at - (n.from ?? 0))) at = i
    if (at < 0) return null
    const r = document.createRange(), a = spots[at]!, b = spots[at + want.length - 1]!
    r.setStart(...a); r.setEnd(b[0], b[1] + 1)
    return r
}

/** What the user has selected in the report, cut to the report. */
export function selected(root: HTMLElement): { el: HTMLElement; range: Range; quote: string; from: number } | null {
    const s = window.getSelection()
    if (!s || s.isCollapsed || !s.rangeCount) return null
    const r = s.getRangeAt(0).cloneRange(), a = root.contains(r.startContainer), b = root.contains(r.endContainer)
    if (!a && !b) return null
    if (!a) r.setStart(root, 0)
    if (!b) r.setEnd(root, root.childNodes.length)
    const words = oneLine(a && b ? s.toString() : r.toString()), el = blockOf(r.startContainer, root) ?? blocksIn(root).find((x) => r.intersectsNode(x.el))?.el
    if (!words || !el) return null
    const before = document.createRange()
    before.selectNodeContents(el)
    if (el.contains(r.startContainer)) before.setEnd(r.startContainer, r.startOffset); else before.collapse(true)
    return { el, range: r, quote: cut(words, 300), from: bare(before.toString()).length }
}
