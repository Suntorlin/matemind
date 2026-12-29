import type { QueryClient } from '@tanstack/react-query'
import { whenNothingIsLost } from './app-update'

/**
 * The login page in front of the server (Cloudflare Access) has a login of its own. When it runs out, every request is
 * sent to another site, but the service worker still opens the app from its cache: the page looks fine, reads nothing,
 * and never shows the login. A redirect is the sign: /health itself never sends one.
 */
export async function gateIsShut(): Promise<boolean> {
    try {
        const res = await fetch('/health', { redirect: 'manual', cache: 'no-store', credentials: 'same-origin' })
        return res.type === 'opaqueredirect'
    } catch {
        return false
    }
}

const LAST = 'matemind:gate-login', PAUSE = 60_000

/** Without the worker a reload goes to the network, so the login page shows and its way back is not caught. */
export async function goToGateLogin(queryClient: QueryClient): Promise<void> {
    // Storage blocked, or it was just tried: no reload in a circle.
    try {
        if (Date.now() - Number(sessionStorage.getItem(LAST) ?? 0) < PAUSE) return
        sessionStorage.setItem(LAST, String(Date.now()))
    } catch { return }
    const all = await navigator.serviceWorker.getRegistrations()
    await Promise.allSettled(all.map((r) => r.unregister()))
    whenNothingIsLost(queryClient, () => window.location.reload())
}

/** Looks when the app opens, when the user comes back to it, and when a read fails; at most once in `every` ms. */
export function watchGateLogin(queryClient: QueryClient, every = 15_000): () => void {
    // No worker: the reload already goes to the login page by itself.
    if (!('serviceWorker' in navigator)) return () => undefined
    let last = -Infinity
    const look = async () => {
        if (!navigator.serviceWorker.controller || !navigator.onLine || Date.now() - last < every) return
        last = Date.now()
        if (await gateIsShut()) await goToGateLogin(queryClient)
    }
    const seen = () => { if (document.visibilityState === 'visible') void look() }
    const stop = queryClient.getQueryCache().subscribe((e) => { if (e.type === 'updated' && e.action.type === 'error') void look() })
    document.addEventListener('visibilitychange', seen)
    void look()
    return () => { stop(); document.removeEventListener('visibilitychange', seen) }
}
