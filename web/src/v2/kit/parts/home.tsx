import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Xiaoha } from '../Avatar'
import { IconButton } from '../Controls'
import { IconDown, IconItems, IconNext, IconX } from '../Icons'
import { Stats, type StatOf } from '../Layout'
import { A } from '../links'

/** A whole list that is missing is a server without this list, not one thing that was deleted. */
export const listError = (e: unknown) => ((e as { code?: string } | null)?.code === 'not_found' ? new Error('服务器还没有这个功能') : e)

/** 小哈's terminal strip: a name and its counts on one line. The whole strip is one link. text: when there is nothing to count. */
export function BriefCard(props: { title: string; to: string; stats: StatOf[]; text?: string }) {
    const some = props.stats.some((s) => s.n !== 0)
    return <A to={props.to} className="m-brief"><Xiaoha size={28} /><span className="m-brief__t">{props.title}</span>{some ? <Stats list={props.stats} /> : <span className="m-brief__p">{props.text}</span>}</A>
}

/** The one question at hand in a list: who, the question, why, and its short options on the same line. Phone: the options go under it. */
export function NowRow(props: { lead: ReactNode; title: string; note?: string; /** Before the note, where no width cuts it off. */ mark?: ReactNode; options: ReactNode; more?: ReactNode; foot?: ReactNode }) {
    return (
        <li className="m-now">
            {props.lead}
            <div className="m-now__b"><h2 className="m-rowtitle m-clamp2">{props.title}</h2>{props.note || props.mark ? <p className="m-note m-clamp1" title={props.note}>{props.mark}{props.mark && props.note ? ' ' : null}{props.note}</p> : null}</div>
            {props.options}
            {props.more}
            {props.foot ? <div className="m-now__f">{props.foot}</div> : null}
        </li>
    )
}

/** A time at the end of a row, as wide in every row, so the counts before it stand in a column. */
export function Ago(props: { children: ReactNode }) {
    return <span className="m-ago">{props.children}</span>
}

/** Looks like a small button inside a row that is one link as a whole. */
export function Chip(props: { children: ReactNode; /** It says something about the thing, so a phone shows it too. */ mark?: boolean }) {
    return <span className={`m-chip${props.mark ? ' m-chip--mark' : ''}`}>{props.children}</span>
}

/** What the user said, sentence by sentence. A sentence that became something can be clicked. */
export function Said(props: { segments: { text: string; on?: boolean; onPick?: () => void }[] }) {
    return (
        <p className="m-said" role="group" aria-label="你说的">{props.segments.map((s, i) => (s.onPick
            ? <span key={i} role="button" tabIndex={0} aria-pressed={!!s.on} onClick={s.onPick} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); s.onPick!() } }}>{s.text}</span>
            : <span key={i}>{s.text}</span>))}</p>
    )
}

/**
 * One thing heard, one line: who, what (editable), why cut at the end of the line, how many small points, who gets it.
 * The points open under it. Touching any part of it lights it up. Phone: a second line holds all but the title.
 */
export function HeardRow(props: { lead: ReactNode; title: ReactNode; note?: string; /** The note must be read whole: on a phone it gets a line of its own. */ whole?: boolean; points?: string[]; problem?: ReactNode; /** A line of its own under it: what goes along. */ along?: ReactNode; end?: ReactNode; on?: boolean; label: string; onTouch: () => void; onRemove: () => void }) {
    const ref = useRef<HTMLLIElement>(null), [open, setOpen] = useState(false), n = props.points?.length ?? 0
    useEffect(() => { if (props.on) ref.current?.scrollIntoView?.({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }, [props.on])
    return (
        <li ref={ref} className="m-heard" data-on={props.on || undefined} aria-label={props.label} onClick={props.onTouch} onFocus={props.onTouch}>
            {props.lead}
            <div className="m-heard__t m-rowtitle">{props.title}</div>
            {props.note ? <span className="m-heard__n m-note" data-whole={props.whole || undefined} title={props.note}>{props.note}</span> : null}
            {n ? <button type="button" className="m-heard__p" aria-expanded={open} title={`里面有 ${n} 处`} aria-label={`里面有 ${n} 处`} onClick={() => setOpen(!open)}><IconItems />{n}<IconDown /></button> : null}
            {props.end ? <div className="m-heard__e">{props.end}</div> : null}
            <IconButton label={`去掉「${props.label}」`} onClick={props.onRemove}><IconX /></IconButton>
            {props.along}
            {n && open ? <ul className="m-heard__m">{props.points!.map((p, i) => <li key={i}>{p}</li>)}</ul> : null}
            {props.problem ? <div className="m-heard__m m-heard__x" role="alert">{props.problem}</div> : null}
        </li>
    )
}

export type Hit = { id: string; title: string; note?: string; lead?: ReactNode; group?: string }

/** A search box with its results. ↑ ↓ move, Enter opens. `first`: the result Enter opens before the user moves. */
export function Palette(props: { value: string; onChange: (v: string) => void; placeholder: string; hits: Hit[]; first?: string; onPick: (id: string) => void; busy?: boolean; foot?: ReactNode }) {
    const { hits } = props
    const [at, setAt] = useState<string | null>(null)
    const list = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null)
    const clear = () => { setAt(null); props.onChange(''); input.current?.focus() }
    const now = hits.find((h) => h.id === at) ?? hits.find((h) => h.id === props.first) ?? hits[0]
    const move = (step: number) => {
        const i = hits.findIndex((h) => h.id === now?.id), next = hits[(i + step + hits.length) % hits.length]
        if (next) { setAt(next.id); list.current?.querySelector(`#${CSS.escape(`hit-${next.id}`)}`)?.scrollIntoView?.({ block: 'nearest' }) }
    }
    return (
        <div className="m-palette">
            <div className="m-search"><Xiaoha size={28} />
                <input ref={input} data-autofocus="" value={props.value} placeholder={props.placeholder} aria-label={props.placeholder} role="combobox" aria-expanded="true" aria-controls="palette-hits" aria-activedescendant={now ? `hit-${now.id}` : undefined}
                    onChange={(e) => { setAt(null); props.onChange(e.target.value) }}
                    onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return
                        if (e.key === 'Escape' && props.value) { e.preventDefault(); e.stopPropagation(); clear() }
                        if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
                        if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
                        if (e.key === 'Enter' && now && !props.busy) { e.preventDefault(); props.onPick(now.id) }
                    }} />
                {props.value ? <IconButton label="清掉" onClick={clear}><IconX /></IconButton> : null}
            </div>
            <div ref={list} role="listbox" id="palette-hits" aria-label="结果" className="m-palette__l">
                {hits.map((h, i) => (
                    <div key={h.id} role="presentation">
                        {h.group && h.group !== hits[i - 1]?.group ? <p className="m-note m-palette__g">{h.group}</p> : null}
                        <button type="button" role="option" id={`hit-${h.id}`} tabIndex={-1} aria-selected={h.id === now?.id} className={`m-hitrow${h.lead ? '' : ' m-hitrow--plain'}`} disabled={props.busy} onPointerMove={() => { if (h.id !== now?.id) setAt(h.id) }} onClick={() => props.onPick(h.id)}>
                            {h.lead}<span className="m-row__b"><span className="m-row__t m-rowtitle">{h.title}</span>{h.note ? <span className="m-row__n m-note">{h.note}</span> : null}</span><IconNext />
                        </button>
                    </div>
                ))}
            </div>
            {props.foot}
        </div>
    )
}
