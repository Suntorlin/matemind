import type { QueryClient } from '@tanstack/react-query'

/** Words in a field that a reload would take away: a field the user is in, or one in an open window, with text typed since it opened. */
const typed = new WeakSet<Element>()
const FIELDS = 'input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea, [contenteditable="true"]'
const textOf = (el: Element) => ('value' in el ? String((el as HTMLInputElement).value) : el.textContent ?? '')

export function hasUnsavedWords(doc: Document = document): boolean {
    return [...doc.querySelectorAll(FIELDS)].some((el) => typed.has(el) && textOf(el).trim() !== '' && (doc.activeElement === el || !!el.closest('[data-v2-overlay], dialog, [role="dialog"]')))
}

/**
 * A new version of the app reloads the page. Not while the user writes or something is on its way out: it waits until
 * that is over, and looks again every few seconds.
 */
export function whenNothingIsLost(queryClient: QueryClient, reload: () => void, every = 3_000): () => void {
    const free = () => !hasUnsavedWords() && queryClient.isMutating() === 0
    if (free()) { reload(); return () => undefined }
    const timer = setInterval(() => { if (free()) { clearInterval(timer); reload() } }, every)
    return () => clearInterval(timer)
}

export function watchTyping(doc: Document = document): () => void {
    const on = (e: Event) => { if (e.target instanceof Element) typed.add(e.target) }
    doc.addEventListener('input', on, true)
    return () => doc.removeEventListener('input', on, true)
}
