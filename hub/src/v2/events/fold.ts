/**
 * Incremental fold of line_events into line_event_daily (counts per day × line × type).
 * The fold reads from its cursor in event_cursors, so it never counts an event twice and
 * survives archiving (ids are AUTOINCREMENT, never reused).
 */
import type { Database } from 'bun:sqlite'
import { dayOf } from './day'

export const FOLD_CONSUMER = 'events.fold'
/** line_event_daily.line_id is NOT NULL; events without a line fold under this key. */
export const NO_LINE = '-'

export function readCursor(db: Database, consumer: string): number {
    const row = db.query('SELECT cursor FROM event_cursors WHERE consumer = ?').get(consumer) as { cursor: number } | null
    return row?.cursor ?? 0
}

export function writeCursor(db: Database, consumer: string, cursor: number, now: number): void {
    db.query(
        'INSERT INTO event_cursors (consumer, cursor, updated_at) VALUES (?, ?, ?) ON CONFLICT(consumer) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at',
    ).run(consumer, cursor, now)
}

type Row = { id: number; namespace: string; type: string; line_id: string | null; at: number }

/**
 * Fold up to `batch` events per transaction until caught up. Returns the number of events folded.
 * Each batch updates the daily rows and the cursor in one transaction.
 */
export function foldEvents(db: Database, now: number, batch = 2000): number {
    let total = 0
    for (;;) {
        const cursor = readCursor(db, FOLD_CONSUMER)
        const rows = db
            .query('SELECT id, namespace, type, line_id, at FROM line_events WHERE id > ? ORDER BY id LIMIT ?')
            .all(cursor, batch) as Row[]
        if (rows.length === 0) return total
        db.transaction(() => {
            const acc = new Map<string, { namespace: string; day: string; lineId: string; counts: Record<string, number> }>()
            for (const r of rows) {
                const day = dayOf(r.at)
                const lineId = r.line_id ?? NO_LINE
                const key = `${r.namespace}\u0000${day}\u0000${lineId}`
                let slot = acc.get(key)
                if (!slot) acc.set(key, (slot = { namespace: r.namespace, day, lineId, counts: {} }))
                slot.counts[r.type] = (slot.counts[r.type] ?? 0) + 1
            }
            const get = db.query('SELECT counts FROM line_event_daily WHERE namespace = ? AND day = ? AND line_id = ?')
            const put = db.query(
                'INSERT INTO line_event_daily (namespace, day, line_id, counts) VALUES (?, ?, ?, ?) ON CONFLICT(namespace, day, line_id) DO UPDATE SET counts = excluded.counts',
            )
            for (const s of acc.values()) {
                const old = get.get(s.namespace, s.day, s.lineId) as { counts: string } | null
                const merged: Record<string, number> = old ? JSON.parse(old.counts) : {}
                for (const [t, n] of Object.entries(s.counts)) merged[t] = (merged[t] ?? 0) + n
                put.run(s.namespace, s.day, s.lineId, JSON.stringify(merged))
            }
            writeCursor(db, FOLD_CONSUMER, rows[rows.length - 1]!.id, now)
        })()
        total += rows.length
        if (rows.length < batch) return total
    }
}

/** Sum of one event type over a day, from the rollup. */
export function dailyCount(db: Database, namespace: string, day: string, type: string): number {
    const rows = db.query('SELECT counts FROM line_event_daily WHERE namespace = ? AND day = ?').all(namespace, day) as { counts: string }[]
    let n = 0
    for (const r of rows) n += (JSON.parse(r.counts) as Record<string, number>)[type] ?? 0
    return n
}
