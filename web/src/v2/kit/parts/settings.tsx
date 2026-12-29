import { inTwo } from '@/i18n/runtime'
import { useRef, useState, type ReactNode } from 'react'
import { Button, Field, TextButton } from '../Controls'
import { IconDown } from '../Icons'
import { A } from '../links'
import { toast } from '../Overlays'

/** Settings: the groups on the left, the open group next to them. A phone shows one of the two, so it passes one. */
export function SetFrame(props: { groups?: { to: string; label: string; current: boolean }[]; children: ReactNode }) {
    return (
        <div className={`m-setpage${props.groups ? '' : ' m-setpage--one'}`}>
            {props.groups ? <nav className="m-setnav" aria-label="设置分组">{props.groups.map((g) => <A key={g.to} to={g.to} current={g.current} replace>{g.label}</A>)}</nav> : null}
            <div className="m-setpage__in">{props.children}</div>
        </div>
    )
}

/**
 * One setting on one line: its name on the left, its control at the right edge. note: only what the user must know to
 * choose right; it is never cut, so on a narrow window it takes a second line. onOpen: the name opens `panel` under the line.
 */
export function SetLine(props: { title: ReactNode; note?: ReactNode; warn?: boolean; label?: string; onOpen?: () => void; open?: boolean; panel?: ReactNode; children?: ReactNode }) {
    const words = <span className="m-setline__w"><span className="m-rowtitle">{props.title}</span>{props.note ? <span className="m-note" data-warn={props.warn || undefined}>{props.note}</span> : null}</span>
    return (
        <li>
            <div className="m-setline">
                {props.onOpen ? <button type="button" className="m-setline__t" aria-expanded={!!props.open} aria-label={props.label} onClick={props.onOpen}><IconDown className="m-setline__chev" />{words}</button> : <div className="m-setline__t">{words}</div>}
                {props.children ? <div className="m-setline__end">{props.children}</div> : null}
            </div>
            {props.open ? <div className="m-setline__in">{props.panel}</div> : null}
        </li>
    )
}

/** On the network or not. */
export function Online(props: { on: boolean }) {
    return <span className="m-online" data-on={props.on || undefined}>{props.on ? '在线' : '不在线'}</span>
}

/** Name and value pairs inside an open line, and a value that is a control. */
export function Pairs(props: { items: (false | null | undefined | [name: string, value: ReactNode])[] }) {
    return <dl className="m-pairs">{props.items.flatMap((x) => (x ? [<div key={x[0]}><dt>{x[0]}</dt><dd>{x[1]}</dd></div>] : []))}</dl>
}

/** A value that must not be read over the shoulder. Hidden until the user asks, and hidden again on the next visit. */
export function Masked(props: { value: string; name: string }) {
    const [seen, setSeen] = useState(false)
    return <span className="m-masked"><span className="m-masked__v">{seen ? props.value || '（空）' : '••••••••'}</span><TextButton label={`${seen ? '遮住' : inTwo('显示', 'Show')} ${props.name}`} onClick={() => setSeen(!seen)}>{seen ? '遮住' : inTwo('显示', 'Show')}</TextButton></span>
}

/** A long text to read and change: as tall as the window lets it be. */
export function TextPage(props: { label: string; value: string; onChange: (v: string) => void }) {
    return <div className="m-textpage"><Field long {...props} /></div>
}

/** Said over a text that changed elsewhere while the user wrote: what happened, and the other text on demand. */
export function Moved(props: { now: string; children: ReactNode }) {
    const [look, setLook] = useState(false)
    return <div className="m-moved" role="alert"><p>{props.children} <TextButton onClick={() => setLook(!look)}>{look ? '收起那边的' : '看那边的'}</TextButton></p>{look ? <pre className="m-moved__now" aria-label="现在的内容">{props.now}</pre> : null}</div>
}

/** One line of text the user types and that stays hidden. */
export function SecretField(props: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
    return <label className="m-field"><span className="m-note">{props.label}</span><input type="password" autoComplete="off" spellCheck={false} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} /></label>
}

/**
 * A secret that is set by its value: the last characters show, a click opens an empty hidden field in its place. Enter or
 * leaving saves what was typed; empty or Esc leaves the old one. The whole secret is never on the page.
 */
export function SecretEdit(props: { label: string; tail: string | null; onSave: (next: string) => void }) {
    const [open, setOpen] = useState(false), [v, setV] = useState(''), drop = useRef(false)
    const end = () => { const next = v.trim(), save = !drop.current && next; drop.current = false; setOpen(false); setV(''); if (save) props.onSave(next) }
    if (!open) return <button type="button" className="m-val" aria-label={`${props.label}：${props.tail ? `末 4 位 ${props.tail}` : '还没填'}`} onClick={() => setOpen(true)}>{props.tail ? <span className="m-masked__v">••••{props.tail}</span> : <span className="m-note">还没填</span>}</button>
    return <input className="m-inline" type="password" autoComplete="off" spellCheck={false} autoFocus aria-label={props.label} placeholder={props.tail ? '粘贴新的，回车存下' : '粘贴，回车存下'} value={v} onChange={(e) => setV(e.target.value)} onBlur={end}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } if (e.key === 'Escape') { e.stopPropagation(); drop.current = true; e.currentTarget.blur() } }} />
}

/** Reads one text file. The page gets the text; the screen shows only the name of the file. */
export function FileButton(props: { label: string; accept: string; onText: (text: string, name: string) => void; onFail: () => void }) {
    const input = useRef<HTMLInputElement>(null)
    return (
        <>
            <Button onClick={() => input.current?.click()}>{props.label}</Button>
            <input ref={input} type="file" accept={props.accept} hidden aria-label={props.label} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) f.text().then((t) => props.onText(t, f.name), props.onFail) }} />
        </>
    )
}

/** A command to run in a terminal, as it is, with a button that copies it. */
export function Command(props: { text: string; label: string; /** Where to paste it, when that is no terminal. */ copied?: string }) {
    const copy = () => navigator.clipboard.writeText(props.text).then(() => toast(props.copied ?? '复制了，去那台机器的终端里粘贴'), () => toast('没复制上，选中文字再复制'))
    return <div className="m-cmd"><code tabIndex={0} aria-label={props.label}>{props.text}</code><Button small onClick={() => void copy()}>复制</Button></div>
}

/** Numbers in columns: one line a thing. */
export function Figures(props: { label: string; cols: string[]; rows: { name: string; cells: ReactNode[] }[] }) {
    return (
        <table className="m-figures" aria-label={props.label}>
            <thead><tr><th scope="col"><span className="m-sr">名字</span></th>{props.cols.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
            <tbody>{props.rows.map((r) => <tr key={r.name}><th scope="row">{r.name}</th>{r.cells.map((c, i) => <td key={props.cols[i]}>{c}</td>)}</tr>)}</tbody>
        </table>
    )
}
