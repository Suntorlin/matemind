/**
 * What no judge read: the day's budget was used up, or the API did not answer. An older version wrote such a message
 * down as 「lasting 0」, as if somebody had looked, and dropped what employees handed in. Such a message or delivery can be sent
 * through memory.ingest once more (hub/scripts/v2-memory-unjudged.ts); it is then read as on the day it was said.
 */
import type { Database } from 'bun:sqlite'

import type { OutboxPort } from '../kernel/ports'

/** One at a time and slowly: the hub runs the outbox inside its tick, and a delivery takes a model some seconds. */
export const AGAIN_EVERY_MS = 10_000

/** record: the memory_changes row that says it was not judged. own: its employee takes notes itself, so only the number is missing. */
export type Unjudged = { record: string; sourceRef: string; lineId: string; at: number; own: boolean }

/** In an older version a failed judge left lasting 0 and no word about it; since then a judged one says so. */
export function isUnjudged(detail: string): boolean {
    const d = JSON.parse(detail) as { unjudged?: string; lasting?: number; judged?: true }
    return d.unjudged !== undefined || (d.lasting === 0 && !d.judged)
}

/** Messages the user wrote from `since` until before `until` whose newest record says that nobody judged them. Not those the user took back. */
export function unjudgedMessages(db: Database, namespace: string, since: number, until: number): Unjudged[] {
    // max(rowid): SQLite takes the other columns from that row, the newest record.
    const rows = db.query(`SELECT max(m.rowid), m.id AS record, m.detail, m.actor AS sourceRef, q.work_line_id AS lineId, q.created_at AS at
        FROM memory_changes m JOIN line_queue q ON q.id = substr(m.actor, 9)
        WHERE m.namespace = ? AND m.action = 'ingest_message' AND q.created_at >= ? AND q.created_at < ? AND q.status NOT IN ('canceled','returned')
        GROUP BY m.actor ORDER BY q.created_at, q.rowid`).all(namespace, since, until) as (Omit<Unjudged, 'own'> & { detail: string })[]
    return rows.filter((row) => isUnjudged(row.detail)).map(({ record, sourceRef, lineId, at, detail }) => ({ record, sourceRef, lineId, at, own: !!(JSON.parse(detail) as { own?: true }).own }))
}

/** Deliveries of that time that no model could read: their newest ingest record comes right after the extract_fallback of the same call. */
export function unreadDeliveries(db: Database, namespace: string, since: number, until: number): Unjudged[] {
    return (db.query(`SELECT i.id AS record, i.sourceRef, d.line_id AS lineId, d.created_at AS at
        FROM (SELECT max(rowid) AS r, id, json_extract(detail, '$.sourceRef') AS sourceRef, json_extract(detail, '$.outcomes') AS outcomes
              FROM memory_changes WHERE namespace = ? AND action = 'ingest' AND json_extract(detail, '$.sourceRef') LIKE 'delivery:%' GROUP BY 3) i
        JOIN memory_changes f ON f.rowid = i.r - 1 AND f.action = 'extract_fallback' AND json_extract(f.detail, '$.kept') = 0
        JOIN deliveries d ON d.id = substr(i.sourceRef, 10)
        WHERE i.outcomes = '[]' AND d.created_at >= ? AND d.created_at < ? ORDER BY d.created_at, d.rowid`).all(namespace, since, until) as Omit<Unjudged, 'own'>[]).map((row) => ({ ...row, own: false }))
}

/** Hands them to memory.ingest again. The id is that of the record: a second run adds nothing, and one that fails again has a new record. Returns how many are new. */
export function queueAgain(db: Database, outbox: OutboxPort, items: readonly Unjudged[]): number {
    const known = db.query('SELECT 1 FROM outbox WHERE id = ?')
    return db.transaction(() => {
        const fresh = items.filter((item) => !known.get(`again:${item.record}`))
        fresh.forEach((item, i) => outbox.enqueue('memory.ingest', { sourceRef: item.sourceRef, lineId: item.lineId }, { id: `again:${item.record}`, delayMs: i * AGAIN_EVERY_MS }))
        return fresh.length
    }).immediate()
}
