import { useState } from 'react'
import type { IdentityFile } from '../api/model'

/** Words of an identity file that are not saved yet. was: the file as it stood when the user began, to see that it moved on. */
export type FileDraft = { text: string; was: string }

/** Used only when the browser keeps nothing: then a draft lives as long as the tab. */
const memory = new Map<string, FileDraft>()
const keyOf = (id: string, file: IdentityFile) => `matemind.file.${id}.${file}`

function read(key: string): FileDraft | undefined {
    try {
        const d = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<FileDraft> | null
        if (typeof d?.text === 'string' && typeof d.was === 'string') return { text: d.text, was: d.was }
    } catch { /* not readable: as if there was none */ }
    return memory.get(key)
}

function write(key: string, d: FileDraft | undefined) {
    memory.delete(key)
    try { if (d) localStorage.setItem(key, JSON.stringify(d)); else localStorage.removeItem(key) } catch { if (d) memory.set(key, d) }
}

/** The draft of one file of one employee. It stays on this device through a reload and another page, until it is saved or dropped. */
export function useFileDraft(id: string, file: IdentityFile): [FileDraft | undefined, (change: (now: FileDraft | undefined) => FileDraft | undefined) => void] {
    const key = keyOf(id, file), [draft, show] = useState(() => read(key))
    // Read again on every change: a save that ends after the page was left still clears its own draft, and only that.
    return [draft, (change) => { const next = change(read(key)); write(key, next); show(next) }]
}
