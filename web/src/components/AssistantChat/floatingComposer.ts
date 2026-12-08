import { useLayoutEffect, type CSSProperties, type RefObject } from 'react'

/**
 * Desktop composer on the reading canvas (Spaces 7, v1.2.2): it floats over the bottom of the thread, with no band
 * behind it. The chat column under it must be `relative`. The wrapper ignores the pointer outside the composer box,
 * so the thread under its padding still scrolls and takes clicks.
 */
export const FLOATING_COMPOSER_CLASS = 'pointer-events-none absolute inset-x-0 bottom-0 z-20 px-6 pb-5 pt-1'

/** Bottom padding for a scroll area under the floating composer: its last line ends above the composer box. */
export function composerPadding(extra = '0px'): CSSProperties {
    return { paddingBottom: `calc(var(--composer-h, 0px) + ${extra})` }
}

/** Bottom offset for a control that floats above the composer (the jump-to-latest button). */
export function aboveComposer(extra = '0.75rem'): CSSProperties {
    return { bottom: `calc(var(--composer-h, 0px) + ${extra})` }
}

/**
 * Publishes the floating composer's height as `--composer-h` on its parent, the chat column. Scroll areas pad by it
 * (`composerPadding`), fade under it (`.social-composer-edge`) and lift their floating buttons above it (`aboveComposer`).
 */
export function useFloatingComposerHeight(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
    useLayoutEffect(() => {
        const element = ref.current
        const host = element?.parentElement
        if (!enabled || !element || !host) return
        const update = () => host.style.setProperty('--composer-h', `${Math.ceil(element.getBoundingClientRect().height)}px`)
        update()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
        observer?.observe(element)
        return () => {
            observer?.disconnect()
            host.style.removeProperty('--composer-h')
        }
    }, [ref, enabled])
}
