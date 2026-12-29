import { useSyncExternalStore } from 'react'
import type { Hint } from './reads'

/** Is the event stream up? Then the pages do not poll; without it they do (hooks.ts). */
let up = false
const told = new Set<() => void>()
export function setPushed(v: boolean) { if (up !== v) { up = v; told.forEach((f) => f()) } }
export const isPushed = () => up
const subscribe = (f: () => void) => { told.add(f); return () => { told.delete(f) } }
export const usePushed = () => useSyncExternalStore(subscribe, isPushed, () => false)

/** Hints from the stream below v2 (hooks/useSSE.ts), for live.tsx. */
const ears = new Set<(h: Hint) => void>()
export const tellHint = (h: Hint) => ears.forEach((f) => f(h))
export const hearHints = (f: (h: Hint) => void) => { ears.add(f); return () => { ears.delete(f) } }

/** The session whose words are on screen while it works. useSSE asks the hub for its messages: v2 has no hint for a part of an answer. */
let session: string | null = null
const sessionTold = new Set<() => void>()
export function watchSession(id: string): () => void {
    session = id; sessionTold.forEach((f) => f())
    return () => { if (session === id) { session = null; sessionTold.forEach((f) => f()) } }
}
const subscribeSession = (f: () => void) => { sessionTold.add(f); return () => { sessionTold.delete(f) } }
export const useWatchedSession = () => useSyncExternalStore(subscribeSession, () => session, () => null)
/** The session the hub sends the messages of. While it is another one than the page shows, the page polls it (hooks.ts useConversation). */
let heard: string | null = null
export function setHeard(id: string | null) { if (heard !== id) { heard = id; sessionTold.forEach((f) => f()) } }
export const isHeard = (id: string | null | undefined) => !!id && heard === id
export const useHeard = () => useSyncExternalStore(subscribeSession, () => heard, () => null)

/** Some writes have no event (置顶, 分组, 先放着). Other tabs of this browser hear of them here. */
const WRITES = 'matemind.writes'
export function tellTabs() {
    if (typeof BroadcastChannel === 'undefined') return
    const c = new BroadcastChannel(WRITES)
    c.postMessage(1); c.close()
}
export function hearTabs(f: () => void): () => void {
    if (typeof BroadcastChannel === 'undefined') return () => undefined
    const c = new BroadcastChannel(WRITES)
    c.onmessage = f
    return () => c.close()
}
