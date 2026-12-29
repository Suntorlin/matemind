import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { IconBack, IconNext } from './Icons'
import { spaced } from './words'

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]'

/** Fingers, no mouse. */
const isTouch = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

/** Focus goes in on open, stays inside with Tab, and returns to where it was on close. Esc closes the top layer only. */
function useLayer(panel: RefObject<HTMLElement | null>, onClose: () => void) {
    const close = useRef(onClose)
    close.current = onClose
    useEffect(() => {
        const before = document.activeElement as HTMLElement | null
        const el = panel.current
        const first = el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>('[aria-selected="true"]') ?? el?.querySelector<HTMLElement>(FOCUSABLE) ?? el
        first?.focus({ preventScroll: true })
        // A button that turns disabled while it works drops the focus: Esc must still close the top layer.
        const lost = (e: globalThis.KeyboardEvent) => {
            if (e.key !== 'Escape' || document.activeElement !== document.body || ![...document.querySelectorAll('[data-v2-overlay]')].at(-1)?.contains(el)) return
            e.preventDefault(); close.current()
        }
        document.addEventListener('keydown', lost)
        // On a phone the focus in a text field brings the keyboard up again: nobody asked for it by closing a menu.
        return () => { document.removeEventListener('keydown', lost); if (before?.isConnected && !(isTouch() && before.matches('textarea, input'))) before.focus({ preventScroll: true }) }
    }, [panel])
    return (e: KeyboardEvent) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current(); return }
        const all = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
        if (e.key !== 'Tab' || !all.length) return
        const i = all.indexOf(document.activeElement as HTMLElement)
        if (e.shiftKey ? i <= 0 : i === all.length - 1) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus() }
    }
}

/** A dialog. Phone: a bottom sheet. `search`: opens at the top, for a search box with results. */
export function Sheet(props: { title: string; /** In the place of the title: a title that can be changed. */ head?: ReactNode; onClose: () => void; search?: boolean; foot?: ReactNode; children: ReactNode }) {
    const panel = useRef<HTMLDivElement>(null)
    const onKey = useLayer(panel, props.onClose)
    return createPortal(
        <div className={`m-layer m-scrim${props.search ? ' m-scrim--top' : ''}`} data-v2-overlay="" onPointerDown={(e) => { if (e.target !== e.currentTarget) return; /* A text that is being changed saves when it is left. */ (document.activeElement as HTMLElement | null)?.blur?.(); props.onClose() }}>
            <div ref={panel} className={`m-sheet${props.search ? ' m-sheet--search' : ''}`} role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} onKeyDown={onKey}>
                {props.search ? null : props.head ?? <h2 className="m-heading">{props.title}</h2>}
                {props.children}
                {props.foot ? <div className="m-sheet__foot">{props.foot}</div> : null}
            </div>
        </div>, document.body)
}

/** The strip under the clock of the phone, which the page keeps free (.m-app in kit.css). 0 in a browser. */
const safeTop = () => { const page = document.querySelector('.m-app'); return page ? parseFloat(getComputedStyle(page).paddingTop) || 0 : 0 }

/**
 * A menu next to its trigger. It stays inside the window and closes on Esc, a click outside, or a scroll of the page. On a phone a
 * scroll or another size of the page is the keyboard going away (opening the menu does that), so there it only finds its place anew.
 */
export function Menu(props: { trigger: RefObject<HTMLElement | null>; label: string; onClose: () => void; children: ReactNode }) {
    const panel = useRef<HTMLDivElement>(null)
    const onKey = useLayer(panel, props.onClose)
    // Until it is placed it is see-through, not visibility: hidden: a hidden panel cannot take the focus.
    const [at, setAt] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
    const up = useRef<boolean | null>(null), again = useRef(() => {})
    useLayoutEffect(() => {
        const p = panel.current
        if (!p) return
        const place = () => {
            const t = props.trigger.current?.getBoundingClientRect()
            if (!t) return
            const left = Math.max(16, Math.min(t.right - p.offsetWidth > 16 && t.left + p.offsetWidth > innerWidth - 16 ? t.right - p.offsetWidth : t.left, innerWidth - p.offsetWidth - 16))
            const h = p.offsetHeight, below = t.bottom + 4, edge = safeTop() + 16
            // The side is chosen once, on open: a list that shrinks while you type must not jump to the other side.
            up.current ??= below + h > innerHeight - 16 && t.top - h - 4 > edge
            const fits = up.current ? t.top - h - 4 >= edge : below + h <= innerHeight - 16
            setAt(up.current && fits ? { left, bottom: innerHeight - t.top + 4 } : up.current ? { left, top: edge } : { left, top: fits ? below : Math.max(edge, innerHeight - h - 16) })
        }
        again.current = place
        place()
        if (typeof ResizeObserver === 'undefined') return
        const ro = new ResizeObserver(place)
        ro.observe(p)
        return () => ro.disconnect()
    }, [props.trigger])
    const close = useRef(props.onClose)
    close.current = props.onClose
    useEffect(() => {
        // The target of a resize is the window, which is not in the document and is no Node.
        const out = (e: Event) => { const n = e.target instanceof Node ? e.target : null; if (!panel.current?.contains(n) && !props.trigger.current?.contains(n)) close.current() }
        const moved = isTouch() ? () => again.current() : out, view = isTouch() ? window.visualViewport : null
        document.addEventListener('pointerdown', out, true); document.addEventListener('scroll', moved, true); window.addEventListener('resize', moved); view?.addEventListener('resize', moved)
        return () => { document.removeEventListener('pointerdown', out, true); document.removeEventListener('scroll', moved, true); window.removeEventListener('resize', moved); view?.removeEventListener('resize', moved) }
    }, [props.trigger])
    const arrows = (e: KeyboardEvent) => {
        onKey(e)
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        const all = [...(panel.current?.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"]') ?? [])]
        if (!all.length) return
        e.preventDefault()
        const i = all.indexOf(document.activeElement as HTMLElement)
        all[(i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + all.length) % all.length].focus()
    }
    return createPortal(
        <div ref={panel} className="m-layer m-menu" data-v2-overlay="" aria-label={props.label} tabIndex={-1} onKeyDown={arrows} style={at ?? { opacity: 0 }}>{props.children}</div>, document.body)
}

export type MenuEntry = { label: string; icon?: ReactNode; end?: ReactNode; onPick?: () => void; /** A second list, in the place of the first. */ sub?: MenuEntry[]; /** Starts a new group. */ gap?: boolean; danger?: boolean }
export type Point = { x: number; y: number }
/** What a right click, a long press or 「更多」 opens: short actions, the common ones first. at: the pointer, or the button. */
export function ContextMenu(props: { at: Point | HTMLElement; label: string; items: MenuEntry[]; onClose: () => void }) {
    const { at } = props, [into, setInto] = useState<MenuEntry | null>(null)
    const trigger = useRef(at instanceof HTMLElement ? at : { getBoundingClientRect: () => ({ left: at.x, right: at.x, top: at.y, bottom: at.y - 4 }), contains: () => false } as unknown as HTMLElement)
    const row = (m: MenuEntry) => (
        <button key={m.label} type="button" role="menuitem" className={`m-menu__item m-act${m.gap ? ' m-act--gap' : ''}${m.danger ? ' m-act--bad' : ''}`} onClick={() => { if (m.sub) setInto(m); else { props.onClose(); m.onPick?.() } }}>
            {m.icon}<span className="m-menu__b">{m.label}</span>{m.sub ? <IconNext /> : m.end ? <span className="m-note">{m.end}</span> : null}
        </button>
    )
    return (
        <Menu trigger={trigger} label={props.label} onClose={props.onClose}>
            <div role="menu" aria-label={into?.label ?? props.label}>
                {into ? <button type="button" className="m-menu__item m-act m-soft" onClick={() => setInto(null)}><IconBack /><span className="m-menu__b">{into.label}</span></button> : null}
                {(into?.sub ?? props.items).map(row)}
            </div>
        </Menu>
    )
}

/* ---------------------------------------------------------------- toasts */
export type ToastAction = { label: string; run: () => void }
type Toast = { id: number; text: string; actions: ToastAction[] }
let current: Toast | null = null, timer: ReturnType<typeof setTimeout> | undefined
const subs = new Set<() => void>()
const set = (t: Toast | null) => { current = t; subs.forEach((f) => f()) }

/** One line about what just happened, with 撤回 when it can be undone. A new toast replaces the old one. */
export function toast(text: string, ...actions: ToastAction[]) {
    clearTimeout(timer)
    set({ id: Date.now(), text: spaced(text), actions })
    timer = setTimeout(() => set(null), actions.length ? 10_000 : 5_000)
}
/** A click is answered in a tenth of a second. After this long the user gets to know that it was heard. */
const HEARD_MS = 1_500
/** For a button that says nothing by itself: while the server is silent, one line says so, until the work is over. */
export async function untilDone<T>(work: Promise<T>): Promise<T> {
    let mine: Toast | null = null
    const late = setTimeout(() => { clearTimeout(timer); set(mine = { id: Date.now(), text: '点到了，在等服务器回应', actions: [] }) }, HEARD_MS)
    try { return await work } finally { clearTimeout(late); if (mine && current === mine) set(null) }
}
export const clearToast = () => { clearTimeout(timer); set(null) }

export function Toaster() {
    const t = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => current, () => null)
    return createPortal(<div className="m-layer" role="status">{t ? <div key={t.id} className="m-toast"><span>{t.text}</span>{(t.actions.length ? t.actions : [{ label: '好', run: () => {} }]).map((a) => <button key={a.label} type="button" onClick={() => { clearToast(); a.run() }}>{a.label}</button>)}</div> : null}</div>, document.body)
}
