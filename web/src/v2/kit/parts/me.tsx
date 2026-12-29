import { inTwo } from '@/i18n/runtime'
import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type SVGProps } from 'react'
import type { AgentState } from '../../api/model'
import { Avatar } from '../Avatar'
import { IconClock, IconDown, IconMore } from '../Icons'
import { Stat, Stats, type StatOf } from '../Layout'
import { A } from '../links'

const line = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const
export const IconMachine = (p: SVGProps<SVGSVGElement>) => <svg {...line} {...p}><rect x="4" y="5" width="16" height="11" rx="2" /><path d="M2 20h20" /></svg>
/** 交班: what the night did. */
export const IconNight = (p: SVGProps<SVGSVGElement>) => <svg {...line} {...p}><path d="M20 14.500A8.500 8.500 0 119.500 4a7 7 0 0010.500 10.500z" /></svg>
/** 遗留问题: a thing somebody left open. */
export const IconLeft = (p: SVGProps<SVGSVGElement>) => <svg {...line} {...p}><path d="M5 21V4M5 5h13l-3 4 3 4H5" /></svg>

/** On or off, one click. The picture says which; the words are for a screen reader and the tooltip. */
export function Switch(props: { on: boolean; label: string; /** What off is called here, when it is no pause. */ off?: string; busy?: boolean; onChange: (on: boolean) => void }) {
    return <button type="button" role="switch" aria-checked={props.on} aria-label={props.label} title={props.on ? '开着' : props.off ?? inTwo('暂停', 'Paused')} className="m-switch" disabled={props.busy} onClick={() => props.onChange(!props.on)}><i aria-hidden="true" /></button>
}

/** Places to go: an icon, a name and its counts, one line each. Four columns, so all of them show at a glance. */
export function Doors(props: { label: string; children: ReactNode }) {
    return <ul className="m-doors" aria-label={props.label}>{props.children}</ul>
}

/** Two to four choices that all show at once, all as wide as the widest. The track shows 32 high, each choice takes a click over 44. Arrow keys move the choice. */
export function Segments<T extends string>(props: { label: string; value: T; options: { value: T; label: string }[]; onPick: (value: T) => void }) {
    const box = useRef<HTMLDivElement>(null)
    const move = (e: KeyboardEvent) => {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
        if (!step) return
        e.preventDefault()
        const n = props.options.length, i = (props.options.findIndex((o) => o.value === props.value) + step + n) % n
        props.onPick(props.options[i].value)
        box.current?.querySelectorAll('button')[i]?.focus()
    }
    return (
        <div ref={box} role="radiogroup" aria-label={props.label} className="m-seg" style={{ '--n': props.options.length, '--i': props.options.findIndex((o) => o.value === props.value) } as CSSProperties} onKeyDown={move}>
            {props.options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={o.value === props.value} tabIndex={o.value === props.value ? 0 : -1} onClick={() => props.onPick(o.value)}>{o.label}</button>)}
        </div>
    )
}

/**
 * One line with values you change in place. Row is one target, so it cannot hold them: here the words open the thing,
 * and `value` and `end` are controls of their own. who null = nobody was named.
 */
export function ControlRow(props: { who?: string | null; state?: AgentState; title: ReactNode; note?: ReactNode; /** What the user has to know of this line: a long title gives way to it. Second: the same on a phone. */ flag?: [wide: string, narrow: string]; label?: string; onOpen: () => void; value?: ReactNode; end?: ReactNode; quiet?: boolean; /** Just made: it shows itself for a moment. */ fresh?: boolean; /** What a right click and a long press on the row are about (useRowMenu). */ id?: string; /** 「更多」 under the pointer. */ onMore?: (from: HTMLElement) => void; children?: ReactNode }) {
    return (
        <li data-row={props.id}>
            <div className={`m-crow${props.quiet ? ' m-crow--quiet' : ''}${props.fresh ? ' m-crow--fresh' : ''}`}>
                {props.who === undefined ? null : props.who === null ? <span className="m-nobody" role="img" aria-label="没指定员工" title="没指定员工" /> : <Avatar id={props.who} state={props.state} size={24} />}
                <button type="button" className="m-crow__open" onClick={props.onOpen} aria-label={props.label}><span className="m-row__t m-rowtitle">{props.title}</span>{props.flag ? <span className="m-crow__flag m-note"><span className="m-desk-only">{props.flag[0]}</span><span className="m-phone-only">{props.flag[1]}</span></span> : null}{props.note ? <span className="m-row__n m-note">{props.note}</span> : null}</button>
                {props.onMore ? <button type="button" className="m-iconbtn m-crow__more" aria-label="更多" aria-haspopup="menu" onClick={(e) => props.onMore!(e.currentTarget)}><IconMore /></button> : null}
                {props.value ? <div className="m-crow__value">{props.value}</div> : null}
                {props.end !== undefined ? <div className="m-crow__end">{props.end}</div> : null}
            </div>
            {props.children}
        </li>
    )
}

/** A line that opens in place. Native details, so the keyboard and find-in-page work. */
export function Fold(props: { title: ReactNode; /** An icon in the place of the face. */ lead?: ReactNode; note?: ReactNode; who?: string | null; state?: AgentState; stats?: StatOf[]; end?: ReactNode; open?: boolean; children: ReactNode }) {
    const lead = props.who !== undefined ? <Avatar id={props.who} state={props.state} size={24} /> : props.lead ?? null
    return (
        <details className="m-fold" open={props.open}>
            <summary className={`m-row${lead ? '' : ' m-row--plain'}`}>{lead}<span className="m-row__b"><span className="m-row__t m-rowtitle">{props.title}</span>{props.note ? <span className="m-row__n m-note">{props.note}</span> : null}</span><span className="m-row__end m-note">{props.stats ? <Stats list={props.stats} /> : null}{props.end}<IconDown className="m-fold__chev" /></span></summary>
            <div className={`m-fold__in${lead ? ' m-fold__in--lead' : ''}`}>{props.children}</div>
        </details>
    )
}

/** 20 lines or fewer show all; of more, the first 15 and then the rest (UI.md §6.6). */
export function Cut<T>(props: { items: T[]; all?: boolean; two?: boolean; label: string; unit: string; children: (item: T) => ReactNode }) {
    const [more, setMore] = useState(false), long = !more && !props.all && props.items.length > 20
    return (
        <>
            <ul className={`m-rows${props.two ? ' m-rows--two' : ''}`} aria-label={props.label}>{(long ? props.items.slice(0, 15) : props.items).map(props.children)}</ul>
            {long ? <button type="button" className="m-link" onClick={() => setMore(true)}>{`还有 ${props.items.length - 15} ${props.unit} ›`}</button> : null}
        </>
    )
}

/** Machines or accounts on one line: how many work, then each by name. Phone: only how many. */
export function Gear(props: { icon: StatOf['icon']; label: string; items: { id: string; name: string; ok: boolean; title: string }[] }) {
    const ok = props.items.filter((x) => x.ok).length
    if (!props.items.length) return null
    return <div className="m-gear" data-dense=""><Stat icon={props.icon} n={`${ok}/${props.items.length}`} label={props.label} tone={ok ? 'on' : 'wait'} />{props.items.map((x) => <span key={x.id} className="m-gear__i" data-ok={x.ok ? '' : undefined} title={x.title}>{x.name}<span className="m-sr">，{x.title}</span></span>)}</div>
}

/** Quiet actions on one line. */
export function Links(props: { children: ReactNode }) {
    return <div className="m-links">{props.children}</div>
}

/** Long text as it was written, line breaks kept. */
export function Verbatim(props: { children: ReactNode }) {
    return <div className="m-verbatim" tabIndex={0}>{props.children}</div>
}

/** Holds the shared gallery components, which bring their own type and spacing. */
export function Shared(props: { children: ReactNode }) {
    return <div className="m-shared">{props.children}</div>
}

/** The gallery wall: prints in columns. The prints themselves are the shared gallery components. */
export function PosterWall(props: { children: ReactNode }) {
    return <div className="m-posters">{props.children}</div>
}

/** The bar over one work: back to the wall, then ‹ 第 n 件，共 m 件 ›. */
export function WorkBar(props: { back: ReactNode; children?: ReactNode }) {
    return <div className="m-workbar">{props.back}<div className="m-pager">{props.children}</div></div>
}

/* ------------------------------------------------------------- 任务总览 */
/** Counts you can click. Each is one target; 0 is not shown. */
export function CountLinks(props: { label: string; items: (StatOf & { onClick: () => void })[] }) {
    return <div className="m-counts" role="group" aria-label={props.label}>{props.items.filter((x) => x.n !== 0).map(({ onClick, ...s }) => <button key={s.label} type="button" className="m-count1" aria-label={`${s.label} ${s.n}`} title={s.label} onClick={onClick}><Stat {...s} big /></button>)}</div>
}

/** The overview: the table is the page, the 7 days and the oldest question stand next to it. */
export function Board(props: { side: ReactNode; children: ReactNode }) {
    return <div className="m-board"><div className="m-board__side">{props.side}</div><div className="m-board__main">{props.children}</div></div>
}

export type PairDay = { key: number; label: string; a: number; b: number }

/** Pairs of columns, a day each, every column with its number. Two inks of the kit, one axis, the names on top. */
export function PairColumns(props: { title: string; names: [a: string, b: string]; note?: { text: string; more: string }; days: PairDay[] }) {
    const { days, names, note } = props, max = Math.max(1, ...days.flatMap((d) => [d.a, d.b]))
    const sum = (k: 'a' | 'b') => days.reduce((n, d) => n + d[k], 0)
    const col = (v: number, k: 'a' | 'b') => <span className="m-pair__c"><span className="m-pair__n">{v || ''}</span><i data-k={k} style={{ height: v ? Math.max(2, Math.round((v / max) * 72)) : 0 }} /></span>
    return (
        <figure className="m-pair">
            <figcaption><h2 className="m-rowtitle">{props.title}</h2><span className="m-pair__k" data-k="a">{names[0]} {sum('a')}</span><span className="m-pair__k" data-k="b">{names[1]} {sum('b')}</span></figcaption>
            <div className="m-pair__plot" aria-hidden="true">{days.map((d) => <div key={d.key} className="m-pair__d" title={`${d.label}：${names[0]} ${d.a}，${names[1]} ${d.b}`}><div>{col(d.a, 'a')}{col(d.b, 'b')}</div><span className="m-note">{d.label}</span></div>)}</div>
            {note ? <details className="m-pair__why m-note"><summary title={note.more}>{note.text}<IconDown /></summary>{note.more}</details> : null}
            <table className="m-sr"><caption>{props.title}</caption><thead><tr><th>哪天</th><th>{names[0]}</th><th>{names[1]}</th></tr></thead><tbody>{days.map((d) => <tr key={d.key}><td>{d.label}</td><td>{d.a}</td><td>{d.b}</td></tr>)}</tbody></table>
        </figure>
    )
}

export type LoadCol = { key: string; label: string; icon?: StatOf['icon']; tone?: 'wait' }
export type LoadRow = { id: string; name: string; to: string; state?: AgentState; cells: number[]; last: string; load: number }

/**
 * One line of 44 for each person: name, counts, last activity, load. The heads sort. The whole line opens the person.
 * Phone: the face, the name and the counts that are not 0, each with its icon.
 */
export function LoadTable(props: { label: string; first: string; cols: LoadCol[]; last: string; load: string; rows: LoadRow[]; sort: { key: string; down: boolean }; onSort: (key: string) => void }) {
    const { cols, rows, sort } = props, max = Math.max(1, ...rows.map((r) => r.load))
    const head = (key: string, label: string, Icon?: StatOf['icon'], cls?: string) => (
        <th key={key} scope="col" className={cls} aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined}><button type="button" onClick={() => props.onSort(key)}>{Icon ? <Icon /> : null}{label}<IconDown className="m-load__dir" /></button></th>
    )
    return (
        <table className="m-load" aria-label={props.label}>
            <thead><tr>{head('name', props.first, undefined, 'm-load__who')}{cols.map((c) => head(c.key, c.label, c.icon))}{head('last', props.last, IconClock, 'm-load__when')}{head('load', props.load, undefined, 'm-load__bar')}</tr></thead>
            <tbody>
                {rows.map((r) => (
                    <tr key={r.id} data-dense="">
                        <th scope="row"><A to={r.to}><Avatar id={r.id} state={r.state} size={24} /><span>{r.name}</span></A></th>
                        {cols.map(({ icon: Icon, label, tone }, i) => <td key={label} data-zero={r.cells[i] ? undefined : ''} data-tone={r.cells[i] ? tone : undefined} title={`${label} ${r.cells[i]}`}>{Icon ? <Icon /> : null}{r.cells[i] ? r.cells[i].toLocaleString() : <><span aria-hidden="true">–</span><span className="m-sr">0</span></>}</td>)}
                        <td className="m-load__last">{r.last || '–'}</td>
                        <td className="m-load__bar"><span><span className="m-load__track" aria-hidden="true">{r.load ? <i style={{ width: `${(r.load / max) * 100}%` }} /> : null}</span>{r.load || <span aria-hidden="true">–</span>}</span></td>
                    </tr>
                ))}
            </tbody>
        </table>
    )
}

/** People with nothing to count, on one line. */
export function Faces(props: { label: string; people: { id: string; name: string; to: string }[] }) {
    return <div className="m-faces" data-dense="" role="group" aria-label={props.label}><span className="m-note">{props.label}</span>{props.people.map((p) => <A key={p.id} to={p.to}><Avatar id={p.id} size={24} />{p.name}</A>)}</div>
}
