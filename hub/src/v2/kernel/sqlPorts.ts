/**
 * Minimal SQL adapters for the kernel ports (event log, outbox, inbox writer).
 * Projections, dispatchers and UI logic live in their contexts; these only write rows.
 */
import type { Database } from 'bun:sqlite'
import { EVENT_DATA_MAX_BYTES, InboxItemSchema, type ClockPort, type EventLogPort, type MatemindEvent, type StoredEvent } from '@matemind/protocol/v2'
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

type InboxWrite = Parameters<InboxPort['put']>[0]

export const BAD_PAYLOAD_RULE = 'inbox.bad_payload'
/** Its own key: a bad repeat must not overwrite the good open item it repeats. */
const badKey = (dedupeKey: string) => `${BAD_PAYLOAD_RULE}:${dedupeKey}`

const jsonOf = (value: unknown): string => {
    try {
        return JSON.stringify(value) ?? 'null'
    } catch (err) {
        return JSON.stringify(`not JSON: ${String(err)}`)
    }
}

/**
 * What a writer hands in is checked here, also when it went around the types (`as never`). A bad item is not refused,
 * for a throw would stop the scheduler step that reports it: it becomes a fault that says what came in.
 */
function checkedWrite(item: InboxWrite, namespace: string, now: number): InboxWrite {
    const payload = jsonOf(item.payload)
    const fits = InboxItemSchema.safeParse({
        id: 'new', namespace, kind: item.kind, title: item.title, lineId: item.lineId ?? null, employeeId: item.employeeId ?? null,
        status: 'open', payload: JSON.parse(payload), dedupeKey: item.dedupeKey ?? null, count: 1, createdAt: now, updatedAt: now,
    })
    if (fits.success) return item
    const wrong = fits.error.issues.map((i) => i.path.join('.') || 'item').join(', ').slice(0, 200)
    console.error(`[v2] inbox write does not fit its schema (kind ${String(item.kind)}, key ${String(item.dedupeKey)}): ${wrong}; kept as a fault`)
    const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
    const lineId = text(item.lineId), dedupeKey = text(item.dedupeKey)
    return {
        kind: 'fault',
        title: `一条提醒写坏了：${text(item.title) ?? '没有标题'}`.slice(0, 120),
        lineId: (lineId && lineId.length <= 128 ? lineId : null) as InboxWrite['lineId'],
        employeeId: text(item.employeeId),
        dedupeKey: dedupeKey && badKey(dedupeKey),
        payload: { ruleKey: BAD_PAYLOAD_RULE, target: dedupeKey ?? String(item.kind), detail: `类型 ${String(item.kind)}，不对的字段：${wrong}。原来的内容：${payload.slice(0, 500)}` },
    }
}

/** A card that was there changed. By whom is not said: every page reads it again. */
export const tellInbox = (events: EventLogPort, inboxItemId: string): void => void events.append({ type: 'inbox_changed', lineId: null, data: { inboxItemId }, actor: 'system:inbox' })

export class SqlInbox implements InboxPort {
    constructor(private readonly db: Database, private readonly clock: ClockPort, private readonly namespace: string, private readonly events: EventLogPort) {}

    put(input: InboxWrite): string {
        const now = this.clock.now()
        const ns = input.namespace ?? this.namespace
        const item = checkedWrite(input, ns, now)
        if (item.dedupeKey) {
            const open = this.db
                .query("SELECT id FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('open','seen')")
                .get(ns, item.dedupeKey) as { id: string } | null
            if (open) {
                this.db.query('UPDATE inbox_items SET count = count + 1, updated_at = ?, kind = ?, title = ?, payload = ?, line_id = COALESCE(line_id, ?), employee_id = COALESCE(employee_id, ?) WHERE id = ?').run(now, item.kind, item.title, JSON.stringify(item.payload), item.lineId ?? null, item.employeeId ?? null, open.id)
                tellInbox(this.events, open.id)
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
        return this.closed(() => this.db
            .query("UPDATE inbox_items SET status = 'done', updated_at = ? WHERE namespace = ? AND dedupe_key IN (?, ?) AND status IN ('open','seen') RETURNING id")
            .all(this.clock.now(), ns, dedupeKey, badKey(dedupeKey))) > 0
    }

    settleLines(lineIds: string[], opts: { keepRuns?: boolean } = {}): number {
        return this.closed(() => this.db
            .query(`UPDATE inbox_items SET status = 'done', updated_at = ?1 WHERE namespace = ?2 AND kind IN ('delivery','fault') AND status IN ('open','seen') AND line_id IN (SELECT value FROM json_each(?3))
                AND NOT (kind = 'fault' AND substr(json_extract(payload, '$.target'), 1, instr(json_extract(payload, '$.target'), ':')) IN (SELECT value FROM json_each(?4))) RETURNING id`)
            .all(this.clock.now(), this.namespace, JSON.stringify(lineIds), JSON.stringify(['account:', 'machine:', 'issue:', ...(opts.keepRuns ? ['run:'] : [])])))
    }

    /** Cards that go without the user: their pages hear of it (events/stream.ts). The change and its event together. */
    private closed(close: () => unknown[]): number {
        return this.db.transaction(() => {
            const rows = close() as { id: string }[]
            for (const { id } of rows) tellInbox(this.events, id)
            return rows.length
        })()
    }
}
