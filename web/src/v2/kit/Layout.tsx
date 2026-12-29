import { useRef, useState, type ReactNode, type SVGProps } from 'react'
import type { AgentState, LinkTarget } from '../api/model'
import { Avatar } from './Avatar'
import { IconButton } from './Controls'
import { IconBack } from './Icons'
import { A } from './links'
import { useBack, useBackName } from './Shell'
import { why } from './words'

/** The padded body of a scrolling page. One width, so the left edge does not move from page to page. */
export function Body(props: { children: ReactNode }) {
    return <div className="m-page">{props.children}</div>
}

/** Page title, one line: the title, its counts or one short note, one control. */
export function Head(props: { title: ReactNode; note?: ReactNode; stats?: StatOf[]; lead?: ReactNode; end?: ReactNode }) {
    return (
        <header className="m-head">
            {props.lead}
            <div className="m-head__t"><h1 className="m-title">{props.title}</h1>{props.stats ? <Stats list={props.stats} /> : null}{props.note ? <p className="m-note">{props.note}</p> : null}</div>
            {props.end}
        </header>
    )
}

/**
 * The whole top of a list page in one line (UI.md §6.5): back, title, counts, then search and filters, then one control.
 * Phone: two lines, the second one holds the search and the filters. `back` names the page above; it goes to the page before this one, or home.
 *
 *   <BarHead back={{ label: '我' }} title="定时" stats={[{ icon: IconRepeat, n: 47, label: '暂停' }]} end={<Button onClick={add}>新建</Button>}>
 *       <SearchBox … /><Pick look="pill" … />
 *   </BarHead>
 */
export function BarHead(props: { title: ReactNode; back?: { label: string }; lead?: ReactNode; stats?: StatOf[]; /** Counts that are controls (CountLinks), in the place of stats. */ counts?: ReactNode; note?: ReactNode; end?: ReactNode; children?: ReactNode }) {
    return (
        <header className="m-barhead">
            {props.back ? <BackIcon {...props.back} /> : null}
            {props.lead}
            <h1 className="m-title">{props.title}</h1>
            {props.stats ? <Stats list={props.stats} /> : null}{props.counts}
            {props.note ? <p className="m-note">{props.note}</p> : null}
            {props.children ? <div className="m-barhead__find">{props.children}</div> : null}
            {props.end ? <div className="m-barhead__end">{props.end}</div> : null}
        </header>
    )
}

function BackIcon(props: { label: string }) {
    const back = useBack(), name = useBackName(props.label)
    return <IconButton label={`回到${name}`} onClick={back}><IconBack /></IconButton>
}

/** A titled group. An empty group is left out by the page, not shown with 0. */
export function Section(props: { title: string; note?: ReactNode; end?: ReactNode; children: ReactNode }) {
    return (
        <section className="m-section">
            <div className="m-section__h"><h2 className="m-rowtitle">{props.title}</h2>{props.note ? <span className="m-note">{props.note}</span> : null}{props.end ? <span className="m-section__end">{props.end}</span> : null}</div>
            {props.children}
        </section>
    )
}

export function Cols(props: { side: ReactNode; children: ReactNode }) {
    return <div className="m-cols"><div>{props.children}</div><aside>{props.side}</aside></div>
}

export function Rows(props: { label: string; children: ReactNode }) {
    return <ul className="m-rows" aria-label={props.label}>{props.children}</ul>
}

export type StatOf = { icon: (p: SVGProps<SVGSVGElement>) => ReactNode; n: number | string; label: string; tone?: 'wait' | 'on'; big?: boolean }

/** A count as an icon and a number. `label` is its words: the tooltip, and what a screen reader says. 0 is not shown. */
export function Stat(props: StatOf) {
    const { icon: Icon, n, label } = props
    if (n === 0 || n === '') return null
    return <span className={`m-stat${props.big ? ' m-stat--big' : ''}`} data-tone={props.tone} title={`${label} ${n}`} role="img" aria-label={`${label} ${n}`}><Icon />{typeof n === 'number' ? n.toLocaleString() : n}</span>
}

export function Stats(props: { list: StatOf[]; big?: boolean }) {
    return <span className="m-stats1">{props.list.map((s) => <Stat key={s.label} {...s} big={props.big ?? s.big} />)}</span>
}

/**
 * One row, one line: who, what, then what the title does not say, cut where the line ends. Counts go to `stats`, a time
 * or a control to `end`. The whole row is one target (to or onClick); a row with its own control in `end` has none.
 * tall: on a phone the title may take a second line and the note goes (only for what the user must read to decide).
 */
export function Row(props: { title: ReactNode; note?: ReactNode; who?: string | null; state?: AgentState; lead?: ReactNode; stats?: StatOf[]; end?: ReactNode; to?: string | LinkTarget; onClick?: () => void; tall?: boolean; small?: boolean; label?: string; /** A control beside the line, not part of it. */ more?: ReactNode; /** The note matters: a phone and the side column show it under the title. */ noted?: boolean }) {
    const lead = props.lead ?? (props.who !== undefined ? <Avatar id={props.who} state={props.state} size={24} /> : null)
    const cls = `m-row${lead ? '' : ' m-row--plain'}${props.tall ? ' m-row--tall' : ''}${props.noted ? ' m-row--noted' : ''}`
    const body = <>{lead}<span className="m-row__b"><span className={`m-row__t${props.small ? ' m-small' : ' m-rowtitle'}`}>{props.title}</span>{props.note ? <span className="m-row__n m-note">{props.note}</span> : null}</span><span className="m-row__end m-note">{props.stats ? <Stats list={props.stats} /> : null}{props.end}</span></>
    return (
        <li className={props.more ? 'm-rowwith' : undefined}>{props.to ? <A to={props.to} className={cls} label={props.label}>{body}</A>
            : props.onClick ? <button type="button" className={cls} onClick={props.onClick} aria-label={props.label}>{body}</button>
                : <div className={cls}>{body}</div>}{props.more}</li>
    )
}

/** One setting: its name and its value next to each other, one line. A value that can change is its own control. */
export function SetRow(props: { title: string; children: ReactNode }) {
    return <li className="m-setrow"><span className="m-soft">{props.title}</span><span className="m-setrow__v">{props.children}</span></li>
}

export function KV(props: { items: [string, ReactNode][] }) {
    return <dl className="m-kv">{props.items.flatMap(([k, v]) => [<dt key={`${k}-k`}>{k}</dt>, <dd key={k}>{v}</dd>])}</dl>
}

export function Loading(props: { label: string; rows?: number }) {
    return <div className="m-skel" role="status" aria-label={props.label}>{Array.from({ length: props.rows ?? 6 }, (_, i) => <div key={i} />)}</div>
}

export function Empty(props: { title: string; children?: ReactNode }) {
    return <div className="m-empty"><p className="m-rowtitle">{props.title}</p>{props.children ? <p className="m-small">{props.children}</p> : null}</div>
}

/** An empty reading page: the words and one way on, in the middle of the page, near the box they talk about. */
export function Blank(props: { title: string; text: string; children?: ReactNode }) {
    return <div className="m-blank"><p className="m-heading">{props.title}</p><p className="m-soft">{props.text}</p>{props.children}</div>
}

/** A load or a write that failed: what, why in plain words, one button. No button for what is not there: another try cannot bring it back. again: what the button says when it does more than try once more. */
export function Fail(props: { what: string; error: unknown; onRetry?: () => void; again?: string }) {
    const missing = (props.error as { code?: string } | null)?.code === 'not_found'
    return (
        <div className="m-fail" role="alert"><span>{props.what}：{why(props.error)}。</span>
            {props.onRetry && (!missing || props.again) ? <button type="button" className="s-btn s-btn--secondary" onClick={props.onRetry}>{props.again ?? '重试'}</button> : null}</div>
    )
}

/**
 * Loading, failed and ready of one query, the same on every page. Stale data stays on screen while it refreshes, and so does
 * a failure: the page asks again by itself, and with grey lines at each of these the user would never see that it failed.
 * Only 重试 brings the grey lines back.
 */
export function Load<T>(props: { q: { data: T | undefined; isPending: boolean; isError: boolean; error: unknown; errorUpdateCount?: number; refetch: () => unknown }; what: string; rows?: number; children: (data: T) => ReactNode }) {
    const { q } = props, last = useRef<unknown>(null), [left, leave] = useState<unknown>(null)
    if (q.isError) last.current = q.error
    if (q.data !== undefined) return <>{props.children(q.data)}</>
    // The count is of this query: the same place may show another one by now.
    const failed = q.isError ? q.error : q.errorUpdateCount && last.current !== left ? last.current : null
    if (q.isError || failed) return <Fail what={`${props.what}没取到`} error={failed} onRetry={() => { leave(last.current); void q.refetch() }} />
    return <Loading label={`正在取${props.what}`} rows={props.rows} />
}
