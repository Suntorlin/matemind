import * as React from 'react'
import { cn } from '@/lib/utils'

type Edge = 'none' | 'start' | 'end' | 'both'

function edgeOf(element: HTMLElement): Edge {
    const max = element.scrollWidth - element.clientWidth
    if (max <= 1) return 'none'
    const atStart = element.scrollLeft <= 1
    const atEnd = element.scrollLeft >= max - 1
    if (atStart) return 'end'
    if (atEnd) return 'start'
    return 'both'
}

/**
 * Keeps `data-edge` on a sideways-scrolling element up to date: which ends have more content past them.
 * `.social-scroll-x` fades those ends over 32px (Spaces .s-scroll-edge), so a row cut at the screen edge reads as
 * "scrolls on", not as a broken last item.
 */
export function useScrollEdge(ref: React.RefObject<HTMLElement | null>): void {
    React.useLayoutEffect(() => {
        const element = ref.current
        if (!element) return
        const update = () => {
            const edge = edgeOf(element)
            if (element.dataset.edge !== edge) element.dataset.edge = edge
        }
        update()
        element.addEventListener('scroll', update, { passive: true })
        // Older browsers and test DOMs have no ResizeObserver: the edge then updates on scroll and on content change.
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
        observer?.observe(element)
        for (const child of Array.from(element.children)) observer?.observe(child)
        const mutations = new MutationObserver(update)
        mutations.observe(element, { childList: true, subtree: true, characterData: true })
        return () => {
            element.removeEventListener('scroll', update)
            observer?.disconnect()
            mutations.disconnect()
        }
    }, [ref])
}

/** One row of chips, tabs or settings that scrolls sideways when it does not fit, with a 32px fade at the cut end. */
export const ScrollRow = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ className, ...props }, forwardedRef) => {
        const ref = React.useRef<HTMLDivElement | null>(null)
        React.useImperativeHandle(forwardedRef, () => ref.current as HTMLDivElement)
        useScrollEdge(ref)
        return <div ref={ref} className={cn('social-scroll-x flex flex-nowrap overflow-x-auto', className)} {...props} />
    }
)
ScrollRow.displayName = 'ScrollRow'
