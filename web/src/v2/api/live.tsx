import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { API_V2_BASE, SSE_V2_PATH, type SseV2Event } from '@matemind/protocol/v2'
import { useSource } from './hooks'

/**
 * Keeps the v2 pages fresh from the hub event stream (GET /api/v2/stream, token in the query
 * like the v1 stream). Each event only marks views stale; react-query refetches what is on
 * screen. Polling in hooks.ts stays as the fallback when the stream drops.
 */
export function V2Live(props: { url: (path: string) => string; token: string | null }) {
    const source = useSource() as ReturnType<typeof useSource> & { ready?: Promise<'mock' | 'hub'> }
    const qc = useQueryClient()
    useEffect(() => {
        let es: EventSource | null = null
        let timer: ReturnType<typeof setTimeout> | null = null
        let dead = false
        const pending = new Set<string>()
        const flush = () => {
            timer = null
            const keys = [...pending]
            pending.clear()
            for (const k of keys) void qc.invalidateQueries({ queryKey: k === '*' ? ['v2'] : ['v2', k] })
            // Lists that summarise everything follow any change.
            void qc.invalidateQueries({ queryKey: ['v2', 'home'] })
        }
        const mark = (...keys: string[]) => {
            keys.forEach((k) => pending.add(k))
            if (!timer) timer = setTimeout(flush, 300)
        }
        let retry: ReturnType<typeof setTimeout> | null = null
        let backoff = 2_000, dropped = false
        const onEvent = (m: MessageEvent) => {
            let e: SseV2Event
            try { e = JSON.parse(m.data) as SseV2Event } catch { return }
            switch (e.type) {
                case 'inbox': mark('home', 'asks', 'handover', 'memory'); break
                case 'line': mark('items', 'item', 'runtime', 'employees', 'employee', 'conversation'); break
                case 'message': mark('conversation'); break
                case 'delivery': mark('items', 'item', 'gallery', 'report', 'asks', 'asksOfItem', 'handover'); break
                // An employee changed a report: the text on screen, and the questions in it.
                case 'report': mark('report', 'asks', 'asksOfItem'); break
                case 'memory': mark('memory', 'memorySearch', 'memoryEntry'); break
                case 'employee': mark('employees', 'employee'); break
                case 'ops': mark('runtime'); break
                default: break
            }
        }
        const connect = () => {
            if (dead || !props.token) return
            const u = new URL(props.url(`${API_V2_BASE}${SSE_V2_PATH}`), window.location.href)
            u.searchParams.set('token', props.token)
            const cur = new EventSource(u.toString())
            es = cur
            cur.onmessage = onEvent
            // Named events (event: <type>) carry the same JSON.
            for (const t of ['inbox', 'line', 'message', 'delivery', 'report', 'memory', 'employee', 'ops']) cur.addEventListener(t, (m) => onEvent(m as MessageEvent))
            cur.onopen = () => {
                // Back after a drop: what changed meanwhile was missed, so refresh what is on screen.
                if (dropped) mark('*')
                dropped = false
                backoff = 2_000
            }
            cur.onerror = () => {
                dropped = true
                // A network drop retries by itself (CONNECTING). A 502 or 401 answer closes the stream for
                // good (CLOSED), for example while the hub restarts: open a new one, waiting longer each time.
                if (cur.readyState !== EventSource.CLOSED || dead) return
                cur.close()
                if (retry) clearTimeout(retry)
                retry = setTimeout(connect, backoff)
                backoff = Math.min(backoff * 2, 15_000)
            }
        }
        void (source.ready ?? Promise.resolve(source.kind)).then((kind) => {
            if (kind === 'hub') connect()
        })
        return () => {
            dead = true
            es?.close()
            if (timer) clearTimeout(timer)
            if (retry) clearTimeout(retry)
        }
    }, [source, qc, props.url, props.token])
    return null
}
