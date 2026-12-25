import { lazy, Suspense, type ComponentProps, type PointerEvent, type ReactNode } from 'react'
import { useLongPress } from '@/hooks/useLongPress'
import { IconButton } from '../Controls'
import { IconDown, IconNext, IconX } from '../Icons'
import { Loading } from '../Layout'
import { A } from '../links'

// xterm, the diff viewer and the highlighter are large. Each comes when it is first shown.
const Terminal = lazy(() => import('../Terminal')), Diff = lazy(() => import('../Diff')), Code = lazy(() => import('../Code'))
export type { Terminal as TerminalHandle } from '@xterm/xterm'
export const TerminalScreen = (p: ComponentProps<typeof Terminal>) => <Suspense fallback={<Loading label="正在打开终端" />}><Terminal {...p} /></Suspense>
export const DiffText = (p: ComponentProps<typeof Diff>) => <Suspense fallback={<Loading label="正在打开改动" rows={10} />}><Diff {...p} /></Suspense>
export const CodeText = (p: ComponentProps<typeof Code>) => <Suspense fallback={<Loading label="正在打开文件" rows={10} />}><Code {...p} /></Suspense>

/** 终端和文件: one line on top, the rest is the tool. */
export function ToolFrame(props: { head: ReactNode; hidden?: boolean; children: ReactNode }) {
    return <div className="m-tools" hidden={props.hidden}>{props.head}<div className="m-tools__in">{props.children}</div></div>
}

/** One part of the page. fill: it takes all the room and scrolls by itself. A hidden one stays as it is: a terminal goes on while the user looks at a file. */
export function ToolPart(props: { hidden?: boolean; fill?: boolean; children: ReactNode }) {
    return <div className={`m-toolpart${props.fill ? ' m-toolpart--fill' : ''}`} hidden={props.hidden}>{props.children}</div>
}

/** The terminal: what is going on in one line, the screen, and on a phone the keys its keyboard does not have. */
export function TerminalBox(props: { state: ReactNode; end?: ReactNode; keys?: ReactNode; children: ReactNode }) {
    return <div className="m-term"><div className="m-term__top"><span role="status">{props.state}</span>{props.end}</div><div className="m-term__box">{props.children}</div>{props.keys}</div>
}

export type Key = { label: string; name: string; /** What it sends. None: it stays down for the next key. */ send?: string; hold?: 'ctrl' | 'alt'; /** A long press sends this one. */ more?: { send: string; name: string } }
export function KeyPad(props: { rows: Key[][]; down: 'ctrl' | 'alt' | null; disabled: boolean; onSend: (text: string) => void; onHold: (key: 'ctrl' | 'alt') => void }) {
    return <div className="m-keys" role="group" aria-label="常用键">{props.rows.map((row, i) => <div key={i}>{row.map((k) => <KeyButton key={k.label} k={k} down={!!k.hold && props.down === k.hold} disabled={props.disabled} onSend={props.onSend} onHold={props.onHold} />)}</div>)}</div>
}

function KeyButton(props: { k: Key; down: boolean; disabled: boolean; onSend: (text: string) => void; onHold: (key: 'ctrl' | 'alt') => void }) {
    const { k } = props, press = () => (k.hold ? props.onHold(k.hold) : props.onSend(k.send ?? ''))
    const { more } = k, held = useLongPress({ onLongPress: () => { if (more) props.onSend(more.send) }, onClick: press, disabled: props.disabled })
    // The keyboard of the phone stays open: the button must not take the focus.
    const keep = (e: PointerEvent) => { if (e.pointerType === 'touch') e.preventDefault() }
    return <button type="button" {...(more ? held : { onClick: press })} onPointerDown={keep} onMouseDown={(e) => { e.preventDefault(); if (more) held.onMouseDown(e) }} disabled={props.disabled} aria-pressed={k.hold ? props.down : undefined} aria-label={k.name} title={more ? `${k.name}，长按是${more.name}` : k.name}>{k.label}</button>
}

/** One line of a tree. depth: how far in it stands. */
export function TreeRow(props: { name: string; depth: number; open?: boolean; to?: string; onClick?: () => void; icon?: ReactNode }) {
    const inside = <>{props.to ? <span className="m-tree__gap" /> : props.open ? <IconDown /> : <IconNext />}{props.icon}<span className="m-clamp1">{props.name}</span></>, style = { paddingInlineStart: 8 + props.depth * 16 }
    return props.to ? <span className="m-tree" style={style}><A to={props.to}>{inside}</A></span> : <span className="m-tree" style={style}><button type="button" aria-expanded={!!props.open} onClick={props.onClick}>{inside}</button></span>
}
export const TreeNote = (props: { depth: number; children: ReactNode }) => <p className="m-note m-tree__note" style={{ paddingInlineStart: 32 + props.depth * 16 }}>{props.children}</p>

/** Lines added and taken away. */
export function LineCount(props: { added: number; removed: number }) {
    return <span className="m-lines">{props.added ? <span data-k="add" aria-label={`加了 ${props.added} 行`}>+{props.added}</span> : null}{props.removed ? <span data-k="del" aria-label={`去掉 ${props.removed} 行`}>−{props.removed}</span> : null}</span>
}

/** An address the user types. Enter opens it. */
export function AddressBar(props: { value: string; onChange: (v: string) => void; onOpen: () => void; children?: ReactNode }) {
    return (
        <form className="m-address" onSubmit={(e) => { e.preventDefault(); props.onOpen() }}>
            <span className="m-search"><input type="text" inputMode="url" enterKeyHint="go" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={props.value} placeholder="http://localhost:3000" aria-label="网址" onChange={(e) => props.onChange(e.target.value)} />{props.value ? <IconButton label="清掉网址" onClick={() => props.onChange('')}><IconX /></IconButton> : null}</span>
            {props.children}
        </form>
    )
}
export const PageBox = (props: { children: ReactNode }) => <div className="m-pagebox">{props.children}</div>
/** A page of the work, in the page. It is drawn on white, as a browser does. */
export const PageFrame = (props: { src: string; title: string }) => <iframe className="m-pageframe" src={props.src} title={props.title} />
export const Picture = (props: { src: string; name: string }) => <img className="m-picture" src={props.src} alt={props.name} />
