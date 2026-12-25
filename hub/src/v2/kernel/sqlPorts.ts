/**
 * Minimal SQL adapters for the kernel ports (event log, outbox, inbox writer).
 * Projections, dispatchers and UI logic live in their contexts; these only write rows.
 */
import type { Database } from 'bun:sqlite'
import { EVENT_DATA_MAX_BYTES, type ClockPort, type EventLogPort, type MatemindEvent, type StoredEvent } from '@matemind/protocol/v2'
import type { InboxPort, OutboxPort } from './ports'
import { newId } from './ids'

export class SqlEventLog implements EventLogPort {
    constructor(private readonly db: Database, private readonly clock: ClockPort, private readonly namespace: string) {}

    append(e: MatemindEvent & { actor: string; dedupeKey?: string | null; at?: number }): number | null {
        const data = JSON.stringify(e.data ?? {})
        if (Buffer.byteLength(data) > EVENT_DATA_MAX_BYTES) throw new Error(`event data over ${EVENT_DATA_MAX_BYTES} bytes: ${e.type}`)
        const res = this.db
            .query('INSERT OR IGNORE INTO line_events (namespace, type, line_id, actor, at, data, dedupe_key) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(this.namespace, e.type, e.lineId ?? null, e.actor, e.at ?? this.clock.now(), data, e.dedupeKey ?? null)
        return res.changes > 0 ? Number(res.lastInsertRowid) : null
    }

    readAfter(cursor: number, limit: number): StoredEvent[] {
        const rows = this.db
            .query('SELECT id, namespace, type, line_id, actor, at, data, dedupe_key FROM line_events WHERE id > ? ORDER BY id LIMIT ?')
            .all(cursor, limit) as { id: number; namespace: string; type: string; line_id: string | null; actor: string; at: number; data: string; dedupe_key: string | null }[]
        return rows.map((r) => ({ id: r.id, namespace: r.namespace, type: r.type, lineId: r.line_id, actor: r.actor, at: r.at, data: JSON.parse(r.data), dedupeKey: r.dedupe_key }) as StoredEvent)
    }
}

export class SqlOutbox implements OutboxPort {
    constructor(private readonly db: Database, private readonly clock: ClockPort, private readonly namespace: string) {}

    enqueue(topic: string, payload: unknown, opts: { id?: string; delayMs?: number } = {}): string {
        const now = this.clock.now()
        const id = opts.id ?? newId('ob', now)
        this.db
            .query('INSERT OR IGNORE INTO outbox (id, namespace, topic, payload, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(id, this.namespace, topic, JSON.stringify(payload), now + (opts.delayMs ?? 0), now)
        return id
    }
}

export class SqlInbox implements InboxPort {
    constructor(private readonly db: Database, private readonly clock: ClockPort, private readonly namespace: string, private readonly events: EventLogPort) {}

    put(item: Parameters<InboxPort['put']>[0]): string {
        const now = this.clock.now()
        const ns = item.namespace ?? this.namespace
        if (item.dedupeKey) {
            const open = this.db
                .query("SELECT id FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('open','seen')")
                .get(ns, item.dedupeKey) as { id: string } | null
            if (open) {
                this.db.query('UPDATE inbox_items SET count = count + 1, updated_at = ?, title = ?, payload = ?, line_id = COALESCE(line_id, ?), employee_id = COALESCE(employee_id, ?) WHERE id = ?').run(now, item.title, JSON.stringify(item.payload), item.lineId ?? null, item.employeeId ?? null, open.id)
                return open.id
            }
        }
        const id = newId('ib', now)
        this.db
            .query('INSERT INTO inbox_items (id, namespace, kind, title, line_id, employee_id, status, payload, dedupe_key, count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, \'open\', ?, ?, 1, ?, ?)')
            .run(id, ns, item.kind, item.title, item.lineId ?? null, item.employeeId ?? null, JSON.stringify(item.payload), item.dedupeKey ?? null, now, now)
        this.events.append({ type: 'inbox_item', lineId: (item.lineId ?? null) as never, data: { inboxItemId: id, kind: item.kind }, actor: 'system:inbox', dedupeKey: `inbox_item:${id}` })
        return id
    }

    settle(dedupeKey: string, namespace?: string): boolean {
        const ns = namespace ?? this.namespace
        return this.db
            .query("UPDATE inbox_items SET status = 'done', updated_at = ? WHERE namespace = ? AND dedupe_key = ? AND status IN ('open','seen')")
            .run(this.clock.now(), ns, dedupeKey).changes > 0
    }
}
