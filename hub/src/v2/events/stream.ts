/**
 * GET /api/v2/stream — server-sent hints. The stream reads line_events after its cursor and
 * maps each event to a SseV2Event ("something changed here"); the web app refetches.
 * It is mounted in (hub/src/web/server.ts) with `v2StreamResponse`.
 */
import type { EventLogPort, SseV2Event, StoredEvent } from '@matemind/protocol/v2'

/** Map one stored event to the hints the web app needs. Unknown types map to an ops hint. */
export function eventToHints(e: StoredEvent): SseV2Event[] {
    const d = e.data as Record<string, unknown>
    switch (e.type) {
        case 'inbox_item':
            return [{ type: 'inbox', itemId: String(d.inboxItemId), change: 'created' }]
        case 'user_decision':
            return [{ type: 'inbox', itemId: String(d.inboxItemId), change: 'updated' }, { type: 'ops', eventId: e.id }]
        case 'delivered':
            return e.lineId ? [{ type: 'delivery', lineId: e.lineId, deliveryId: String(d.deliveryId) }] : []
        case 'memory_written':
            return [{ type: 'memory', memoryId: String(d.memoryId), action: String(d.action) }]
        case 'user_message':
            return e.lineId ? [{ type: 'message', lineId: e.lineId, messageId: String(d.messageId) }] : []
        // The dialogue: words go out, an answer begins or ends. Without these it shows 「还没答」 until its next poll.
        case 'round_claimed':
        case 'round_end':
        case 'user_message_taken_back':
            return e.lineId ? [{ type: 'message', lineId: e.lineId, messageId: String(d.roundId ?? d.queueId ?? e.id) }] : []
        case 'line_opened':
        case 'line_status':
        case 'line_paused':
        case 'line_resumed':
        case 'line_discarded':
            return e.lineId ? [{ type: 'line', lineId: e.lineId }, { type: 'ops', eventId: e.id }] : [{ type: 'ops', eventId: e.id }]
        default:
            return [{ type: 'ops', eventId: e.id }]
    }
}

export type StreamOptions = { pollMs?: number; pingMs?: number; startCursor?: number; signal?: AbortSignal; /** Reports have no events: the ones changed after `since` (updated_at), oldest first. */ reports?: (since: number) => { id: string; at: number }[] }

/** Build the SSE Response. Starts at the newest event (or startCursor) and polls. */
export function v2StreamResponse(events: EventLogPort, latestId: () => number, opts: StreamOptions = {}): Response {
    const pollMs = opts.pollMs ?? 1000
    const pingMs = opts.pingMs ?? 25_000
    let cursor = opts.startCursor ?? latestId(), seen = Date.now()
    let timer: ReturnType<typeof setInterval> | null = null
    let lastPing = Date.now()
    const enc = new TextEncoder()
    const frame = (ev: SseV2Event) => enc.encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(frame({ type: 'hello', cursor }))
            const stop = () => {
                if (timer) clearInterval(timer)
                timer = null
                try {
                    controller.close()
                } catch {}
            }
            opts.signal?.addEventListener('abort', stop)
            timer = setInterval(() => {
                try {
                    const batch = events.readAfter(cursor, 200)
                    for (const e of batch) for (const h of eventToHints(e)) controller.enqueue(frame(h))
                    for (const r of opts.reports?.(seen) ?? []) { controller.enqueue(frame({ type: 'report', reportId: r.id })); seen = r.at }
                    if (batch.length) cursor = batch[batch.length - 1]!.id
                    if (Date.now() - lastPing >= pingMs) {
                        lastPing = Date.now()
                        controller.enqueue(frame({ type: 'ping', at: lastPing }))
                    }
                } catch {
                    stop()
                }
            }, pollMs)
        },
        cancel() {
            if (timer) clearInterval(timer)
        },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' } })
}
