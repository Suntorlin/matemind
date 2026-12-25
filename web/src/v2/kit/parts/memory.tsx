import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type SVGProps } from 'react'
import { Button, IconButton, TextButton } from '../Controls'
import { IconDown, IconNext } from '../Icons'
import { Fail } from '../Layout'
import { Menu } from '../Overlays'
import { unreachable } from '../words'

const line = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const
type I = SVGProps<SVGSVGElement>
/* What the numbers of a memory mean: said again, shaped the work, stopped something. */
export const IconSaid = (p: I) => <svg {...line} {...p}><path d="M4 5h16v11h-9l-4 4v-4H4z" /></svg>
export const IconUsed = (p: I) => <svg {...line} {...p}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /></svg>
export const IconBlocked = (p: I) => <svg {...line} {...p}><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z" /></svg>
/* What the night did to it. */
export const IconMerged = (p: I) => <svg {...line} {...p}><path d="M6 4v3a5 5 0 005 5h1M18 4v3a5 5 0 01-5 5h-1M12 12v8M9 17l3 3 3-3" /></svg>
export const IconPromoted = (p: I) => <svg {...line} {...p}><path d="M12 20V9M6 13l6-6 6 6M6 3h12" /></svg>
export const IconReplaced = (p: I) => <svg {...line} {...p}><path d="M4 8h14l-4-4M20 16H6l4 4" /></svg>
export const IconExpired = (p: I) => <svg {...line} {...p}><circle cx="12" cy="12" r="8" /><path d="M6.500 6.500l11 11" /></svg>
export const IconUndo = (p: I) => <svg {...line} {...p}><path d="M8 5L4 9l4 4M4 9h10a6 6 0 010 12h-3" /></svg>

export type Stage = { key: string; name: string; count?: number; says: string; /** How an entry gets from here to the next stage. */ next?: string }

/** The life of a memory as one line of segments. What moves an entry on is the tooltip of the arrow; pressing the stage you
 *  are in says it all in words (a phone has no tooltips). A missing count is left out, never 0. */
export function Stages(props: { stages: Stage[]; now: string; onPick: (key: string) => void }) {
    const [why, setWhy] = useState(false), here = useRef<HTMLButtonElement>(null)
    return (
        <div className="m-stages" role="group" aria-label="一条记忆的三个阶段">
            {props.stages.flatMap((s, i) => {
                const now = s.key === props.now, then = props.stages[i + 1]
                return [
                    <button key={s.key} ref={now ? here : undefined} type="button" className="m-stage" aria-pressed={now} aria-expanded={now ? why : undefined} title={now ? `${s.says}。再点一下看怎么变` : s.says} onClick={() => (now ? setWhy(!why) : props.onPick(s.key))}>
                        <span>{s.name}</span>{s.count === undefined ? null : <span className="m-num">{s.count}</span>}
                    </button>,
                    s.next && then ? <span key={`${s.key}-next`} className="m-stages__to" role="img" aria-label={`${s.next}，就${then.name}`} title={`${s.next}，就${then.name}`}><IconNext /></span> : null,
                ]
            })}
            {why ? <Menu trigger={here} label="三个阶段怎么变" onClose={() => setWhy(false)}>{props.stages.map((s, i) => <p key={s.key} className="m-stages__why"><b>{s.name}</b>：{s.says}。{s.next ? `${s.next}，就${props.stages[i + 1].name}。` : ''}</p>)}</Menu> : null}
        </div>
    )
}

/** A branch of the tree in one line: whose, how many, and while it is folded what is in it. */
export function Branch(props: { title: string; count: number; lead?: ReactNode; /** Shown only while folded. */ peek?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode }) {
    const peek = props.open ? null : props.peek
    return (
        <section className="m-branch">
            <h2><button type="button" className="m-branch__h" aria-expanded={props.open} data-peek={peek ? '' : undefined} onClick={props.onToggle}>
                {props.lead ?? <span className="m-branch__dot" />}<span className="m-branch__n"><span className="m-clamp1">{props.title}</span><span className="m-note m-num">{props.count}<span className="m-sr"> 条</span></span><IconDown className="m-chev" /></span>
                {peek ? <span className="m-branch__p m-note m-clamp1">{peek}</span> : null}
            </button></h2>
            {props.open ? <div className="m-branch__b">{props.children}</div> : null}
        </section>
    )
}
export function Twig(props: { children: ReactNode }) { return <h3 className="m-twig m-note">{props.children}</h3> }

/** One number of an entry. wide: left out on a phone. says: more than the name says, for the column's tooltip. An empty value stays empty. */
export type Cell = { key: string; name: string; icon: (p: SVGProps<SVGSVGElement>) => ReactNode; value: string; wide?: boolean; says?: string }
const cell = (c: Cell) => ({ className: `m-cell${c.wide ? ' m-cell--wide' : ''}`, 'data-k': c.key })

/** The line above the tree: what the pictures mean, in words, so a reader learns them once. */
export function RuleHead(props: { cells: Cell[]; note?: ReactNode }) {
    return <div className="m-rule m-rule--head"><span className="m-rule__t m-note" role="status">{props.note}</span>{props.cells.map((c) => <span key={c.key} {...cell(c)} title={c.says ?? c.name}><c.icon />{c.name}{c.says ? <span className="m-sr">：{c.says}</span> : null}</span>)}</div>
}

/** One entry, one line. Click: it opens in place, with its text ready to edit. `reveal`: the page was sent here, so it scrolls into view. */
export function Rule(props: { text: string; tag?: string; cells: Cell[]; open: boolean; reveal?: boolean; onToggle: () => void; edit: ReactNode; children: ReactNode }) {
    const box = useRef<HTMLDivElement>(null), was = useRef(props.open)
    useEffect(() => { if (props.reveal) box.current?.scrollIntoView?.({ block: 'center' }) }, [props.reveal])
    // The button that was pressed is replaced, so the focus goes to the one that takes its place.
    useEffect(() => { if (was.current !== props.open) { was.current = props.open; box.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus({ preventScroll: true }) } }, [props.open])
    if (!props.open) return (
        <div ref={box} data-dense="rule"><button type="button" className="m-rule" aria-expanded={false} title={props.text} onClick={props.onToggle}>
            <span className="m-rule__t"><span className="m-clamp1">{props.text}</span>{props.tag ? <span className="m-note m-rule__tag">{props.tag}</span> : null}</span>
            {props.cells.map((c) => <span key={c.key} {...cell(c)}>{c.value ? <><c.icon /><span className="m-sr">{c.name} </span>{c.value}</> : null}</span>)}
        </button></div>
    )
    return (
        <div ref={box} data-dense="rule" className="m-rule__open">
            <div className="m-rule__top">{props.edit}<button type="button" className="m-iconbtn" aria-label="收起" aria-expanded onClick={props.onToggle}><IconDown /></button></div>
            <div className="m-rule__more">{props.children}</div>
        </div>
    )
}

/** What there is to know about one entry, side by side: a picture or a short word, then the value. */
export type Fact = { name: string; value: ReactNode; icon?: (p: SVGProps<SVGSVGElement>) => ReactNode }
export function Facts(props: { list: Fact[]; actions?: ReactNode }) {
    return (
        <div className="m-rule__line">
            <dl className="m-facts">{props.list.map((f) => <div key={f.name} title={f.icon ? f.name : undefined}><dt>{f.icon ? <><f.icon /><span className="m-sr">{f.name}</span></> : f.name}</dt><dd>{f.value}</dd></div>)}</dl>
            {props.actions ? <div className="m-rule__acts">{props.actions}</div> : null}
        </div>
    )
}
/** A text it had before, in full. */
export function OldText(props: { name: string; text: string }) { return <p className="m-rule__old m-note">{props.name}：{props.text}</p> }

/** Long text you edit in place, as tall as the text. Enter or leaving saves, Shift+Enter breaks the line, Esc puts the old text back.
 *  Every key goes to `onDraft`, which keeps it on this device: what is not saved is never lost. When saving fails the text stays, with the reason.
 *  moved: the text was changed elsewhere since the user began. Then nothing is saved by itself; the user picks which one stays. */
export function LongEdit(props: { value: string; label: string; max: number; draft?: string; moved?: boolean; onDraft: (text: string | undefined) => void; onSave: (next: string) => Promise<unknown> }) {
    const { value, max } = props, [v, setV] = useState(props.draft ?? value), [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false)
    const [seen, setSeen] = useState(false), [on, setOn] = useState(false), hint = useId()
    const el = useRef<HTMLTextAreaElement>(null), drop = useRef(false), draft = useRef(props.draft)
    draft.current = props.draft
    useEffect(() => { setV(draft.current ?? value); setError(null) }, [value, props.moved])
    // field-sizing is not in every browser yet.
    useLayoutEffect(() => { const t = el.current; if (t) { t.style.height = 'auto'; t.style.height = `${t.scrollHeight}px` } }, [v])
    const long = v.trim().length > max, moved = !!props.moved && v !== value
    const back = () => { props.onDraft(undefined); setV(value); setError(null) }
    const save = async () => {
        const next = v.trim()
        if (busy || long) return
        if (!next || next === value) return back()
        setBusy(true); setError(null)
        try { await props.onSave(next) } catch (e) { setError(e) } finally { setBusy(false) }
    }
    const leave = () => { setOn(false); if (drop.current) { drop.current = false; return } if (!moved) void save() }
    return (
        <div>
            {moved ? <p className="m-long__moved" role="alert">这条刚被改过。下面是你写的，还没存。<span>现在是：{value}</span></p> : null}
            <textarea ref={el} rows={1} className="m-long" value={v} aria-label={props.label} aria-busy={busy || undefined} aria-invalid={long || undefined} aria-describedby={hint} onFocus={() => { setSeen(true); setOn(true) }} onChange={(e) => { setV(e.target.value); props.onDraft(e.target.value) }} onBlur={leave}
                onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter' && !e.shiftKey && !moved) { e.preventDefault(); e.currentTarget.blur() } if (e.key === 'Escape' && !moved) { e.stopPropagation(); drop.current = true; back(); e.currentTarget.blur() } }} />
            {moved ? <div className="m-long__do"><Button small busy={busy} disabled={long || !v.trim()} onClick={() => void save()}>留我写的</Button><Button small kind="ghost" disabled={busy} onClick={back}>留现在的</Button></div>
                /* It keeps its place after the text is left: a line that goes away would move the button you are just pressing. */
                : seen ? <p id={hint} className="m-note m-long__hint" data-on={on || undefined}>点别处就保存<span className="m-desk-only">，Esc 不改</span></p> : null}
            {long ? <p className="m-long__over" role="alert">最多 {max} 个字，现在 {v.trim().length} 个，删短了才能存</p> : error ? <Fail what={unreachable(error) ? '还没存上，先放在这台设备上，连上自动存' : '没改成'} error={error} onRetry={() => void save()} /> : null}
        </div>
    )
}

/** Changes that are not saved yet, one line each: the words, why they wait, the way to them. */
export function Unsaved(props: { list: { id: string; text: string; note: string }[]; onOpen: (id: string) => void; onDrop: (id: string) => void }) {
    if (!props.list.length) return null
    return <ul className="m-unsaved" aria-label="还没存上的改动">{props.list.map((x) => <li key={x.id}><span className="m-unsaved__t m-clamp1" title={x.text}>{x.text}</span><span className="m-note">{x.note}</span><TextButton label={`去看：${x.text}`} onClick={() => props.onOpen(x.id)}>去看</TextButton><TextButton label={`不改了：${x.text}`} onClick={() => props.onDrop(x.id)}>不改了</TextButton></li>)}</ul>
}

/** One change of the night in one line: what happened (a picture, `kind` in words), the text, and taking it back. */
export function Change(props: { kind: string; icon: (p: SVGProps<SVGSVGElement>) => ReactNode; text: string; note: string; onOpen?: () => void; undo?: { run: () => void; busy: boolean }; undone?: boolean }) {
    const says = `${props.kind}：${props.text}${props.note ? `，${props.note}` : ''}`
    const body = <><props.icon /><span className="m-small m-clamp1">{props.text}</span></>
    return (
        <li className="m-change">
            {props.onOpen ? <button type="button" className="m-change__go" title={says} aria-label={says} onClick={props.onOpen}>{body}</button> : <div className="m-change__go" title={says}>{body}</div>}
            {props.undone ? <span className="m-note">已撤回</span> : props.undo ? <IconButton label={`撤回：${props.text}`} disabled={props.undo.busy} onClick={props.undo.run}><IconUndo /></IconButton> : null}
        </li>
    )
}
