import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'

/**
 * The things an employee works on (事项), as the recorder groups them from the main sessions' turns: one item is
 * one matter ("上线博客方案"), with its events in order (the user's asks and decisions, the progress, the reports).
 * Each event points back to the turn it came from. The recorder only reads turns; the main sessions never see this.
 */
export const EMPLOYEE_ITEM_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS employee_items (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        employee_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        progress TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_employee_items_employee ON employee_items(namespace, employee_id, updated_at);
    CREATE TABLE IF NOT EXISTS employee_item_events (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL,
        namespace TEXT NOT NULL,
        session_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        user_message_id TEXT,
        kind TEXT NOT NULL,
        note TEXT NOT NULL,
        report_id TEXT,
        at INTEGER NOT NULL,
        UNIQUE(session_id, turn_index)
    );
    CREATE INDEX IF NOT EXISTS idx_employee_item_events_item ON employee_item_events(item_id, at);
    CREATE TABLE IF NOT EXISTS employee_recorder_cursors (
        session_id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
`

export type EmployeeItemStatus = 'open' | 'done'
/** ask: the user asked for work; decision: the user chose; progress: the employee moved it on; report: it reported. */
export type EmployeeItemEventKind = 'ask' | 'decision' | 'progress' | 'report'

export type StoredEmployeeItem = {
    id: string
    namespace: string
    employeeId: string
    title: string
    status: EmployeeItemStatus
    progress: string
    createdAt: number
    updatedAt: number
}

export type StoredEmployeeItemEvent = {
    id: string
    itemId: string
    sessionId: string
    turnIndex: number
    userMessageId: string | null
    kind: EmployeeItemEventKind
    note: string
    reportId: string | null
    at: number
}

type ItemRow = { id: string; namespace: string; employee_id: string; title: string; status: string; progress: string; created_at: number; updated_at: number }
type EventRow = { id: string; item_id: string; session_id: string; turn_index: number; user_message_id: string | null; kind: string; note: string; report_id: string | null; at: number }

const toItem = (row: ItemRow): StoredEmployeeItem => ({
    id: row.id, namespace: row.namespace, employeeId: row.employee_id, title: row.title,
    status: row.status === 'done' ? 'done' : 'open', progress: row.progress, createdAt: row.created_at, updatedAt: row.updated_at
})
const toEvent = (row: EventRow): StoredEmployeeItemEvent => ({
    id: row.id, itemId: row.item_id, sessionId: row.session_id, turnIndex: row.turn_index, userMessageId: row.user_message_id,
    kind: (['ask', 'decision', 'progress', 'report'].includes(row.kind) ? row.kind : 'progress') as EmployeeItemEventKind,
    note: row.note, reportId: row.report_id, at: row.at
})

export class EmployeeItemStore {
    constructor(private readonly db: Database) {}

    /** The employee's items, newest activity first; open ones and those done since `doneSince`. */
    list(namespace: string, employeeId: string | null, doneSince: number): StoredEmployeeItem[] {
        const rows = employeeId
            ? this.db.prepare(`SELECT * FROM employee_items WHERE namespace = ? AND employee_id = ? AND (status = 'open' OR updated_at >= ?) ORDER BY updated_at DESC LIMIT 300`).all(namespace, employeeId, doneSince)
            : this.db.prepare(`SELECT * FROM employee_items WHERE namespace = ? AND (status = 'open' OR updated_at >= ?) ORDER BY updated_at DESC LIMIT 500`).all(namespace, doneSince)
        return (rows as ItemRow[]).map(toItem)
    }

    get(id: string, namespace: string): StoredEmployeeItem | null {
        const row = this.db.prepare('SELECT * FROM employee_items WHERE id = ? AND namespace = ?').get(id, namespace) as ItemRow | null
        return row ? toItem(row) : null
    }

    create(input: { namespace: string; employeeId: string; title: string; at: number }): StoredEmployeeItem {
        const id = randomUUID().slice(0, 12)
        this.db.prepare('INSERT INTO employee_items (id, namespace, employee_id, title, status, progress, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(id, input.namespace, input.employeeId, input.title, 'open', '', input.at, input.at)
        return this.get(id, input.namespace)!
    }

    update(id: string, namespace: string, patch: { title?: string; status?: EmployeeItemStatus; progress?: string; at?: number }): void {
        const item = this.get(id, namespace)
        if (!item) return
        this.db.prepare('UPDATE employee_items SET title = ?, status = ?, progress = ?, updated_at = ? WHERE id = ? AND namespace = ?')
            .run(patch.title ?? item.title, patch.status ?? item.status, patch.progress ?? item.progress, Math.max(item.updatedAt, patch.at ?? item.updatedAt), id, namespace)
    }

    /** One event per turn: recording a turn again replaces its event. */
    addEvent(input: Omit<StoredEmployeeItemEvent, 'id'> & { namespace: string }): void {
        this.db.prepare(`
            INSERT INTO employee_item_events (id, item_id, namespace, session_id, turn_index, user_message_id, kind, note, report_id, at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(session_id, turn_index) DO UPDATE SET item_id = excluded.item_id, kind = excluded.kind, note = excluded.note, report_id = excluded.report_id
        `).run(randomUUID(), input.itemId, input.namespace, input.sessionId, input.turnIndex, input.userMessageId, input.kind, input.note, input.reportId, input.at)
    }

    events(itemIds: string[]): Map<string, StoredEmployeeItemEvent[]> {
        const out = new Map<string, StoredEmployeeItemEvent[]>()
        if (itemIds.length === 0) return out
        const rows = this.db.prepare(`SELECT * FROM employee_item_events WHERE item_id IN (${itemIds.map(() => '?').join(',')}) ORDER BY at ASC`).all(...itemIds) as EventRow[]
        for (const row of rows) {
            const list = out.get(row.item_id) ?? []
            list.push(toEvent(row))
            out.set(row.item_id, list)
        }
        return out
    }

    /** Moves every event of `fromId` to `intoId` and drops `fromId`: the user merges two names of one matter. */
    merge(fromId: string, intoId: string, namespace: string): void {
        this.db.prepare('UPDATE employee_item_events SET item_id = ? WHERE item_id = ? AND namespace = ?').run(intoId, fromId, namespace)
        const from = this.get(fromId, namespace)
        if (from) this.update(intoId, namespace, { at: from.updatedAt })
        this.db.prepare('DELETE FROM employee_items WHERE id = ? AND namespace = ?').run(fromId, namespace)
    }

    cursor(sessionId: string): number | null {
        const row = this.db.prepare('SELECT turn_index FROM employee_recorder_cursors WHERE session_id = ?').get(sessionId) as { turn_index: number } | null
        return row ? row.turn_index : null
    }

    setCursor(sessionId: string, namespace: string, turnIndex: number, at: number): void {
        this.db.prepare(`
            INSERT INTO employee_recorder_cursors (session_id, namespace, turn_index, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(session_id) DO UPDATE SET turn_index = MAX(turn_index, excluded.turn_index), updated_at = excluded.updated_at
        `).run(sessionId, namespace, turnIndex, at)
    }
}
