/** 置顶, 归档, 挂起 and 知道了 of items: marks on the user's own list, kept next to the line and never in it. */
import { idsForEvents, type ItemMark } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'

type Row = { line_id: string; pinned_at: number | null; archived_at: number | null; snoozed_until: number | null; seen_at: number | null }
const COLUMNS = 'line_id, pinned_at, archived_at, snoozed_until, seen_at'
const view = (r: Row): ItemMark => ({ lineId: r.line_id, pinnedAt: r.pinned_at, archivedAt: r.archived_at, snoozedUntil: r.snoozed_until, ...(r.seen_at === null ? {} : { seenAt: r.seen_at }) })

export function listMarks(kernel: V2Kernel): ItemMark[] {
    return (kernel.db.query(`SELECT ${COLUMNS} FROM item_marks WHERE namespace = ?`).all(kernel.namespace) as Row[]).map(view)
}

/** The same call twice changes nothing: a thing pinned already keeps its place (pinned: a time = that place). Lines that do not exist are left out. */
export function mark(kernel: V2Kernel, input: { lineIds: string[]; pinned?: boolean | number; archived?: boolean; snoozedUntil?: number | null; seen?: number | null }): ItemMark[] {
    const { db, namespace, clock } = kernel, now = clock.now()
    const set = (was: number | null, on: boolean | number | undefined) => (on === undefined ? was : typeof on === 'number' ? on : on ? was ?? now : null)
    const changed: string[] = []
    return db.transaction(() => {
        const marks = [...new Set(input.lineIds)].flatMap((id) => {
            if (!db.query('SELECT 1 FROM work_lines WHERE namespace = ? AND id = ?').get(namespace, id)) return []
            const was = db.query(`SELECT ${COLUMNS} FROM item_marks WHERE namespace = ? AND line_id = ?`).get(namespace, id) as Row | null
            const row: Row = { line_id: id, pinned_at: set(was?.pinned_at ?? null, input.pinned), archived_at: set(was?.archived_at ?? null, input.archived), snoozed_until: input.snoozedUntil === undefined ? was?.snoozed_until ?? null : input.snoozedUntil, seen_at: input.seen === undefined ? was?.seen_at ?? null : input.seen }
            if (row.pinned_at === null && row.archived_at === null && row.snoozed_until === null && row.seen_at === null) db.query('DELETE FROM item_marks WHERE namespace = ? AND line_id = ?').run(namespace, id)
            else db.query('INSERT INTO item_marks (namespace, line_id, pinned_at, archived_at, snoozed_until, seen_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (namespace, line_id) DO UPDATE SET pinned_at = excluded.pinned_at, archived_at = excluded.archived_at, snoozed_until = excluded.snoozed_until, seen_at = excluded.seen_at').run(namespace, id, row.pinned_at, row.archived_at, row.snoozed_until, row.seen_at)
            if ((['pinned_at', 'archived_at', 'snoozed_until', 'seen_at'] as const).some((k) => row[k] !== (was?.[k] ?? null))) changed.push(id)
            return [view(row)]
        })
        // Other devices of the user (events/stream.ts).
        for (const lineIds of idsForEvents(changed)) kernel.events.append({ type: 'item_marked', lineId: null, data: { lineIds }, actor: 'user' })
        return marks
    }).immediate()
}
