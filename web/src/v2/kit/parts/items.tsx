import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import type { LinkTarget } from '../../api/model'
import { Button, InlineEdit, TextButton } from '../Controls'
import { IconDown, IconFile } from '../Icons'
import { Fail, Stats, type StatOf } from '../Layout'
import { A } from '../links'

/** One group of a list: a line of 32 with its name, how many, and at most one small control; its rows below. */
export function Shelf(props: { title: string; note?: ReactNode; n?: number; lead?: ReactNode; to?: string; end?: ReactNode; children?: ReactNode }) {
    const id = useId()
    const head = <>{props.lead}<span className="m-rowtitle" id={id}>{props.title}</span>{props.n ? <span className="m-num">{props.n}</span> : null}{props.note ? <span className="m-shelf__n">{props.note}</span> : null}</>
    return (
        <section className="m-shelf" aria-labelledby={id}>
            <div className="m-shelf__h m-note"><h2>{props.to ? <A to={props.to} className="m-shelf__in">{head}</A> : <span className="m-shelf__in">{head}</span>}</h2>{props.end}</div>
            {props.children}
        </section>
    )
}

export const FEW = 15
/** A list of up to 20 shows whole. A longer one starts with 15; the rest open in place. open, onFlip: the page keeps what is open, so it is still open when the user comes back. */
export function Few<T>(props: { items: T[]; rowsLabel: string; unit?: string; open?: boolean; onFlip?: () => void; children: (item: T) => ReactNode }) {
    const n = FEW, long = props.items.length > 20, [own, setOwn] = useState(false), all = props.open ?? own
    return (
        <>
            <ul className="m-rows" aria-label={props.rowsLabel}>{(all || !long ? props.items : props.items.slice(0, n)).map(props.children)}</ul>
            {long ? <TextButton onClick={props.onFlip ?? (() => setOwn(!own))}>{all ? '收起' : `还有 ${props.items.length - n} ${props.unit ?? '件'} ›`}</TextButton> : null}
        </>
    )
}

const places = new Map<string, { top: number; row?: string }>()
/**
 * A list page comes back as the user left it: at the same height, and with the keys on the row that was opened. ready: the
 * rows are on the page. Put the ref on the box around the rows.
 */
export function useKeptPlace(name: string, ready: boolean) {
    const box = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const rows = box.current, page = rows?.closest<HTMLElement>('.m-main')
        if (!rows || !page || !ready) return
        const was = places.get(name)
        if (was) {
            page.scrollTop = was.top
            if (was.row && document.activeElement === document.body) [...rows.querySelectorAll('a')].find((a) => a.getAttribute('href') === was.row)?.focus({ preventScroll: true })
        }
        const keep = () => places.set(name, { ...places.get(name), top: page.scrollTop })
        const opened = (e: Event) => { const row = (e.target as HTMLElement).closest('a')?.getAttribute('href'); if (row) places.set(name, { top: page.scrollTop, row }) }
        page.addEventListener('scroll', keep, { passive: true })
        rows.addEventListener('click', opened, true)
        return () => { page.removeEventListener('scroll', keep); rows.removeEventListener('click', opened, true) }
    }, [name, ready])
    return box
}

/** ↑ ↓ walk the rows of a list page, like in the list of a wide window. For onKeyDown of the box around the rows. */
export function walkRows(e: KeyboardEvent<HTMLElement>) {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.m-rows :is(a.m-row, a.m-listrow, button.m-listrow, button.m-bunch__b)')], i = all.indexOf(document.activeElement as HTMLElement)
    if (i < 0) return
    e.preventDefault()
    all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]!.focus()
}

/** A row that opens something and also has one control of its own at the end. `foot`: a failure, under the row. */
export function RowWith(props: { lead?: ReactNode; title: string; note?: ReactNode; end?: ReactNode; to: string | LinkTarget; control: ReactNode; foot?: ReactNode }) {
    return (
        <li>
            <div className="m-rowwith">
                <A to={props.to} className={`m-row${props.lead ? '' : ' m-row--plain'}`}>
                    {props.lead}
                    <span className="m-row__b"><span className="m-row__t m-rowtitle" title={props.title}>{props.title}</span>{props.note ? <span className="m-row__n m-note">{props.note}</span> : null}</span>
                    <span className="m-row__end m-note">{props.end}</span>
                </A>
                {props.control}
            </div>
            {props.foot}
        </li>
    )
}

/** What came out of it last: the report picture says 「上次交了」. */
export function Last(props: { children: string }) {
    return <span className="m-last" title={`上次交了：${props.children}`}><IconFile /><span className="m-sr">上次交了：</span>{props.children}</span>
}

/** One line to add a thing. The text stays when it was not saved. Esc leaves. */
export function AddLine(props: { placeholder: string; action: string; onAdd: (text: string) => Promise<unknown>; onLeave: () => void }) {
    const [v, setV] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null)
    const box = useRef<HTMLInputElement>(null)
    useEffect(() => box.current?.focus(), [])
    const add = async () => {
        const t = v.trim()
        if (!t || busy) return
        setBusy(true); setError(null)
        try { await props.onAdd(t); setV('') } catch (e) { setError(e) } finally { setBusy(false) }
    }
    return (
        <>
            <form className="m-addline" onSubmit={(e) => { e.preventDefault(); void add() }}>
                <input ref={box} value={v} onChange={(e) => setV(e.target.value)} placeholder={props.placeholder} aria-label={props.placeholder}
                    onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); props.onLeave() } }} />
                <Button submit small busy={busy} disabled={!v.trim()}>{props.action}</Button>
            </form>
            {error ? <Fail what={`没${props.action}`} error={error} onRetry={() => void add()} /> : null}
        </>
    )
}

/** 工位墙. Give the desks in order; `last` fills its line, so no line of the wall ends half drawn. */
export function Wall(props: { label: string; children: ReactNode }) {
    return <ul className="m-wall" aria-label={props.label}>{props.children}</ul>
}

export type DeskProps = { to: string; face: ReactNode; name: string; /** A small picture after the name. */ mark?: ReactNode; stats?: StatOf[]; tip?: string; waiting?: boolean; last?: boolean; quiet?: boolean; children?: ReactNode }

/** One desk, two lines: who and the counts, then what it does now (or its role). Phone: one line. The whole role is the tooltip. `li`, `more`: for a wall the user arranges (parts/staff.tsx). */
export function Desk(props: DeskProps & { li?: ComponentProps<'li'>; more?: ReactNode }) {
    return (
        <li {...props.li} className={`m-desk${props.last ? ' m-desk--last' : ''} ${props.li?.className ?? ''}`} data-wait={props.waiting || undefined} title={props.tip}>
            <A to={props.to}>
                {props.face}
                <span className="m-desk__name m-rowtitle">{props.name}{props.mark}</span>
                {props.stats ? <Stats list={props.stats} /> : null}
                <span className={`m-desk__now m-note${props.quiet ? '' : ' m-desk__now--on'}`}>{props.children}</span>
            </A>
            {props.more}
        </li>
    )
}

/** One line of text that opens into a text box where it stands. Cut with … while it only reads. */
export function LineEdit(props: { value: string; label: string; placeholder: string; onSave: (next: string) => void }) {
    const [open, setOpen] = useState(false)
    const box = useRef<HTMLDivElement>(null)
    useEffect(() => { if (open) { const t = box.current?.querySelector('textarea'); t?.focus(); t?.setSelectionRange(t.value.length, t.value.length) } }, [open])
    if (!open) return <button type="button" className="m-lineedit m-note" title={props.value || undefined} aria-label={`${props.label}：${props.value || props.placeholder}`} onClick={() => setOpen(true)}>{props.value || props.placeholder}</button>
    return <div ref={box} className="m-lineedit__box" onBlur={() => setOpen(false)}><InlineEdit wrap value={props.value} label={props.label} placeholder={props.placeholder} onSave={props.onSave} /></div>
}

/** A fixed rule: what, and the answer that cannot change. */
export function RuleRow(props: { what: string; answer: string }) {
    return <li className="m-rulerow m-small"><span>{props.what}</span><span className="m-soft">{props.answer}</span></li>
}

/** A row that opens in place: one line shut, the whole of it open. */
export function OpenRow(props: { title: string; note?: ReactNode; end?: ReactNode; children: ReactNode }) {
    const [open, setOpen] = useState(false), id = useId()
    return (
        <li>
            <button type="button" className="m-row m-row--plain" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
                <span className="m-row__b"><span className="m-row__t m-small">{props.title}</span>{props.note ? <span className="m-row__n m-note">{props.note}</span> : null}</span>
                <span className="m-row__end m-note">{props.end}<IconDown className={open ? 'm-chev m-chev--up' : 'm-chev'} /></span>
            </button>
            {open ? <div id={id} className="m-openrow">{props.children}</div> : null}
        </li>
    )
}

/**
 * A whole text file, edited where it stands. The page keeps the draft: it is there after a failed save and after a look at
 * another page. moved: the file was changed elsewhere since the draft began. Then nothing is saved before the user has said
 * which of the two stays, and the text as it is now can be read next to the draft.
 */
export function FileEdit(props: { label: string; value: string; draft?: string; onDraft: (text: string | undefined) => void; onSave: (text: string) => void; busy?: boolean; error?: unknown; moved?: boolean }) {
    const text = props.draft ?? props.value, changed = text !== props.value, [look, setLook] = useState(false)
    if (props.moved && changed) return (
        <>
            <p className="m-filetext__moved" role="alert">你改到一半，这份文件在别处改过了。下面是你没存的，存下会盖掉那边的。</p>
            <textarea className="m-filetext" value={text} aria-label={props.label} spellCheck={false} onChange={(e) => props.onDraft(e.target.value)} />
            {props.error ? <Fail what="没存上" error={props.error} /> : null}
            <div className="m-filetext__do"><Button small busy={props.busy} onClick={() => props.onSave(text)}>存我的，盖掉那边的</Button><TextButton onClick={() => props.onDraft(undefined)}>用那边的</TextButton><TextButton onClick={() => setLook(!look)}>{look ? '收起' : '看那边的'}</TextButton></div>
            {look ? <div className="m-filetext__now" role="group" aria-label={`${props.label}，现在的内容`}><PlainText>{props.value || '空的'}</PlainText></div> : null}
        </>
    )
    return (
        <>
            <textarea className="m-filetext" value={text} aria-label={props.label} spellCheck={false} onChange={(e) => props.onDraft(e.target.value)} />
            {props.error ? <Fail what="没存上" error={props.error} onRetry={() => props.onSave(text)} /> : null}
            {changed ? <div className="m-filetext__do"><Button small busy={props.busy} onClick={() => props.onSave(text)}>保存</Button><TextButton onClick={() => props.onDraft(undefined)}>不改了</TextButton></div> : null}
        </>
    )
}

/** Text to read whole, line breaks kept. */
export function PlainText(props: { children: string }) {
    return <p className="m-plaintext">{props.children}</p>
}
