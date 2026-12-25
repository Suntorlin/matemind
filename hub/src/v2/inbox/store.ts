/**
 * Inbox reads and state changes. Writes of new items go only through InboxPort.put (I1).
 * State changes follow INBOX_STATE_MACHINE (I4). Answering a decision writes a user_decision
 * event and an outbox row (topic inbox.answered) for the waiting line (I3).
 */
import { INBOX_STATE_MACHINE, InboxItemSchema, type OutboxPayload, type InboxItem, type InboxStatus, type Refusal } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { OUTBOX_DEAD_RULE, replayOutboxRow } from '../kernel/outboxClaim'

export const INBOX_ANSWERED_TOPIC = 'inbox.answered' as const

type Row = {
    id: string
    namespace: string
    kind: string
    title: string
    line_id: string | null
    employee_id: string | null
    status: string
    payload: string
    dedupe_key: string | null
    count: number
    created_at: number
    updated_at: number
}

export function rowToItem(r: Row): InboxItem {
    return InboxItemSchema.parse({
        id: r.id,
        namespace: r.namespace,
        kind: r.kind,
        title: r.title,
        lineId: r.line_id,
        employeeId: r.employee_id,
        status: r.status,
        payload: JSON.parse(r.payload),
        dedupeKey: r.dedupe_key,
        count: r.count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    }) as InboxItem
}

/** The payload of a decision row, or null when it does not fit: for readers that take only some columns of the row. */
export function decisionPayload(raw: string): Extract<InboxItem, { kind: 'decision' }>['payload'] | null {
    try {
        const item = InboxItemSchema.parse({ id: 'x', namespace: '', kind: 'decision', title: '', lineId: null, employeeId: null, status: 'open', payload: JSON.parse(raw), dedupeKey: null, count: 1, createdAt: 0, updatedAt: 0 })
        return item.kind === 'decision' ? item.payload : null
    } catch {
        return null
    }
}

export const UNREADABLE_RULE = 'inbox.unreadable'
const reported = new Set<string>()

/**
 * One bad row must not take the whole list down, and must not vanish either: it shows as a fault with its own id and
 * title, so the user can still open it and put it away. The row itself stays as it is. Logged once per hub run.
 */
function readRow(r: Row): InboxItem {
    try {
        return rowToItem(r)
    } catch (err) {
        if (!reported.has(r.id)) {
            reported.add(r.id)
            console.error(`[v2] inbox item ${r.id} (${r.kind}) does not fit its schema; shown as unreadable:`, err)
        }
        const at = (n: unknown) => (Number.isInteger(n) && (n as number) >= 0 ? (n as number) : 0)
        return {
            id: r.id as InboxItem['id'],
            namespace: r.namespace,
            kind: 'fault',
            title: `这条读不出来：${r.title || '没有标题'}`,
            lineId: (r.line_id && r.line_id.length <= 128 ? r.line_id : null) as InboxItem['lineId'],
            employeeId: r.employee_id,
            status: r.status in INBOX_STATE_MACHINE ? (r.status as InboxStatus) : 'open',
            payload: { ruleKey: UNREADABLE_RULE, target: r.id, detail: `编号 ${r.id}，类型 ${r.kind}。原来的内容：${String(r.payload).slice(0, 500)}` },
            dedupeKey: r.dedupe_key,
            count: Math.max(1, at(r.count)),
            createdAt: at(r.created_at),
            updatedAt: at(r.updated_at),
        }
    }
}

export function getItem(kernel: V2Kernel, id: string): InboxItem | null {
    const row = kernel.db.query('SELECT * FROM inbox_items WHERE id = ? AND namespace = ?').get(id, kernel.namespace) as Row | null
    return row ? readRow(row) : null
}

/** Newest first. Cursor = "<updated_at>:<id>" of the last item of the previous page. */
export function listItems(kernel: V2Kernel, q: { status: 'open' | 'all'; limit: number; cursor?: string; kind?: InboxItem['kind'] }): { items: InboxItem[]; nextCursor: string | null } {
    const where = ['namespace = ?']
    const args: (string | number)[] = [kernel.namespace]
    // What was handed in for a thing that is over is not waiting to be looked at any more.
    if (q.status === 'open') where.push("status IN ('open','seen')", "NOT (kind = 'delivery' AND EXISTS (SELECT 1 FROM work_lines w WHERE w.id = inbox_items.line_id AND w.status IN ('closed','failed')))")
    if (q.kind) {
        where.push('kind = ?')
        args.push(q.kind)
    }
    if (q.cursor) {
        const i = q.cursor.indexOf(':')
        const at = Number(q.cursor.slice(0, i))
        const id = q.cursor.slice(i + 1)
        if (Number.isFinite(at) && id) {
            where.push('(updated_at < ? OR (updated_at = ? AND id < ?))')
            args.push(at, at, id)
        }
    }
    const rows = kernel.db.query(`SELECT * FROM inbox_items WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT ?`).all(...args, q.limit + 1) as Row[]
    const page = rows.slice(0, q.limit)
    const last = page[page.length - 1]
    return { items: page.map(readRow), nextCursor: rows.length > q.limit && last ? `${last.updated_at}:${last.id}` : null }
}

export type InboxAction =
    | { action: 'answer'; choice: string; note?: string }
    | { action: 'done' }
    | { action: 'dismiss' }
    | { action: 'reopen' }
    | { action: 'seen' }
    /** A dead outbox row of a critical topic: run it again by its original id. */
    | { action: 'replay' }

const TARGET: Record<Exclude<InboxAction['action'], 'answer' | 'replay'>, InboxStatus> = { done: 'done', dismiss: 'dismissed', reopen: 'open', seen: 'seen' }

export function act(kernel: V2Kernel, id: string, a: InboxAction): { ok: true; item: InboxItem } | Refusal {
    const item = getItem(kernel, id)
    if (!item) return { ok: false, code: 'not_found', message: `no inbox item ${id}` }
    const now = kernel.clock.now()
    const db = kernel.db
    if (a.action === 'answer') {
        if (item.kind !== 'decision') return { ok: false, code: 'invalid_input', message: 'only a decision can be answered', next: 'use done or dismiss' }
        if (item.status === 'done' || item.status === 'dismissed') return { ok: false, code: 'invalid_transition', message: `item is ${item.status}`, next: 'reopen it first' }
        const ids = item.payload.options.map((o) => o.id)
        if (ids.length > 0 && !ids.includes(a.choice) && !a.note) {
            return { ok: false, code: 'invalid_input', message: `choice must be one of ${ids.join(', ')}`, next: 'or give a note with your own answer' }
        }
        if (item.payload.source.startsWith('memory:') && !ids.includes(a.choice)) {
            // Words cannot settle which memory holds: they stay on the card as a note, and the card stays open.
            db.query('UPDATE inbox_items SET payload = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...item.payload, note: a.note }), now, id)
            return { ok: true, item: getItem(kernel, id)! }
        }
        const payload = { ...item.payload, answer: a.note && a.note !== a.choice ? `${a.choice}：${a.note}` : a.choice }
        // Nth answer of this item: answer, reopen and answer again inside one millisecond must not collide on the keys.
        // Counted from the outbox rows, which are never archived (events older than 90 days are).
        const nth = (db.query('SELECT COUNT(*) AS n FROM outbox WHERE id LIKE ?').get(`inbox.answered:${id}:%`) as { n: number }).n + 1
        db.transaction(() => {
            db.query("UPDATE inbox_items SET status = 'done', payload = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(payload), now, id)
            // An event holds 512 bytes and a Chinese character takes three: 200 of them refused the whole answer. The full words are in the payload.
            kernel.events.append({ type: 'user_decision', lineId: item.lineId, data: { inboxItemId: id, choice: a.choice.slice(0, 100) }, actor: 'user', dedupeKey: `user_decision:${id}:${nth}` })
            const answered: OutboxPayload<'inbox.answered'> = {
                inboxItemId: id,
                lineId: item.lineId,
                source: item.payload.source,
                choice: a.choice,
                note: a.note ?? null,
                // The waiting line reads the decision without opening the inbox.
                question: item.payload.question,
                choiceLabel: item.payload.options.find((o) => o.id === a.choice)?.label ?? null,
            }
            kernel.outbox.enqueue(INBOX_ANSWERED_TOPIC, answered, { id: `inbox.answered:${id}:${nth}` })
        })()
        return { ok: true, item: getItem(kernel, id)! }
    }
    if (a.action === 'replay') {
        if (item.kind !== 'fault' || item.payload.ruleKey !== OUTBOX_DEAD_RULE || !item.payload.target.startsWith('outbox:')) {
            return { ok: false, code: 'invalid_input', message: 'only a dead background step can be replayed', next: 'use done or dismiss' }
        }
        if (item.status === 'done' || item.status === 'dismissed') return { ok: false, code: 'invalid_transition', message: `item is ${item.status}`, next: 'reopen it first' }
        const outboxId = item.payload.target.slice('outbox:'.length)
        const replay = replayOutboxRow(db, outboxId, now)
        if (!replay.ok) {
            // Refused: the fault stays, with the reason (a spawn whose operation was abandoned).
            return replay.code === 'refused'
                ? { ok: false, code: 'conflict', message: replay.reason, next: 'open the line and start it again, or dismiss this item' }
                : { ok: false, code: 'conflict', message: replay.reason, next: 'refresh the inbox' }
        }
        // The item stays until the replay works: the dispatcher closes it then (kernel/outboxClaim.ts).
        db.query("UPDATE inbox_items SET status = 'seen', updated_at = ? WHERE id = ?").run(now, id)
        return { ok: true, item: getItem(kernel, id)! }
    }
    const to = TARGET[a.action]
    if (item.status === to) return { ok: true, item }
    if (!INBOX_STATE_MACHINE[item.status].includes(to)) {
        return { ok: false, code: 'invalid_transition', message: `cannot go from ${item.status} to ${to}` }
    }
    if (to === 'open' && item.dedupeKey) {
        const clash = db.query("SELECT id FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('open','seen') AND id <> ?").get(kernel.namespace, item.dedupeKey, id) as { id: string } | null
        if (clash) return { ok: false, code: 'conflict', message: `an open item already tracks this: ${clash.id}`, next: `open ${clash.id}` }
    }
    if (to === 'open' && item.kind === 'decision' && item.payload.answer !== undefined) {
        // Reopening a decision takes back its answer: an open decision has none.
        const { answer: _dropped, ...payload } = item.payload
        db.query('UPDATE inbox_items SET status = ?, payload = ?, updated_at = ? WHERE id = ?').run(to, JSON.stringify(payload), now, id)
    } else {
        db.query('UPDATE inbox_items SET status = ?, updated_at = ? WHERE id = ?').run(to, now, id)
    }
    return { ok: true, item: getItem(kernel, id)! }
}
