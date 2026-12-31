import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ANSWER_NOTE_MAX, asksBack } from '@matemind/protocol/v2'
import type { Action } from '../api/model'
import { IconCheck, IconDown, IconSearch, IconStar, IconX } from './Icons'
import { useAutoGrow } from './autoGrow'
import { draftIn, writeDraft } from './draft'
import { choicesHeld, holdChoices } from './hold'
import { Menu } from './Overlays'

/** The only button. primary: at most one on a screen. */
export function Button(props: { children: ReactNode; kind?: 'primary' | 'secondary' | 'ghost'; small?: boolean; block?: boolean; busy?: boolean; disabled?: boolean; submit?: boolean; onClick?: (e: MouseEvent<HTMLButtonElement>) => void; label?: string }) {
    return <button type={props.submit ? 'submit' : 'button'} className={`s-btn s-btn--${props.kind ?? 'secondary'}${props.small ? '' : ' s-btn--lg'}${props.block ? ' s-btn--block' : ''}`} disabled={props.disabled || props.busy} aria-busy={props.busy || undefined} aria-label={props.label} onClick={props.onClick}>{props.children}</button>
}

/** A quiet action in text, for the second choice next to a button or in a row. */
export function TextButton(props: { children: ReactNode; onClick: () => void; disabled?: boolean; label?: string }) {
    return <button type="button" className="m-link" onClick={props.onClick} disabled={props.disabled} aria-label={props.label}>{props.children}</button>
}

export function IconButton(props: { label: string; children: ReactNode; onClick: (e: MouseEvent<HTMLButtonElement>) => void; disabled?: boolean; /** Set = it is on or off. */ pressed?: boolean }) {
    return <button type="button" className="m-iconbtn" aria-pressed={props.pressed} aria-label={props.label} title={props.label} onClick={props.onClick} disabled={props.disabled}>{props.children}</button>
}

export type Choice = { value: string; label: string; sub?: string; /** Short words at the end of the line, never cut away by a long label. */ end?: string; lead?: ReactNode; group?: string; /** Which page of a menu with tabs it is on. */ tab?: string }

/** A value you click to change in place: the value itself opens the list. Long lists (over 9) get a search box. */
export function Pick(props: { value: string; options: Choice[]; onPick: (value: string) => void; label: string; look?: 'val' | 'pill'; show?: ReactNode; icon?: ReactNode; /** What the search box says. */ find?: string }) {
    const [open, setOpen] = useState(false), [q, setQ] = useState('')
    const btn = useRef<HTMLButtonElement>(null)
    const now = props.options.find((o) => o.value === props.value)
    const close = () => { setOpen(false); setQ('') }
    const list = props.options.filter((o) => !q.trim() || `${o.label}${o.sub ?? ''}${o.end ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))
    return (
        <>
            <button ref={btn} type="button" className={props.look === 'pill' ? 'm-pill' : 'm-val'} aria-haspopup="listbox" aria-expanded={open} aria-label={now ? `${props.label}：${now.label}` : typeof props.show === 'string' ? props.show.startsWith(props.label) ? props.show : `${props.label}：${props.show}` : `${props.label}：还没选`} onClick={() => (open ? close() : setOpen(true))}>
                {props.icon}{props.show ?? now?.label ?? props.label}<IconDown className="m-chev" />
            </button>
            {open ? <Menu trigger={btn} label={props.label} onClose={close}>
                {props.options.length > 9 ? <div className="m-search"><IconSearch /><input data-autofocus="" value={q} onChange={(e) => setQ(e.target.value)} placeholder={props.find ?? '输入名字找'} aria-label={`找${props.label}`} /></div> : null}
                <div role="listbox" aria-label={props.label}>
                    {list.map((o, i) => (
                        <div key={o.value} role="presentation">
                            {o.group && o.group !== list[i - 1]?.group ? <p className="m-note m-menu__label">{o.group}</p> : null}
                            <button type="button" role="option" aria-selected={o.value === props.value} className="m-menu__item" onClick={() => { close(); if (o.value !== props.value) props.onPick(o.value) }}>
                                {o.lead}<span className="m-menu__b" title={o.sub ? `${o.label} ${o.sub}` : o.label}>{o.label}{o.sub ? <span className="m-note m-menu__sub">{o.sub}</span> : null}</span>{o.end ? <span className="m-note m-menu__end">{o.end}</span> : null}{o.value === props.value ? <IconCheck /> : null}
                            </button>
                        </div>
                    ))}
                    {list.length ? null : <p className="m-note m-menu__label">没有找到「{q}」</p>}
                </div>
            </Menu> : null}
        </>
    )
}

/** Text you edit in place. Enter or leaving saves; Esc puts the old text back. wrap: a long title runs over several lines. */
export function InlineEdit(props: { value: string; label: string; placeholder?: string; wrap?: boolean; onSave: (next: string) => void; /** It was left empty: the old text is back, and the page may say why. */ onEmpty?: () => void }) {
    const [v, setV] = useState(props.value)
    const drop = useRef(false)
    useEffect(() => setV(props.value), [props.value])
    const save = () => { if (drop.current) { drop.current = false; return } const n = v.trim(); if (n && n !== props.value) props.onSave(n); else { setV(props.value); if (!n && props.value) props.onEmpty?.() } }
    const area = useRef<HTMLTextAreaElement>(null)
    useAutoGrow(area, v)
    const p = {
        className: 'm-inline', value: v, 'aria-label': props.label, placeholder: props.placeholder, onBlur: save,
        onChange: (e: { target: { value: string } }) => setV(e.target.value),
        onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } if (e.key === 'Escape') { e.stopPropagation(); drop.current = true; setV(props.value); e.currentTarget.blur() } },
    }
    return props.wrap ? <textarea ref={area} rows={1} {...p} /> : <input {...p} />
}

/** A search field with our own clear button. Esc clears it first; on an empty field Esc goes on to the layer it is in. */
export function SearchBox(props: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }) {
    const input = useRef<HTMLInputElement>(null)
    const clear = () => { props.onChange(''); input.current?.focus() }
    return (
        <div className="m-search">
            <IconSearch />
            <input ref={input} type="text" role="searchbox" enterKeyHint="search" autoComplete="off" value={props.value} onChange={(e) => props.onChange(e.target.value)} placeholder={props.placeholder} aria-label={props.placeholder} data-autofocus={props.autoFocus ? '' : undefined}
                onKeyDown={(e) => { if (e.key === 'Escape' && props.value && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); clear() } }} />
            {props.value ? <IconButton label="清掉" onClick={clear}><IconX /></IconButton> : null}
        </div>
    )
}

export function Field(props: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; long?: boolean; type?: 'text' | 'datetime-local'; onEnter?: () => void }) {
    const p = { onKeyDown: (e: KeyboardEvent) => { if (props.onEnter && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); props.onEnter() } }, value: props.value, placeholder: props.placeholder, onChange: (e: { target: { value: string } }) => props.onChange(e.target.value) }
    return <label className="m-field"><span className="m-note">{props.label}</span>{props.long ? <textarea rows={3} {...p} /> : <input type={props.type} {...p} />}</label>
}

/** draft: the name the words are kept under until they are taken. said: decided so before. onSay: false or a rejection = not taken, the words stay. */
export type Own = { draft: string; said?: string; onSay: (text: string) => Promise<unknown>; /** The button, when the words do not decide but go to the employee. */ go?: string; /** The user was writing in this box when the page put another in its place. */ focus?: boolean }

/** From here on the box says how much room is left. */
const NEAR_MAX = 200

/** What only asks goes to the employee and decides nothing (asksBack.ts): the button says so before it is pressed. */
/** 都不是，我说……: opens a box in its own place. Enter decides, Shift+Enter breaks the line, Esc closes it and keeps the words. */
function OwnWords(props: { own: Own; /** The options above it. */ labels: string[]; /** Its number key, 0 = none. */ n: number; disabled?: boolean }) {
    const { own, n, disabled } = props, [text, setText] = useState(() => draftIn(own.draft)), [open, setOpen] = useState(() => !!draftIn(own.draft)), [busy, setBusy] = useState(false), area = useRef<HTMLTextAreaElement>(null), took = useRef(!!own.focus)
    useAutoGrow(area, text)
    const show = () => { if (!text && own.said) setText(own.said); took.current = true; setOpen(true) }
    useEffect(() => { if (open && took.current) { const el = area.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length) } }, [open])
    const toOpen = useRef(show)
    toOpen.current = show
    useEffect(() => {
        if (!n || disabled || open) return
        const on = (e: globalThis.KeyboardEvent) => {
            if (e.key !== String(n) || e.metaKey || e.ctrlKey || e.altKey || e.repeat || (e.target as HTMLElement).closest('input, textarea, select, [data-v2-overlay]')) return
            e.preventDefault(); toOpen.current()
        }
        window.addEventListener('keydown', on)
        return () => window.removeEventListener('keydown', on)
    }, [n, disabled, open])
    const write = (t: string) => { setText(t); writeDraft(own.draft, t) }
    // No maxLength: it cuts the end off a pasted text, and nobody sees that.
    const left = ANSWER_NOTE_MAX - text.trim().length
    const send = async () => {
        const t = text.trim()
        if (!t || left < 0 || busy || disabled) return
        setBusy(true)
        try { if ((await own.onSay(t)) !== false) { writeDraft(own.draft, ''); setText(''); setOpen(false) } } catch { /* said by the page; the words stay */ } finally { setBusy(false) }
    }
    if (!open) return <button type="button" className="m-opt m-opt--own" aria-expanded={false} aria-pressed={own.said ? true : undefined} disabled={disabled} onClick={() => { if (!choicesHeld()) show() }}><span className="m-opt__t">{own.said ? `你说：${own.said}` : '都不是，我说……'}</span>{n ? <kbd className="m-kbd">{n}</kbd> : null}</button>
    return (
        <form className="m-sayown" onSubmit={(e) => { e.preventDefault(); void send() }}>
            <textarea ref={area} rows={1} value={text} aria-label="都不是，我说" placeholder={own.go ? '写你要的，回车就发' : '写你要的，回车就定'} onChange={(e) => write(e.target.value)} onBlur={() => { if (!text.trim() && !busy) setOpen(false) }}
                onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false) } if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }} />
            <Button small submit busy={busy} disabled={!text.trim() || left < 0 || disabled}>{own.go ?? (asksBack(text, props.labels) ? '问一句' : '就这么定')}</Button>
            {left <= NEAR_MAX ? <span className={`m-note m-num${left < 0 ? ' m-sayown__over' : ''}`} role="status">{left < 0 ? `多了 ${-left} 字，最多 ${ANSWER_NOTE_MAX} 字` : `还能写 ${left} 字`}</span> : null}
        </form>
    )
}

/** The options of a decision. The recommended one has a star; it is also dark, unless quiet: then this is not the question at hand. Short ones share a line. Keys 1–9 pick when `keys` is on. chosen: picked before. */
export function Options(props: { options: Action[]; onPick: (id: string) => void; keys?: boolean; disabled?: boolean; quiet?: boolean; chosen?: string; /** Set = long options are cut at two lines, and a click on a cut one opens the question first: nobody picks what they could not read. */ onOpen?: () => void; /** The last option: none of these, in the words of the user. */ own?: Own }) {
    const pick = useRef<(id: string) => void>(() => {})
    pick.current = (id) => { if (choicesHeld()) return; holdChoices(); props.onPick(id) }
    const { keys, disabled, options } = props, on = props.chosen, noted = options.some((o) => o.note), main = (o: Action) => !props.quiet && !!o.primary
    const which = options.map((o) => `${o.id} ${o.label}`).join()
    useLayoutEffect(() => { holdChoices(); return holdChoices }, [which, keys])
    useEffect(() => {
        if (!keys || disabled) return
        const on = (e: globalThis.KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || (e.target as HTMLElement).closest('input, textarea, select, [data-v2-overlay]')) return
            const o = options[Number(e.key) - 1]
            if (/^[1-9]$/.test(e.key) && o) { e.preventDefault(); pick.current(o.id) }
        }
        window.addEventListener('keydown', on)
        return () => window.removeEventListener('keydown', on)
    }, [keys, disabled, options])
    const click = (e: MouseEvent<HTMLButtonElement>, id: string) => {
        const t = e.currentTarget.querySelector('.m-opt__t')
        if (!props.onOpen || !t || t.scrollHeight <= t.clientHeight + 1) return pick.current(id)
        if (!choicesHeld()) props.onOpen()
    }
    return (
        <div className={`m-opts${props.onOpen ? ' m-opts--cut' : ''}${noted ? ' m-opts--noted' : ''}`} role="group" aria-label="选一个">
            {options.map((o, i) => <button key={o.id} type="button" className={`m-opt${main(o) ? ' m-opt--main' : ''}`} aria-pressed={on ? on === o.id : undefined} disabled={disabled} title={o.primary ? `${o.label}（推荐）` : o.label} onClick={(e) => click(e, o.id)}>{o.primary ? <span className="m-opt__rec" {...(o.note ? { 'aria-hidden': true } : { role: 'img', 'aria-label': '推荐' })}><IconStar /></span> : null}<span className="m-opt__t">{o.note ? o.name ?? o.label : o.label}{o.note ? <span className="m-opt__n">{o.primary ? `推荐，${o.note}` : o.note}</span> : null}</span>{on === o.id ? <IconCheck className="m-opt__on" /> : null}{keys && i < 9 ? <kbd className="m-kbd">{i + 1}</kbd> : null}</button>)}
            {props.own ? <OwnWords key={props.own.draft} own={props.own} labels={options.map((o) => o.label)} n={keys && options.length < 9 ? options.length + 1 : 0} disabled={disabled} /> : null}
        </div>
    )
}
