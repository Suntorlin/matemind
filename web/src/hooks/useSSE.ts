import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isObject } from '@matemind/protocol'
import type { SyncEvent } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'

type ToastEvent = Extract<SyncEvent, { type: 'toast' }>

const HEARTBEAT_STALE_MS = 90_000
const HEARTBEAT_WATCHDOG_INTERVAL_MS = 10_000
const RECONNECT_BASE_DELAY_MS = 1_000
const RECONNECT_MAX_DELAY_MS = 30_000
const RECONNECT_JITTER_MS = 500
/** Machines send news in bursts: one read a second, at the end of the second, so it sees the last change. */
const REFETCH_THROTTLE_MS = 1000

const visibility = () => (typeof document !== 'undefined' && document.visibilityState === 'visible' ? 'visible' : 'hidden')

function eventsUrl(baseUrl: string, token: string): string {
    const path = `/api/events?${new URLSearchParams({ token, visibility: visibility(), all: 'true' })}`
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
    const [nonce, setNonce] = useState(0)
    const [subscriptionId, setSubscriptionId] = useState<string | null>(null)

    useEffect(() => {
        setSubscriptionId(null)
        if (!enabled) { attempt.current = 0; return }
        const source = new EventSource(eventsUrl(baseUrl, token))
        const throttled = new Map<string, ReturnType<typeof setTimeout>>()
        let retry: ReturnType<typeof setTimeout> | undefined
        let lastActivityAt = Date.now()

        const refetch = (queryKey: readonly unknown[]) => {
            const key = JSON.stringify(queryKey)
            if (throttled.has(key)) return
            throttled.set(key, setTimeout(() => { throttled.delete(key); void queryClient.invalidateQueries({ queryKey }) }, REFETCH_THROTTLE_MS))
        }
        const reconnect = () => {
            if (retry) return
            source.close()
            setSubscriptionId(null)
            const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * (2 ** attempt.current)) + Math.floor(Math.random() * (RECONNECT_JITTER_MS + 1))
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
            else if (event.type === 'machine-updated') { refetch(queryKeys.machinesAll); refetch(queryKeys.machines) }
            // The list has 900 rows and only gives the gallery its names: old from now on, read again when it is next needed.
            else if (event.type === 'session-added' || event.type === 'session-removed') void queryClient.invalidateQueries({ queryKey: queryKeys.sessions, refetchType: 'none' })
            else if (event.type === 'memories-updated') refetch(queryKeys.memory)
        }
        source.onerror = () => { if (source.readyState === EventSource.CLOSED) reconnect() }

        const watchdog = setInterval(() => {
            if (visibility() === 'visible' && Date.now() - lastActivityAt >= HEARTBEAT_STALE_MS) reconnect()
        }, HEARTBEAT_WATCHDOG_INTERVAL_MS)

        return () => {
            clearInterval(watchdog)
            clearTimeout(retry)
            for (const timer of throttled.values()) clearTimeout(timer)
            source.close()
        }
    }, [baseUrl, enabled, token, queryClient, nonce])

    return { subscriptionId }
}
