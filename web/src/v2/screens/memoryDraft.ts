import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useEditMemory, useSource } from '../api/hooks'
import type { MemoryEntry } from '../api/model'
import type { DataSource } from '../api/source'
import { P, keptVersion, listKept, onKept, readKept, toast, unreachable, useGo, writeKept, type Kept } from '../kit'

const AT = 'matemind.memory.'
/** What became of a change: saved as this entry, or not saved because this entry is newer than the one it began from. */
export type Outcome = { saved: MemoryEntry } | { clash: MemoryEntry }

export const draftOf = (id: string) => readKept(AT + id)
export const setDraft = (id: string, d: Kept | undefined) => writeKept(AT + id, d)
/** The changes that are not saved yet: entry id and words. */
export function useMemoryDrafts(): [id: string, d: Kept][] {
    const v = useSyncExternalStore(onKept, keptVersion)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => listKept(AT), [v])
}

/** A text edit gives an entry a new id. The page follows it. */
const followers = new Set<(from: string, to: MemoryEntry) => void>()
export function useFollow(f: (from: string, to: MemoryEntry) => void) {
    const now = useRef(f)
    now.current = f
    useEffect(() => { const x: typeof f = (a, b) => now.current(a, b); followers.add(x); return () => { followers.delete(x) } }, [])
}
const follow = (from: string, to: MemoryEntry) => followers.forEach((f) => f(from, to))

/** The entry was changed elsewhere: the words go on with the version of now, and the user picks. The same words there already = nothing to pick. */
export async function carryOver(source: DataSource, id: string): Promise<Outcome | null> {
    const now = await source.memoryEntry(id), d = draftOf(id)
    if (!d || (now.id === id && now.text === d.was)) return null
    setDraft(id, undefined)
    if (now.text !== d.text) setDraft(now.id, { text: d.text, was: d.was })
    follow(id, now)
    return now.text === d.text ? { saved: now } : { clash: now }
}

const onWay = new Map<string, Promise<Outcome>>()
export const isOnWay = (id: string) => onWay.has(id)

/**
 * Saves the words kept for an entry. They stay on this device until the hub has them, and `send` lets MemoryOutbox go on
 * when the hub cannot be reached. The hub refuses a change of a version that is not the newest: then the user picks.
 */
export function useSendMemory(): (id: string) => Promise<Outcome> {
    const source = useSource(), edit = useEditMemory()
    const send = async (id: string): Promise<Outcome> => {
        const d = draftOf(id)!
        setDraft(id, { ...d, send: true })
        try {
            const r = await edit.mutateAsync([id, { text: d.text }]), left = draftOf(id)
            setDraft(id, undefined)
            // What was typed while it went out is a new draft on top of the saved text.
            if (left && left.text !== d.text) setDraft(r.id, { text: left.text, was: r.text })
            follow(id, r)
            return { saved: r }
        } catch (e) {
            const code = (e as { code?: string } | null)?.code
            if (code === 'invalid_transition' || code === 'conflict') { const r = await carryOver(source, id); if (r) return r }
            // It would be refused again: it waits for the user, not for the network.
            if (!unreachable(e)) { const now = draftOf(id); if (now) setDraft(id, { text: now.text, was: now.was }) }
            throw e
        }
    }
    return (id) => {
        const p = onWay.get(id) ?? send(id).finally(() => onWay.delete(id))
        onWay.set(id, p)
        return p
    }
}

/** On every page: changes of memories that could not be saved go out as soon as the hub can be reached, also after a reload. */
export function MemoryOutbox() {
    const waits = useMemoryDrafts().filter(([, d]) => d.send).map(([id]) => id).join(), send = useSendMemory(), go = useGo()
    const now = useRef({ send, go })
    now.current = { send, go }
    useEffect(() => {
        if (!waits) return
        let timer: ReturnType<typeof setTimeout>, wait = 2_000, dead = false
        const again = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void run(), ms) }
        const run = async () => {
            if (navigator.onLine) for (const id of waits.split(',')) {
                if (dead || isOnWay(id) || !draftOf(id)?.send) continue
                const r = await now.current.send(id).catch(() => null)
                if (r && 'saved' in r) toast('连上了，改的那条记忆存好了')
                else if (r) toast('有条记忆在别处也改过，你选留哪份', { label: '去看', run: () => now.current.go(P.memoryEntry(r.clash.id)) })
            }
            if (!dead) { again(wait); wait = Math.min(wait * 2, 30_000) }
        }
        // The browser says online a moment before requests get through.
        const back = () => { wait = 2_000; again(500) }
        again(wait)
        window.addEventListener('online', back)
        return () => { dead = true; clearTimeout(timer); window.removeEventListener('online', back) }
    }, [waits])
    return null
}
