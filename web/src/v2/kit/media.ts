import { useSyncExternalStore } from 'react'

function useMedia(query: string): boolean {
    const media = () => (typeof matchMedia === 'function' ? matchMedia(query) : null)
    return useSyncExternalStore((f) => { const m = media(); m?.addEventListener?.('change', f); return () => m?.removeEventListener?.('change', f) }, () => media()?.matches ?? false, () => false)
}
/** True where .m-cols has no room for a side column (the same width as in kit.css). */
export const useOneColumn = () => useMedia('(max-width: 1100px)')
/** The width where the kit turns to one column with a tab bar. */
export const usePhone = () => useMedia('(max-width: 760px)')
/** True where a list, the text and a side column fit next to each other, with 35 characters or more on a line of text. */
export const useWide = () => useMedia('(min-width: 1280px)')
