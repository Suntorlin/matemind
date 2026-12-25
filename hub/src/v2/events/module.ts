/**
 * events context: the event stream's projections and housekeeping.
 * - Writers use `kernel.events.append` (EventLogPort) inside their own transaction.
 * - Every 60 s: fold new events into line_event_daily (cursor events.fold).
 * - Every day at 04:30 (EVENT_DAY_TZ): archive events older than 90 days, in a child process.
 * - Every tick: dispatch due outbox rows to their registered handlers.
 * - Route opsEvents: read the stream with filters.
 */
import type { StoredEvent } from '@matemind/protocol/v2'
import type { V2Kernel, V2Module } from '../kernel/ports'
import { dayOf, minuteOfDay } from './day'
import { foldEvents } from './fold'
import { spawnArchive } from './archive'
import { dispatchOutbox } from './outboxDispatcher'

export const FOLD_EVERY_MS = 60_000
export const ARCHIVE_AT_MINUTE = 4 * 60 + 30

/**
 * order=asc (default): ids > after, oldest first; cursor = the largest id of the page (or `after`).
 * order=desc: newest first, ids < before (or from the newest when before is absent); cursor = the smallest id
 * of the page (or `before` / 0 when the page is empty), to pass as the next `before`.
 */
export function readEvents(
    kernel: V2Kernel,
    q: { after: number; lineId?: string; type?: string; limit: number; order?: 'asc' | 'desc'; before?: number },
): { items: StoredEvent[]; cursor: number } {
    const desc = q.order === 'desc'
    const where = ['namespace = ?']
    const args: (string | number)[] = [kernel.namespace]
    if (desc) {
        if (q.before !== undefined) {
            where.push('id < ?')
            args.push(q.before)
        }
    } else {
        where.push('id > ?')
        args.push(q.after)
    }
    if (q.lineId) {
        where.push('line_id = ?')
        args.push(q.lineId)
    }
    if (q.type) {
        where.push('type = ?')
        args.push(q.type)
    }
    const rows = kernel.db
        .query(`SELECT id, namespace, type, line_id, actor, at, data, dedupe_key FROM line_events WHERE ${where.join(' AND ')} ORDER BY id ${desc ? 'DESC' : 'ASC'} LIMIT ?`)
        .all(...args, q.limit) as { id: number; namespace: string; type: string; line_id: string | null; actor: string; at: number; data: string; dedupe_key: string | null }[]
    const items = rows.map((r) => ({ id: r.id, namespace: r.namespace, type: r.type, lineId: r.line_id, actor: r.actor, at: r.at, data: JSON.parse(r.data), dedupeKey: r.dedupe_key }) as StoredEvent)
    if (desc) return { items, cursor: items.length ? items[items.length - 1]!.id : (q.before ?? 0) }
    return { items, cursor: items.length ? items[items.length - 1]!.id : q.after }
}

export const eventsModule: V2Module = {
    name: 'events',
    install(kernel, wiring) {
        let dispatching = false
        wiring.onTick('events.outbox', async (now) => {
            if (dispatching) return
            dispatching = true
            try {
                await dispatchOutbox(kernel, now)
            } finally {
                dispatching = false
            }
        })

        let lastFold = 0
        wiring.onTick('events.fold', (now) => {
            if (now - lastFold < FOLD_EVERY_MS) return
            lastFold = now
            foldEvents(kernel.db, now)
        })

        let archivedDay: string | null = null
        let archiving = false
        wiring.onTick('events.archive', (now) => {
            const day = dayOf(now)
            if (archiving || archivedDay === day || minuteOfDay(now) < ARCHIVE_AT_MINUTE) return
            archivedDay = day
            archiving = true
            const started = Date.now()
            // Fire and forget: the child process does the I/O; the tick does not wait.
            void spawnArchive(kernel.db.filename, now)
                .then((r) => {
                    kernel.events.append({ type: 'job_run', lineId: null, data: { job: 'events.archive', ok: r.ok, ms: Date.now() - started }, actor: 'system:events', dedupeKey: `job_run:events.archive:${day}` })
                })
                .catch(() => {
                    kernel.events.append({ type: 'job_run', lineId: null, data: { job: 'events.archive', ok: false, ms: Date.now() - started }, actor: 'system:events', dedupeKey: `job_run:events.archive:${day}` })
                })
                .finally(() => {
                    archiving = false
                })
        })

        wiring.router.handle('opsEvents', async ({ query }) => {
            const { items, cursor } = readEvents(kernel, query)
            return { items: items.map((e) => ({ id: e.id, type: e.type, lineId: e.lineId, at: e.at, actor: e.actor, data: e.data as Record<string, unknown> })), cursor }
        })
    },
}
