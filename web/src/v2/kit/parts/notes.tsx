import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useReport } from '../../api/hooks'
import { useAutoGrow } from '../autoGrow'
import { Button, IconButton, TextButton } from '../Controls'
import { IconDown, IconPlus, IconSay, IconUp, IconX } from '../Icons'
import { blockOf, blocksIn, findBlock, placeOf, questionSig, quoteRange, selected } from '../notePlace'
import { t } from '@/i18n/runtime'
import { addNote, dropEmpty, dropNotes, onAll, useNotes, writeNote, type Note, type NoteKind, type NoteOf, type NoteSet, type Place } from '../noteStore'
import { toast } from '../Overlays'

const THIS: Partial<Record<NoteKind, string>> = { 标题: '这个标题', 列表项: '这一条', 表格: '这个表格', 表格行: '这一行', 图: '这张图', 流程图: '这张图', 代码: '这段代码', 数字: '这个数', 折叠栏: '这一栏', 问题: '这个问题' }
const onAsk = (n: { kind: NoteKind }) => n.kind === '问题' // i18n: raw
const QUOTE: NoteKind = '引文', ALL: NoteKind = '整份报告', ASK: NoteKind = '问题' // i18n: raw
const thisOne = (k: NoteKind) => `批注${THIS[k] ?? '这一段'}`

// The last thing that touched the page: a finger has no hover, and its keyboard must not come up by itself.
let finger = false
if (typeof window !== 'undefined') window.addEventListener('pointerdown', (e) => { finger = e.pointerType === 'touch' }, true)

/* ---------------------------------------------------- 「点一条跳到原文」 */
type Want = { report: string; note: string; at: number }
let want: Want | null = null
const seekers = new Set<(w: Want) => boolean>()
const tryWant = () => { if (want && Date.now() - want.at < 10_000 && [...seekers].some((f) => f(want!))) want = null }
/** Goes to a note. Its report may be on another page: then onOpen brings it, and the note is found when it is there. */
function goToNote(s: NoteSet, n: Note, onOpen?: (s: NoteSet) => void) { want = { report: s.id, note: n.id, at: Date.now() }; tryWant(); if (want) onOpen?.(s) }
function useSeeker(seek: (w: Want) => boolean) {
    const now = useRef(seek)
    now.current = seek
    useEffect(() => {
        const f = (w: Want) => now.current(w), t = setTimeout(tryWant, 80)
        seekers.add(f)
        return () => { clearTimeout(t); seekers.delete(f) }
    }, [])
}

/* ------------------------------------------------------------- the card */
type Open = { ids: string[]; focus: string; quiet?: boolean }

/** The notes that are open, each in its own box. What is typed is kept at once, so there is nothing to save. */
function Card(props: { report: NoteOf; name: string; open: Open; flow?: boolean; style?: CSSProperties; box?: (el: HTMLFormElement | null) => void; onOpen: (o: Open) => void; onClose: () => void }) {
    const { open, report } = props, list = useNotes(report.id).filter((n) => open.ids.includes(n.id)), form = useRef<HTMLFormElement>(null), last = list.at(-1)
    // What stood there when the card opened. A note whose words were all taken out is deleted on closing; it can come back.
    const first = useRef(new Map(list.map((n) => [n.id, n.text])))
    const close = useRef(props.onClose)
    close.current = () => {
        const cut = list.filter((n) => !n.text.trim() && first.current.get(n.id)?.trim())
        for (const n of cut) writeNote(report.id, n.id, first.current.get(n.id)!)
        if (cut.length) toast('批注删了', { label: '撤回', run: dropNotes([{ id: report.id, notes: cut }]) })
        props.onClose()
    }
    useEffect(() => {
        const before = document.activeElement as HTMLElement | null
        const out = (e: Event) => { if (!form.current?.contains(e.target as Node)) close.current() }
        document.addEventListener('pointerdown', out, true)
        return () => { document.removeEventListener('pointerdown', out, true); if (document.activeElement === document.body && before?.isConnected) before.focus({ preventScroll: true }) }
    }, [])
    useLayoutEffect(() => {
        if (open.quiet) return
        const el = form.current?.querySelector<HTMLTextAreaElement>(`[data-note="${open.focus}"]`)
        el?.focus({ preventScroll: true }); el?.setSelectionRange(el.value.length, el.value.length)
    }, [open.focus, open.quiet])
    const remove = (n: Note) => {
        if (!n.text.trim() && first.current.get(n.id)?.trim()) return close.current()
        const back = dropNotes([{ id: report.id, notes: [n] }])
        if (n.text.trim()) toast('批注删了', { label: '撤回', run: back })
        if (list.length < 2) close.current()
    }
    const more = () => { if (last) props.onOpen({ ids: [...open.ids, ''], focus: '', quiet: false }) }
    return (
        <form ref={(el) => { form.current = el; props.box?.(el) }} className={`m-notes__card${props.flow ? ' m-notes__card--flow' : ''}`} style={props.style} role="group" aria-label="批注" onSubmit={(e) => { e.preventDefault(); close.current() }}
            onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current() } }}>
            {list.map((n) => <One key={n.id} note={n} onText={(t) => writeNote(report.id, n.id, t)} onDone={() => close.current()} onRemove={() => remove(n)} />)}
            <div className="m-notes__foot">{last?.text.trim() ? <TextButton onClick={more}>再写一条</TextButton> : null}<Button small submit>好</Button></div>
        </form>
    )
}

function One(props: { note: Note; onText: (t: string) => void; onDone: () => void; onRemove: () => void }) {
    const { note } = props, area = useRef<HTMLTextAreaElement>(null)
    useAutoGrow(area, note.text)
    return (
        <div className="m-notes__one">
            {note.quote ? <p className="m-note m-clamp2" title={note.quote}>「{note.quote}」</p> : null}
            <div className="m-notes__box">
                <textarea ref={area} rows={1} data-note={note.id} value={note.text} aria-label={note.quote ? `批注「${note.quote.slice(0, 20)}」` : '写批注'} placeholder="写意见，或者要改成什么" onChange={(e) => props.onText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); props.onDone() } }} />
                <IconButton label="删掉这条批注" onClick={props.onRemove}><IconX /></IconButton>
            </div>
        </div>
    )
}

/** One open card for a report. start opens a new note there; show opens notes that are written. */
function useCard(report: NoteOf | null, name: string) {
    const [open, setOpen] = useState<Open | null>(null), id = report?.id ?? ''
    useEffect(() => () => { if (id) dropEmpty(id) }, [id])
    const start = (at: Place, among: string[] = []) => { if (!report) return; dropEmpty(id); const n = addNote(report, name, at); setOpen({ ids: [...among, n.id], focus: n.id }) }
    const show = (ids: string[], focus = ids.at(-1) ?? '', quiet?: boolean) => { dropEmpty(id); setOpen({ ids, focus, quiet }) }
    const close = () => { setOpen(null); dropEmpty(id) }
    const card = (at: (() => Place) | undefined, more: { flow?: boolean; style?: CSSProperties; box?: (el: HTMLFormElement | null) => void } = {}) => (open && report ? (
        <Card report={report} name={name} open={open} onClose={close} onOpen={(o) => { if (at) start(at(), o.ids.filter(Boolean)) }} {...more} />
    ) : null)
    return { open, start, show, close, card }
}

/* ----------------------------------------------------- notes in the text */
type Rect = { top: number; left: number; width: number; height: number }
type Mark = { side: Rect | null; at: number; ids: string[] }
const GAP = 8, SIZE = 28, STEP = 32
/** Things that can stand side by side: the line of their note stands at their own left edge. */
const BESIDE = '.m-asset, .m-stats > div, .m-split > div, .m-cards > div'

/** How much 字号 enlarges this element. What the browser measures is the window; what is placed inside the page is before the zoom. */
export const zoomOf = (el: HTMLElement) => (el.offsetWidth && el.getBoundingClientRect().width / el.offsetWidth) || 1

/** The middle of the first line of a block, so 「+」 stands next to its words. */
function firstLine(el: HTMLElement, zoom: number): number {
    if (el.matches('.m-asset, .m-diagram')) return el.getBoundingClientRect().top + SIZE * zoom / 2
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.nodeValue?.trim()) continue
        const r = document.createRange()
        r.selectNodeContents(t)
        const b = r.getClientRects?.()[0]
        if (b?.height) return b.top + b.height / 2
    }
    return el.getBoundingClientRect().top + SIZE * zoom / 2
}

/**
 * The text of a report that takes notes. Mouse: 「+」 on the right of the block under the pointer, or select words and 「批注」.
 * Finger: tap a block, hold a picture, or select words; the button comes at the bottom. The report's own elements are never
 * changed: marks lie over it, and the words of a quote are tinted with the browser's highlights.
 */
export function Notable(props: { report: NoteOf; name: string; children: ReactNode }) {
    const { report } = props, notes = useNotes(report.id), wrap = useRef<HTMLDivElement>(null), text = useRef<HTMLDivElement>(null), form = useRef<HTMLFormElement | null>(null)
    const { open, start, show, card } = useCard(report, props.name)
    const [marks, setMarks] = useState<Mark[]>([]), [at, setAt] = useState<{ top: number; left: number; of?: string }>({ top: 0, left: 0 })
    /** The block under the pointer, or the one that was tapped. */
    const [on, setOn] = useState<(Rect & { el: HTMLElement; kind: NoteKind; at: number; tap: boolean }) | null>(null)
    const [sel, setSel] = useState<{ place: Place; top: number; left: number; touch: boolean } | null>(null)
    const index = useRef<ReturnType<typeof blocksIn> | null>(null), spots = useRef(new Map<string, { el: HTMLElement; range: Range | null }>())
    const list = () => (index.current ??= blocksIn(text.current!))

    const rectOf = (el: HTMLElement): Rect => {
        const w = wrap.current!.getBoundingClientRect(), t = text.current!.getBoundingClientRect(), r = el.getBoundingClientRect(), left = Math.max(r.left, t.left), z = zoomOf(wrap.current!)
        return { top: (r.top - w.top) / z, left: (left - w.left) / z, width: (Math.min(r.right, t.right) - left) / z, height: r.height / z }
    }
    /** What of the page is in sight, from the top of this box. The bar of the page covers its first part. */
    const sight = () => {
        const w = wrap.current!.getBoundingClientRect(), page = wrap.current!.closest<HTMLElement>('.m-work__main'), s = page?.getBoundingClientRect(), z = zoomOf(wrap.current!)
        return { top: ((s?.top ?? 0) - w.top) / z + (page?.querySelector<HTMLElement>('.m-work__head')?.offsetHeight ?? 0), bottom: ((s?.bottom ?? innerHeight) - w.top) / z }
    }
    const lineAt = (el: HTMLElement) => { const z = zoomOf(wrap.current!); return (firstLine(el, z) - wrap.current!.getBoundingClientRect().top) / z - SIZE / 2 }

    const measure = useCallback(() => {
        const root = text.current
        if (!root || !wrap.current) return
        const by = new Map<HTMLElement, Note[]>(), ranges: Range[] = []
        spots.current.clear()
        for (const n of notes) {
            const hit = onAll(n) ? null : findBlock(n, list(), root)
            if (!hit) continue
            const range = n.quote && !hit.closed ? quoteRange(n, hit.el, root) : null
            if (range) ranges.push(range)
            spots.current.set(n.id, { el: hit.el, range })
            by.set(hit.el, [...(by.get(hit.el) ?? []), n])
        }
        if (typeof Highlight !== 'undefined' && CSS.highlights) { if (ranges.length) CSS.highlights.set('m-note', new Highlight(...ranges)); else CSS.highlights.delete('m-note') }
        const next = [...by].map(([el, ns]): Mark => {
            const r = rectOf(el), own = el.closest<HTMLElement>(BESIDE)
            return { at: lineAt(el), ids: ns.filter((n) => n.text.trim()).map((n) => n.id), side: ns.every((n) => spots.current.get(n.id)?.range) ? null : { ...r, left: own && root.contains(own) ? rectOf(own).left - GAP : -12 } }
        }).filter((m) => m.ids.length).sort((a, b) => a.at - b.at)
        // Pictures side by side have their marks one under the other.
        next.forEach((m, i) => { if (i) m.at = Math.max(m.at, next[i - 1]!.at + STEP) })
        setMarks((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next))
    }, [notes]) // eslint-disable-line react-hooks/exhaustive-deps
    useLayoutEffect(measure, [measure])
    const again = useRef(measure)
    again.current = measure
    useEffect(() => {
        const root = text.current!
        let frame = 0
        const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => again.current()) }
        const seen = new MutationObserver(() => { index.current = null; setOn((o) => (o?.el.isConnected ? o : null)); soon() })
        seen.observe(root, { childList: true, subtree: true })
        const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon)
        size?.observe(root)
        return () => { cancelAnimationFrame(frame); seen.disconnect(); size?.disconnect(); if (typeof CSS !== 'undefined') CSS.highlights?.delete('m-note') }
    }, [])

    // The card stands under its words. A tall block (a table, a picture) would push it off the screen, so there it stays in sight.
    const first = open?.ids[0]
    useLayoutEffect(() => {
        const spot = first ? spots.current.get(first) : undefined, box = form.current
        if (!spot || !box) return
        const w = wrap.current!.getBoundingClientRect(), r = rectOf(spot.el), q = spot.range?.getClientRects?.(), end = q?.length ? q[q.length - 1]! : null, see = sight(), z = zoomOf(wrap.current!)
        const under = (end ? (end.bottom - w.top) / z : r.top + r.height) + GAP, low = see.bottom - box.offsetHeight - 16
        const top = !end && r.height > 240 && under > low ? Math.max(low, see.top, r.top + 40) : under
        const left = Math.max(0, Math.min(end ? (end.left - w.left) / z : r.left, text.current!.offsetWidth - box.offsetWidth))
        setAt((was) => (was.of === first && Math.abs(was.top - top) < 1 && Math.abs(was.left - left) < 1 ? was : { top, left, of: first }))
    }, [first, marks, open?.ids.length]) // eslint-disable-line react-hooks/exhaustive-deps
    // Once it stands there, the page moves just enough to show all of it.
    const brought = useRef<string | undefined>(undefined)
    const bring = () => {
        const page = wrap.current?.closest('.m-work__main'), box = form.current
        if (!page || !box) return
        const see = sight(), low = box.offsetTop + box.offsetHeight + 16 - see.bottom, high = box.offsetTop - GAP - see.top
        if (low > 0) page.scrollTop += low; else if (high < 0) page.scrollTop += high
    }
    useLayoutEffect(() => {
        if (!first) brought.current = undefined
        else if (at.of === first && brought.current !== first) { brought.current = first; bring() }
    }, [first, at]) // eslint-disable-line react-hooks/exhaustive-deps
    // The first letter brings the line 「1 条批注」 at the bottom, and the page gets lower by it.
    useEffect(() => {
        const page = wrap.current?.closest('.m-work__main')
        if (!first || !page || typeof ResizeObserver === 'undefined') return
        const o = new ResizeObserver(() => bring())
        o.observe(page)
        return () => o.disconnect()
    }, [first])

    /* ---- pointing at a block */
    const point = (el: HTMLElement | null, tap: boolean) => {
        if (!el) return
        const r = rectOf(el), see = sight()
        // The top of a tall block may be out of sight: 「+」 stays next to what is seen of it.
        let y = Math.min(Math.max(lineAt(el), see.top + GAP), Math.max(lineAt(el), r.top + r.height - SIZE))
        for (const m of marks) if (Math.abs(m.at - y) < STEP) y = m.at + STEP
        setOn((o) => (o?.el === el && o.at === y && o.tap === tap ? o : { ...r, el, kind: placeOf(el, text.current!).kind, at: y, tap }))
    }
    const move = (e: PointerEvent) => {
        if (e.pointerType === 'touch' || e.buttons || open) return
        const t = e.target as HTMLElement
        // On the empty right side the line next to the pointer counts.
        const from = t === wrap.current ? document.elementFromPoint(text.current!.getBoundingClientRect().right - 4, e.clientY) : t
        if (text.current!.contains(from)) point(blockOf(from, text.current!), false)
    }
    // A finger that stays on a picture. The click that follows must not open the picture.
    const hold = useRef<{ timer?: ReturnType<typeof setTimeout>; x: number; y: number; held: boolean }>({ x: 0, y: 0, held: false })
    const release = () => clearTimeout(hold.current.timer)
    const down = (e: PointerEvent) => {
        release(); hold.current = { x: e.clientX, y: e.clientY, held: false }
        const pic = e.pointerType === 'touch' ? (e.target as HTMLElement).closest<HTMLElement>('.m-asset') : null
        if (pic && text.current!.contains(pic)) hold.current.timer = setTimeout(() => { hold.current.held = true; point(pic, true) }, 500)
    }
    const drift = (e: PointerEvent) => { if (Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 10) release() }
    const click = (e: MouseEvent) => {
        const t = e.target as HTMLElement
        if (hold.current.held) { hold.current.held = false; e.preventDefault(); e.stopPropagation(); return }
        if (sel || open || !window.getSelection()?.isCollapsed || t.closest('a, button, summary, video, audio, input, textarea')) return
        const hit = notes.find((n) => [...(spots.current.get(n.id)?.range?.getClientRects?.() ?? [])].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom))
        const el = hit ? spots.current.get(hit.id)!.el : finger ? blockOf(t, text.current!) : null
        if (!el) return
        const here = notes.filter((n) => spots.current.get(n.id)?.el === el).map((n) => n.id)
        if (here.length) { setOn(null); show(here, hit?.id) } else if (on?.tap && on.el === el) setOn(null); else point(el, true)
    }
    const tapped = !!on?.tap
    useEffect(() => {
        if (!tapped) return
        const out = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOn(null) }
        document.addEventListener('pointerdown', out, true)
        return () => document.removeEventListener('pointerdown', out, true)
    }, [tapped])

    /* ---- selected words */
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined, pressed = false
        const look = () => {
            const root = text.current, s = root && !pressed ? selected(root) : null
            if (!s) { setSel(null); return }
            const w = wrap.current!.getBoundingClientRect(), rects = s.range.getClientRects?.() ?? [], a = rects[0], b = rects[rects.length - 1], see = sight(), z = zoomOf(wrap.current!)
            const under = ((b?.bottom ?? w.top) - w.top) / z + GAP, top = under + 44 > see.bottom && a ? (a.top - w.top) / z - 44 : under
            setSel({ place: { ...placeOf(s.el, root!), kind: QUOTE, quote: s.quote, from: s.from }, top, left: Math.max(0, Math.min(((b?.right ?? w.left) - w.left) / z - 40, root!.offsetWidth - 80)), touch: finger })
        }
        const later = () => { clearTimeout(timer); timer = setTimeout(look, finger ? 250 : 60) }
        const press = (e: globalThis.PointerEvent) => { pressed = e.pointerType !== 'touch' && !!text.current?.contains(e.target as Node) }
        const free = () => { if (pressed) { pressed = false; later() } }
        document.addEventListener('selectionchange', later); document.addEventListener('pointerdown', press); document.addEventListener('pointerup', free); document.addEventListener('pointercancel', free)
        return () => { clearTimeout(timer); document.removeEventListener('selectionchange', later); document.removeEventListener('pointerdown', press); document.removeEventListener('pointerup', free); document.removeEventListener('pointercancel', free) }
    }, [])
    // A finger on the button takes the selection away before the click comes: what it was is kept from the first touch.
    const kept = useRef(sel)
    const noteSel = () => { const s = sel ?? kept.current; if (!s) return; window.getSelection()?.removeAllRanges(); setSel(null); setOn(null); start(s.place) }
    const noteOn = () => { if (!on) return; const p = placeOf(on.el, text.current!); setOn(null); start(p) }
    const keepSel = { onPointerDown: () => { kept.current = sel }, onMouseDown: (e: MouseEvent) => e.preventDefault() }

    useSeeker((w) => {
        const n = w.report === report.id ? notes.find((x) => x.id === w.note) : undefined
        if (!n || onAll(n)) return false
        const go = (tries: number): boolean => {
            index.current = null
            const hit = text.current ? findBlock(n, list(), text.current) : null
            if (!hit) { if (!onAsk(n)) toast('原文改过，找不到这一处了'); return !onAsk(n) }
            if (hit.closed && tries < 8) { hit.closed.open = true; setTimeout(() => go(tries + 1), 60); return true }
            hit.el.scrollIntoView?.({ block: 'center' }); measure(); setOn(null); show([n.id], n.id, finger)
            return true
        }
        return go(0)
    })

    // 再写一条 is about the whole block, also under a quote.
    const spot = first ? spots.current.get(first)?.el : undefined, marked = on && [...spots.current.values()].some((s) => s.el === on.el)
    return (
        <div ref={wrap} className="m-notes" onPointerMove={move} onPointerLeave={() => setOn((o) => (o?.tap ? o : null))}>
            <div ref={text} className="m-notes__text" onPointerDown={down} onPointerMove={drift} onPointerUp={release} onPointerCancel={release} onClickCapture={click} onContextMenu={(e) => { if (finger && (e.target as HTMLElement).closest('.m-asset')) e.preventDefault() }}>{props.children}</div>
            {marks.map((m) => (
                <div key={m.ids[0]}>
                    {m.side ? <span className="m-notes__side" style={{ top: m.side.top, left: m.side.left, height: m.side.height }} /> : null}
                    <button type="button" className="m-notes__mark" style={{ top: m.at }} aria-label={`看批注，${m.ids.length} 条`} title={`看批注，${m.ids.length} 条`} onClick={() => { setOn(null); show(m.ids) }}><IconSay /></button>
                </div>
            ))}
            {on && !on.tap && !marked && !sel && !open ? <button type="button" className="m-notes__add" style={{ top: on.at }} aria-label={thisOne(on.kind)} title={thisOne(on.kind)} {...keepSel} onClick={noteOn}><IconPlus /></button> : null}
            {on && !open ? <span className="m-notes__on" data-tap={on.tap || undefined} style={{ top: on.top, left: on.left, width: on.width, height: on.height }} /> : null}
            {sel && !sel.touch && !open ? <button type="button" className="m-notes__pick" style={{ top: sel.top, left: sel.left }} {...keepSel} onClick={noteSel}><IconSay />批注</button> : null}
            {card(spot && text.current ? () => placeOf(spot, text.current!) : undefined, { style: { top: at.top, left: at.left }, box: (el) => { form.current = el } })}
            {!open && (sel?.touch || on?.tap) ? <div className="m-notes__low"><button type="button" className="m-notes__pick" {...keepSel} onClick={sel?.touch ? noteSel : noteOn}><IconSay />{sel?.touch ? '批注所选' : thisOne(on!.kind)}</button></div> : null}
        </div>
    )
}

const WHOLE: Place = { kind: ALL, sec: '', where: '整份报告', sig: '', nth: 0, label: '', pos: -1 }
/** A note on the whole report: the only kind for a report that is a web page. quiet: only the keyboard finds it, until there is one. */
export function WholeNotes(props: { report: NoteOf; name: string; quiet?: boolean }) {
    const notes = useNotes(props.report.id).filter((n) => onAll(n)), ids = notes.filter((n) => n.text.trim()).map((n) => n.id), { open, start, show, card } = useCard(props.report, props.name), box = useRef<HTMLDivElement>(null)
    useSeeker((w) => {
        if (w.report !== props.report.id || !ids.includes(w.note)) return false
        box.current?.scrollIntoView?.({ block: 'center' }); show(ids, w.note, finger)
        return true
    })
    return (
        <div ref={box} className={`m-notes__whole${props.quiet && !ids.length && !open ? ' m-notes__whole--quiet' : ''}`} data-on={ids.length > 0 || undefined}>
            <button type="button" className="m-link" onClick={() => (ids.length ? show(ids) : start(WHOLE))}><IconSay />{ids.length ? `整份的批注，${ids.length} 条` : '批注整份'}</button>
            {card(() => WHOLE)}
        </div>
    )
}

/** On a question that stands beside its report: the same note as on the question in the text. */
export function NoteAsk(props: { report: string; question: string }) {
    const r = useReport(props.report).data, sig = questionSig(props.question), btn = useRef<HTMLSpanElement>(null)
    const { open, start, show, card } = useCard(r ?? null, props.report), ids = useNotes(r?.id ?? '').filter((n) => onAsk(n) && n.sig === sig && (n.text.trim() || open?.ids.includes(n.id))).map((n) => n.id)
    const at: Place = { kind: ASK, sec: '', where: '要你定的', sig, nth: 0, label: props.question, pos: 1e6 }
    useSeeker((w) => {
        if (!r || w.report !== r.id || !ids.includes(w.note)) return false
        btn.current?.closest('.m-ask')?.scrollIntoView?.({ block: 'nearest' }); show(ids, w.note, finger)
        return true
    })
    if (!r) return null
    const host = btn.current?.closest('.m-ask')
    return (
        <span ref={btn} className="m-notes__ask" data-on={ids.length > 0 || undefined}>
            <IconButton label={ids.length ? `看批注，${ids.length} 条` : '批注这个问题'} onClick={() => (ids.length ? show(ids) : start(at))}><IconSay /></IconButton>
            {host && open ? createPortal(card(() => at, { flow: true }), host) : null}
        </span>
    )
}

/* ---------------------------------------------------- above the dialogue box */
/** 「N 条批注」: opens the list, a line a note. A click goes to its place in the report. */
export function NotesLine(props: { sets: NoteSet[]; onOpen?: (s: NoteSet) => void }) {
    const { sets } = props, [open, setOpen] = useState(false), count = sets.reduce((n, s) => n + s.notes.length, 0)
    const remove = (gone: Parameters<typeof dropNotes>[0], said: string) => toast(said, { label: '撤回', run: dropNotes(gone) })
    return (
        <div className="m-notes__line" onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false) } }}>
            {open ? <div className="m-notes__list">{sets.map((s) => (
                <div key={s.id}>
                    {sets.length > 1 ? <p className="m-note m-clamp1" title={s.title}>{s.title}</p> : null}
                    <ul aria-label="批注">{s.notes.map((n) => {
                        const from = onAll(n) ? t(n.kind) : `${n.where}，${n.quote ? `「${n.quote}」` : `${t(n.kind)}「${n.label}」`}`
                        return <li key={n.id}><button type="button" className="m-row m-row--plain" title={from} onClick={() => { if (!finger) return goToNote(s, n, props.onOpen); setOpen(false); setTimeout(() => goToNote(s, n, props.onOpen), 30) }}><span className="m-row__b"><span className="m-row__t m-small">{n.text.trim()}</span><span className="m-row__n m-note">{from}</span></span></button><IconButton label={`删掉：${n.text.trim().slice(0, 20)}`} onClick={() => remove([{ id: s.id, notes: [n] }], '批注删了')}><IconX /></IconButton></li>
                    })}</ul>
                </div>
            ))}</div> : null}
            <div className="m-notes__bar">
                <button type="button" className="m-link" aria-expanded={open} onClick={() => setOpen(!open)}><IconSay />{`${count} 条批注`}{open ? <IconDown /> : <IconUp />}</button>
                {open ? <TextButton onClick={() => remove(sets, `${count} 条批注都删了`)}>清空</TextButton> : null}
            </div>
        </div>
    )
}
