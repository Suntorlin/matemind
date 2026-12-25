/** 置顶, 归档 and 挂起 of items: marks on the user's own list, kept next to the line and never in it. */
import type { ItemMark } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'

type Row = { line_id: string; pinned_at: number | null; archived_at: number | null; snoozed_until: number | null }
const COLUMNS = 'line_id, pinned_at, archived_at, snoozed_until'
const view = (r: Row): ItemMark => ({ lineId: r.line_id, pinnedAt: r.pinned_at, archivedAt: r.archived_at, snoozedUntil: r.snoozed_until })

export function listMarks(kernel: V2Kernel): ItemMark[] {
    return (kernel.db.query(`SELECT ${COLUMNS} FROM item_marks WHERE namespace = ?`).all(kernel.namespace) as Row[]).map(view)
}

/** The same call twice changes nothing: a thing pinned already keeps its place (pinned: a time = that place). Lines that do not exist are left out. */
export function mark(kernel: V2Kernel, input: { lineIds: string[]; pinned?: boolean | number; archived?: boolean; snoozedUntil?: number | null }): ItemMark[] {
    const { db, namespace, clock } = kernel, now = clock.now()
    const set = (was: number | null, on: boolean | number | undefined) => (on === undefined ? was : typeof on === 'number' ? on : on ? was ?? now : null)
    return db.transaction(() => [...new Set(input.lineIds)].flatMap((id) => {
        if (!db.query('SELECT 1 FROM work_lines WHERE namespace = ? AND id = ?').get(namespace, id)) return []
        const was = db.query(`SELECT ${COLUMNS} FROM item_marks WHERE namespace = ? AND line_id = ?`).get(namespace, id) as Row | null
        const row: Row = { line_id: id, pinned_at: set(was?.pinned_at ?? null, input.pinned), archived_at: set(was?.archived_at ?? null, input.archived), snoozed_until: input.snoozedUntil === undefined ? was?.snoozed_until ?? null : input.snoozedUntil }
        if (row.pinned_at === null && row.archived_at === null && row.snoozed_until === null) db.query('DELETE FROM item_marks WHERE namespace = ? AND line_id = ?').run(namespace, id)
        else db.query('INSERT INTO item_marks (namespace, line_id, pinned_at, archived_at, snoozed_until) VALUES (?, ?, ?, ?, ?) ON CONFLICT (namespace, line_id) DO UPDATE SET pinned_at = excluded.pinned_at, archived_at = excluded.archived_at, snoozed_until = excluded.snoozed_until').run(namespace, id, row.pinned_at, row.archived_at, row.snoozed_until)
        return [view(row)]
    })).immediate()
}
