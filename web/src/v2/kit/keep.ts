import { useSyncExternalStore } from 'react'

/** Words that are not saved yet. was: what they began from, to see that it moved on. send: the user is done with them, so they go out by themselves. */
export type Kept = { text: string; was: string; send?: true }

/** What this tab holds. Read from the device once, so two tabs that write about the same thing do not take each other's words. */
const mine = new Map<string, Kept | undefined>()
const subs = new Set<() => void>()
let version = 0

/** Keeps words on this device under a key, through a reload and another page, until they are saved or dropped. */
export function readKept(key: string): Kept | undefined {
    if (mine.has(key)) return mine.get(key)
    let d: Kept | undefined
    try {
        const x = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Kept> | null
        if (typeof x?.text === 'string' && typeof x.was === 'string') d = { text: x.text, was: x.was, ...(x.send ? { send: true } : {}) }
    } catch { /* not readable: as if there was none */ }
    mine.set(key, d)
    return d
}

export function writeKept(key: string, d: Kept | undefined) {
    const old = readKept(key)
    mine.set(key, d)
    // A browser that keeps nothing: then the words live as long as the tab.
    try {
        if (d) localStorage.setItem(key, JSON.stringify(d))
        // Another tab may have written its own words there since. Those stay.
        else if (!old || (JSON.parse(localStorage.getItem(key) ?? 'null') as Kept | null)?.text === old.text) localStorage.removeItem(key)
    } catch { /* full, or shut */ }
    version++
    subs.forEach((f) => f())
}

/** Everything kept under keys that start with this, with the rest of the key. */
export function listKept(prefix: string): [rest: string, d: Kept][] {
    const keys = new Set([...mine.keys()].filter((k) => k.startsWith(prefix)))
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(prefix)) keys.add(k) } } catch { /* only this tab's */ }
    return [...keys].flatMap((k) => { const d = readKept(k); return d ? [[k.slice(prefix.length), d] as [string, Kept]] : [] })
}

export const onKept = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
export const keptVersion = () => version
/** For tests, and for a user who signs out: this tab holds nothing any more. */
export const forgetKept = () => { mine.clear(); version++; subs.forEach((f) => f()) }

/** The words of one key, and a way to change them. It reads again on every change: a save that ends after the page was left still clears its own words. */
export function useKept(key: string): [Kept | undefined, (change: (now: Kept | undefined) => Kept | undefined) => void] {
    useSyncExternalStore(onKept, keptVersion)
    return [readKept(key), (change) => writeKept(key, change(readKept(key)))]
}

/** A choice of how to look at a page. It lives as long as the tab, so a reload and a way back find it as it was. */
export function readLook(key: string): string | null { try { return sessionStorage.getItem(`matemind.look.${key}`) } catch { return null } }
export function keepLook(key: string, value: string) { try { sessionStorage.setItem(`matemind.look.${key}`, value) } catch { /* then it starts as usual */ } }
