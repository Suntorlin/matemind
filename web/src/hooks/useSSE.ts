import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isObject } from '@matemind/protocol'
import type { ApiClient } from '@/api/client'
import type { SyncEvent } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { setHeard, tellHint, useWatchedSession } from '@/v2/api/pushed'

type ToastEvent = Extract<SyncEvent, { type: 'toast' }>

const HEARTBEAT_STALE_MS = 90_000
const HEARTBEAT_WATCHDOG_INTERVAL_MS = 10_000
const RECONNECT_BASE_DELAY_MS = 1_000
const RECONNECT_MAX_DELAY_MS = 30_000
/** Machines send news in bursts: one read a second, at the end of the second, so it sees the last change. */
const REFETCH_THROTTLE_MS = 1000
/** A tab out of sight this long lets go of the stream (as v2/api/live.tsx). The hub sends push messages then, as it does for a hidden tab. */
const AWAY_MS = 60_000

const visibility = () => (typeof document !== 'undefined' && document.visibilityState === 'visible' ? 'visible' : 'hidden')

/** 40 sessions say several times a second that they live; no page uses it (skip). */
function eventsUrl(baseUrl: string, token: string): string {
    const path = `/api/events?${new URLSearchParams({ token, visibility: visibility(), all: 'true', skip: 'session-updated' })}`
    try { return new URL(path, baseUrl).toString() } catch { return path }
}

/**
 * The event stream of the Matemind hub below the pages: pop-up messages, and what changed in the machines and the shared
 * note. The pages themselves live on the stream of /api/v2 (v2/api/live.tsx).
 */
export function useSSE(options: { enabled: boolean; token: string; baseUrl: string; onToast: (event: ToastEvent) => void }): { subscriptionId: string | null } {
    const { enabled, token, baseUrl } = options
    const queryClient = useQueryClient()
    const onToast = useRef(options.onToast)
    onToast.current = options.onToast
    const attempt = useRef(0)
    // A new token is for the next stream: the hub looks at it only when the stream opens.
    const tokenNow = useRef(token)
    tokenNow.current = token
    const [nonce, setNonce] = useState(0)
    const [subscriptionId, setSubscriptionId] = useState<string | null>(null)

    useEffect(() => {
        setSubscriptionId(null)
        if (!enabled) { attempt.current = 0; return }
        // Out of sight it waits until the page is seen.
        if (visibility() === 'hidden') {
            const seen = () => { if (visibility() === 'visible') setNonce((n) => n + 1) }
            document.addEventListener('visibilitychange', seen)
            return () => document.removeEventListener('visibilitychange', seen)
        }
        const source = new EventSource(eventsUrl(baseUrl, tokenNow.current))
        const throttled = new Map<string, ReturnType<typeof setTimeout>>()
        let retry: ReturnType<typeof setTimeout> | undefined
        let lastActivityAt = Date.now()

        // Machines tell of themselves all the time; only a page that shows how they are asks at each of these (useAllMachines).
        const isShown = (queryKey: readonly unknown[]) => queryKey !== queryKeys.machinesAll || !!queryClient.getQueryCache().find({ queryKey, exact: true })?.observers.some((o) => o.options.meta?.watch)
        const refetch = (queryKey: readonly unknown[]) => {
            const key = JSON.stringify(queryKey)
            if (throttled.has(key)) return
            throttled.set(key, setTimeout(() => { throttled.delete(key); void queryClient.invalidateQueries({ queryKey, refetchType: visibility() === 'hidden' || !isShown(queryKey) ? 'none' : 'active' }) }, REFETCH_THROTTLE_MS))
        }
        const reconnect = () => {
            if (retry) return
            source.close()
            setSubscriptionId(null)
            // Half to one and a half times as long, so that the tabs do not all come back at once.
            const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * (2 ** attempt.current)) * (0.5 + Math.random())
            attempt.current += 1
            retry = setTimeout(() => setNonce((n) => n + 1), delay)
        }

        source.onopen = () => {
            lastActivityAt = Date.now()
            // After a break the lists may have missed something.
            if (attempt.current > 0) for (const key of [queryKeys.machinesAll, queryKeys.sessions, queryKeys.memory]) refetch(key)
            attempt.current = 0
        }
        source.onmessage = (message: MessageEvent<string>) => {
            let parsed: unknown
            try { parsed = JSON.parse(message.data) } catch { return }
            if (!isObject(parsed) || typeof parsed.type !== 'string') return
            lastActivityAt = Date.now()
            const event = parsed as SyncEvent
            if (event.type === 'connection-changed') {
                const id = (event.data as { subscriptionId?: unknown } | undefined)?.subscriptionId
                if (typeof id === 'string' && id) setSubscriptionId(id)
            }
            else if (event.type === 'toast') onToast.current(event)
            else if (event.type === 'machine-updated') refetch(queryKeys.machinesAll)
            // The list has 900 rows and only gives the gallery its names: old from now on, read again when it is next needed.
            else if (event.type === 'session-added' || event.type === 'session-removed') void queryClient.invalidateQueries({ queryKey: queryKeys.sessions, refetchType: 'none' })
            else if (event.type === 'memories-updated') refetch(queryKeys.memory)
            else if (event.type === 'schedule-updated') tellHint({ type: 'schedule', scheduleId: event.scheduleId })
            else if (event.type === 'employee-updated') tellHint({ type: 'employee', employeeId: event.employeeId })
            else if (event.type === 'message-received') tellHint({ type: 'session', sessionId: event.sessionId })
        }
        source.onerror = () => reconnect()

        let away: ReturnType<typeof setTimeout> | undefined
        const sight = () => {
            clearTimeout(away)
            // The next one is opened when the page is seen again, and takes it as a break.
            if (visibility() === 'hidden') away = setTimeout(() => { if (visibility() === 'hidden') { attempt.current = 1; clearTimeout(retry); setNonce((n) => n + 1) } }, AWAY_MS)
        }
        document.addEventListener('visibilitychange', sight)

        const watchdog = setInterval(() => {
            if (visibility() === 'visible' && Date.now() - lastActivityAt >= HEARTBEAT_STALE_MS) reconnect()
        }, HEARTBEAT_WATCHDOG_INTERVAL_MS)

        return () => {
            clearInterval(watchdog)
            clearTimeout(retry); clearTimeout(away)
            document.removeEventListener('visibilitychange', sight)
            for (const timer of throttled.values()) clearTimeout(timer)
            source.close()
        }
    }, [baseUrl, enabled, queryClient, nonce])

    return { subscriptionId }
}

/** Asks the hub for the messages of the session on screen while it works (v2/api/pushed.ts watchSession). */
export function useSessionWatch(api: ApiClient | null, subscriptionId: string | null) {
    const session = useWatchedSession(), asked = useRef<string | null>(null)
    useEffect(() => {
        if (!api || !subscriptionId) { asked.current = null; setHeard(null); return }
        if (asked.current === session) return
        asked.current = session
        setHeard(null)
        // It may have said something before the hub knew that somebody listens. A session the hub does not know has none to send.
        void api.updateEventSubscription({ subscriptionId, sessionId: session }).then(() => { if (asked.current !== session || !session) return; setHeard(session); tellHint({ type: 'session', sessionId: session }) }, () => undefined)
    }, [api, subscriptionId, session])
}
