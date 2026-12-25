import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { hintOf } from './hints'
import { spaced } from './words'

type Tip = { el: HTMLElement; name: string; why: string | null }
const ASK = 'button, a[href], [role="button"], [role="menuitem"], [role="img"][aria-label], [title], [data-title]'
const WAIT = 350, AGAIN = 60
/** The eyes of an employee. */
const EYES: Record<string, string> = { wait: '睁着眼：在等你', busy: '眯着眼：在忙', done: '弯着眼：空着，或做完了', stuck: '黄圈：卡住了', off: '两个小点：暂停着，或不在线' }

/** What a control is called and what it does. Null: its words say all there is, and nothing of them is cut off. */
export function tipOf(el: HTMLElement): { name: string; why: string | null } | null {
    const seen = (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim(), title = el.dataset.title ?? el.getAttribute('title') ?? '', label = el.getAttribute('aria-label') ?? ''
    const name = title || label || seen, why = el.matches('.m-av') ? EYES[el.dataset.s ?? ''] ?? null : hintOf(label) ?? hintOf(title) ?? hintOf(seen)
    if (!name) return null
    // A row says its title already. A cut one is shown whole.
    if (!why && seen && (seen.includes(name) || (!title && el.matches('a[href]')))) return title && el.scrollWidth > el.clientWidth + 1 ? { name: title, why: null } : null
    return { name: seen && hintOf(seen) ? seen : name, why }
}

/**
 * One tip for the whole app: rest on a control, or reach it with Tab, and it says what it does. It takes the place of the tip of
 * the browser, which comes late and only has the name. Touch has no rest, so nothing shows there.
 */
export function Tips() {
    const [tip, setTip] = useState<Tip | null>(null), box = useRef<HTMLDivElement>(null), [at, setAt] = useState<{ left: number; top: number } | null>(null)
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined, on: HTMLElement | null = null, last = 0
        // The title stands aside while the pointer is here, or the browser shows its own as well.
        const giveBack = () => { if (on?.dataset.title !== undefined) { if (!on.hasAttribute('title')) on.setAttribute('title', on.dataset.title); delete on.dataset.title } }
        const off = () => { clearTimeout(timer); giveBack(); if (on) last = Date.now(); on = null; setTip(null); setAt(null) }
        const over = (from: EventTarget | null, wait: number) => {
            const el = from instanceof Element ? from.closest<HTMLElement>(ASK) : null
            if (el === on) return
            const warm = Date.now() - last < 400 || !!document.querySelector('.m-tip')
            off()
            if (!el || !el.closest('.m-app, .m-layer')) return
            on = el
            const t = el.getAttribute('title')
            if (t !== null) { el.dataset.title = t; el.removeAttribute('title') }
            timer = setTimeout(() => { if (on !== el || !el.isConnected) return; const said = tipOf(el); if (said) setTip({ el, ...said }) }, warm ? AGAIN : wait)
        }
        const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') over(e.target, WAIT) }
        const focus = (e: FocusEvent) => { if ((e.target as Element).matches?.(':focus-visible')) over(e.target, WAIT) }
        const key = (e: KeyboardEvent) => { if (e.key !== 'Tab') off() }
        const gone = (e: PointerEvent) => { if (!e.relatedTarget) off() }
        document.addEventListener('pointerover', move); document.addEventListener('pointerout', gone); document.addEventListener('focusin', focus)
        document.addEventListener('pointerdown', off, true); document.addEventListener('scroll', off, true); document.addEventListener('keydown', key, true); window.addEventListener('blur', off)
        return () => {
            off(); document.removeEventListener('pointerover', move); document.removeEventListener('pointerout', gone); document.removeEventListener('focusin', focus)
            document.removeEventListener('pointerdown', off, true); document.removeEventListener('scroll', off, true); document.removeEventListener('keydown', key, true); window.removeEventListener('blur', off)
        }
    }, [])
    useLayoutEffect(() => {
        const b = box.current
        if (!tip || !b) return
        const r = tip.el.getBoundingClientRect(), w = b.offsetWidth, h = b.offsetHeight, menu = tip.el.closest('.m-menu')?.getBoundingClientRect()
        // Beside a menu, or it covers the next line of it; else under the control, above it when there is no room.
        if (menu) return setAt({ left: menu.right + 8 + w <= innerWidth - 8 ? menu.right + 8 : Math.max(8, menu.left - w - 8), top: Math.max(8, Math.min(r.top + (r.height - h) / 2, innerHeight - h - 8)) })
        setAt({ left: Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)), top: r.bottom + 8 + h <= innerHeight - 8 ? r.bottom + 8 : Math.max(8, r.top - h - 8) })
    }, [tip])
    return createPortal(<div className="m-layer">{tip ? <div ref={box} role="tooltip" className="m-tip" data-on={at ? '' : undefined} style={at ?? undefined}><b>{spaced(tip.name)}</b>{tip.why ? <span>{spaced(tip.why)}</span> : null}</div> : null}</div>, document.body)
}
