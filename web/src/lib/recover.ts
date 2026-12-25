import type { QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { unreachable } from '@/v2/kit/words'

/** A read that may work now: the server did not answer, or the login was old and is new since. */
export function mayWorkAgain(error: unknown): boolean {
    return unreachable(error) || (error as { code?: string } | null)?.code === 'forbidden' || (error instanceof ApiError && error.status === 401)
}

const FIRST = 3_000, LONGEST = 20_000

/**
 * When the network or the server is back, what could not be read is read again, so the page gets well by itself.
 * react-query does it only for a network that dropped after the page opened, and never for a server that was down.
 */
export function installRecovery(queryClient: QueryClient): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null, wait = FIRST
    const failed = () => queryClient.getQueryCache().getAll().filter((q) => q.isActive() && q.state.status === 'error' && q.state.fetchStatus !== 'fetching' && mayWorkAgain(q.state.error))
    const again = () => {
        timer = null
        const list = failed()
        if (!list.length) { wait = FIRST; return }
        // Hidden tabs wait: the look at the tab starts it.
        if (navigator.onLine && document.visibilityState !== 'hidden') {
            list.forEach((q) => void q.fetch().catch(() => undefined))
            wait = Math.min(wait * 2, LONGEST)
        }
        timer = setTimeout(again, wait)
    }
    const soon = (ms: number) => { if (timer) clearTimeout(timer); wait = FIRST; timer = setTimeout(again, ms) }
    const stop = queryClient.getQueryCache().subscribe((e) => { if (e.type === 'updated' && e.action.type === 'error' && !timer) timer = setTimeout(again, wait) })
    // The browser says online a moment before requests get through.
    const online = () => soon(500), seen = () => { if (document.visibilityState === 'visible' && failed().length) soon(200) }
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', seen)
    return () => { stop(); if (timer) clearTimeout(timer); window.removeEventListener('online', online); document.removeEventListener('visibilitychange', seen) }
}
