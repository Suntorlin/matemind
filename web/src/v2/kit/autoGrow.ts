import { useLayoutEffect, type RefObject } from 'react'

/** A text box as tall as its text. Browsers with field-sizing do it in CSS; the others need this. */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
    useLayoutEffect(() => {
        const el = ref.current
        if (!el || (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content'))) return
        el.style.height = 'auto'
        if (el.scrollHeight) el.style.height = `${el.scrollHeight}px`
    }, [ref, value])
}
