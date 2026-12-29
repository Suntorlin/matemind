import { useId, useState, type ReactNode } from 'react'
import type { AgentState } from '../../api/model'
import { Avatar } from '../Avatar'
import { Button, IconButton, InlineEdit, TextButton } from '../Controls'
import { IconCheck, IconDone, IconDown, IconJoin, IconMore, IconPin, IconPlus } from '../Icons'
import { Stat } from '../Layout'
import { A } from '../links'
import { plain } from '../words'
import { PlainText } from './items'

const FACES = 3
/** Several employees in the place of one. The first one stands on top. */
export function FaceStack(props: { of: { id: string | null; state?: AgentState }[] }) {
    const more = props.of.length - FACES
    return <span className="m-facestack">{props.of.slice(0, FACES).map((f, i) => <Avatar key={`${f.id}${i}`} id={f.id} state={f.state} size={24} />)}{more > 0 ? <span className="m-note m-num">+{more}</span> : null}</span>
}

/**
 * Several items that are one thing, in one row: who, its name, how many are in. A click goes in, as on every other row (to:
 * the part that needs the user most, or the summary); the button at its end, or →, opens the parts under it.
 * narrow: the row of a WorkList. current: one of its parts is open on the page. picked: the list is in 多选; then the row ticks all of them.
 */
export function BunchRow(props: { id: string; to: string; faces: { id: string | null; state?: AgentState }[]; title: string; note?: ReactNode; n?: number; of?: number; /** In the place of n/of. */ count?: ReactNode; end?: ReactNode; pinned?: boolean; narrow?: boolean; current?: boolean; open: boolean; onFlip: () => void; onMore?: (from: HTMLElement) => void; picked?: boolean | 'mixed'; onPick?: () => void; children: ReactNode }) {
    const id = useId(), { open, narrow } = props
    const count = props.count ?? <Stat icon={IconDone} n={`${props.n}/${props.of}`} label="做完或交了" />
    const flip = <button type="button" className="m-iconbtn m-bunch__f" aria-expanded={open} aria-controls={id} aria-label={open ? `收起：${props.title}` : `看里面几份：${props.title}`} title={open ? '收起' : '看里面几份'} onClick={props.onFlip}><IconDown className={open ? 'm-chev m-chev--up' : 'm-chev'} /></button>
    const title = <span className={narrow ? 'm-clamp1' : 'm-row__t m-rowtitle'} title={props.title}>{props.title}</span>
    return (
        <li className="m-bunch">
            {props.onPick ? (
                <div className="m-rowwith">
                    <button type="button" role="checkbox" aria-checked={props.picked ?? false} className="m-listrow" onClick={props.onPick}><span className="m-tick" data-on={props.picked || undefined}>{props.picked === true ? <IconCheck /> : null}</span><span className="m-clamp1" title={props.title}>{props.title}</span><span className="m-note">{count}</span></button>
                    {flip}
                </div>
            ) : (
                <div className="m-listli m-bunch__h" data-row={props.id} onKeyDown={(e) => { if (e.key === (open ? 'ArrowLeft' : 'ArrowRight') && !e.metaKey && !e.altKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); props.onFlip() } }}>
                    <A to={props.to} className={`${narrow ? 'm-listrow' : 'm-row'} m-bunch__b`} current={props.current}>
                        <FaceStack of={props.faces} />
                        {narrow ? title : <span className="m-row__b">{title}{props.note ? <span className="m-row__n m-note">{props.note}</span> : null}</span>}
                        <span className={`m-note ${narrow ? 'm-listrow__end' : 'm-row__end'}`}>{props.pinned ? <IconPin role="img" aria-hidden={false} aria-label="置顶" /> : null}{count}{props.end}</span>
                    </A>
                    {props.onMore ? <button type="button" className="m-iconbtn m-listmore" aria-label={`更多：${props.title}`} onClick={(e) => props.onMore!(e.currentTarget)}><IconMore /></button> : null}
                    {flip}
                </div>
            )}
            {open ? <ul id={id} className="m-rows m-bunch__in" aria-label={`${props.title}，里面几份`}>{props.children}</ul> : null}
        </li>
    )
}

/** At the end of a row that stands alone: the thing it is a part of. */
export function PartOf(props: { children: string }) {
    return <span className="m-partof" title={`属于「${props.children}」`}><IconJoin /><span className="m-sr">属于：</span><span className="m-clamp1">{props.children}</span></span>
}

/** Parts of the plan that will be one thing: its name, which can be changed, and 拆开; the parts stand under it. */
export function Whole(props: { title: string; onTitle: (t: string) => void; onApart: () => void; children: ReactNode }) {
    return (
        <li className="m-whole" aria-label={`一件事：${props.title}`}>
            <div className="m-whole__h"><IconJoin /><div className="m-rowtitle"><InlineEdit wrap value={props.title} label="这件事的名字" onSave={props.onTitle} /></div><TextButton label={`拆开「${props.title}」`} onClick={props.onApart}>拆开</TextButton></div>
            <ul className="m-rows" aria-label={props.title}>{props.children}</ul>
        </li>
    )
}

/** Under the parts of the plan: several of them can be one thing. */
export function JoinLine(props: { onClick: () => void }) {
    return <div className="m-joinline"><TextButton onClick={props.onClick}><IconJoin />合成一件事</TextButton></div>
}

/**
 * What goes along when the work starts: said in words, and older items to tick. Nothing to say or to tick: no line.
 * past: a finished thing it seems to go on with. That is asked here; not answered = it is a new one.
 */
export function Carries(props: { says?: string; past?: { title: string; onGoOn: () => void }; options: { id: string; title: string; on: boolean }[]; onFlip: (id: string) => void }) {
    const along = !!props.says || !!props.options.length
    if (!along && !props.past) return null
    return (
        <div className="m-carries m-note" role="group" aria-label="带上什么">
            {props.past ? <span className="m-past"><span>要接着做完的「{props.past.title}」吗？不选就是新的一件</span><Button small onClick={props.past.onGoOn}>接着那件做</Button></span> : null}
            {along ? <span>{props.says || props.options.some((o) => o.on) ? '带上：' : '可以带上：'}{props.says}</span> : null}
            {props.options.map((o) => <button key={o.id} type="button" className="m-carry" aria-pressed={o.on} title={o.on ? `不带「${o.title}」` : `带上「${o.title}」的结论`} onClick={() => props.onFlip(o.id)}>{o.on ? <IconCheck /> : <IconPlus />}<span className="m-clamp1">{o.title}</span></button>)}
        </div>
    )
}

/** Under the words of the user: what went along with them, one line. A click shows all of it. */
export function WentAlong(props: { text: string }) {
    const [open, setOpen] = useState(false), id = useId(), line = plain(props.text, 200), first = /^.*?[。！？!?]/.exec(line)?.[0] ?? line
    return (
        <div className="m-along">
            <button type="button" className="m-note" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}><span className="m-clamp1">带上了：{first.replace(/。$/, '')}</span><IconDown className={open ? 'm-chev m-chev--up' : 'm-chev'} /></button>
            {open ? <div id={id} className="m-small"><PlainText>{props.text}</PlainText></div> : null}
        </div>
    )
}

/** A value that opens what stands behind it, under it. */
export function OpenLine(props: { open: boolean; onFlip: () => void; count: string; children: string }) {
    return <button type="button" className="m-openline" aria-expanded={props.open} onClick={props.onFlip} title={props.children}><span className="m-clamp1">{props.children}</span><Stat icon={IconDone} n={props.count} label="做完或交了" /><IconDown className={props.open ? 'm-chev m-chev--up' : 'm-chev'} /></button>
}

/** Who has another part of the same thing: how it stands, and under it what came out last. */
export function Half(props: { who: string | null; state?: AgentState; name: string; title: string; status: string; last?: string; to: string }) {
    return (
        <li><A to={props.to} className="m-half" label={`${props.name}，${props.title}，${props.status}`}>
            <Avatar id={props.who} state={props.state} size={24} />
            <span className="m-row__b" title={props.title}><span className="m-row__t m-small">{props.name}</span><span className="m-row__n m-note">{props.status}</span></span>
            {props.last ? <span className="m-note m-clamp1" title={props.last}>{props.last}</span> : null}
        </A></li>
    )
}
