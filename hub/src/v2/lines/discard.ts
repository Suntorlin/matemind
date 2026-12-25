/**
 * 撤回 right after 「记一件」 or 「交代一件」: the thing goes away as if it was never there. A close would leave it in
 * 「做完的」. Only for a thing that nobody touched since: it never started, has nothing under it and holds one message, the
 * words it was written with. All or nothing, in one transaction.
 */
import type { V2Kernel } from '../kernel/ports'
import { refuse } from './errors'
import { EVENT_DATA_MAX_BYTES } from '@matemind/protocol/v2'

/** The event of a discard, by its requestId: a replay answers from it (contract .26.23). */
export function discardedBy(kernel: V2Kernel, requestId: string): { lineId: string; line?: unknown } | null {
    const row = kernel.db.query<{ data: string }, [string]>('SELECT data FROM line_events WHERE dedupe_key = ?').get(`discard:${requestId}`)
    return row ? (JSON.parse(row.data) as { lineId: string; line?: unknown }) : null
}

export function discardNote(kernel: V2Kernel, lineId: string, requestId: string, view?: unknown): void {
    const { db, namespace } = kernel
    const count = (sql: string, ...args: string[]) => db.query<{ n: number }, string[]>(`SELECT count(*) AS n FROM ${sql}`).get(...args)!.n
    db.transaction(() => {
        const words = db.query<{ id: string; command_id: string; status: string }, [string, string, string]>('SELECT id, command_id, status FROM line_queue WHERE work_line_id = ? OR destination_line_id = ? OR control_line_id = ?').all(lineId, lineId, lineId)
        const untouched =
            count(`work_lines WHERE id = ? AND namespace = ? AND kind IN ('task', 'clone') AND status = 'opening' AND current_session_id IS NULL`, lineId, namespace) === 1 &&
            count(`line_specs WHERE line_id = ? AND legacy_ref IS NULL`, lineId) === 1 &&
            count(`line_pause_holds WHERE line_id = ? AND reason NOT IN ('draft', 'trial') AND released_at IS NULL`, lineId) === 0 &&
            words.length <= 1 && words.every((q) => q.status === 'pending') &&
            count('work_lines WHERE parent_id = ?', lineId) + count('spawn_operations WHERE line_id = ?', lineId) + count('line_rounds WHERE destination_line_id = ?', lineId) + count('deliveries WHERE line_id = ? OR to_line_id = ?', lineId, lineId) === 0
        if (!untouched) refuse('invalid_transition', '这件事后来动过了，不能直接拿掉。', '不要了就归档或关闭。')
        for (const q of words) {
            // Its words are not distilled into memory any more; an ingest that runs now settles by its own rule.
            db.query(`UPDATE outbox SET status = 'done', done_at = ?, error = 'taken back' WHERE topic = 'memory.ingest' AND status = 'pending' AND json_extract(payload, '$.sourceRef') = ?`).run(kernel.clock.now(), `message:${q.id}`)
            db.query('DELETE FROM line_queue WHERE id = ?').run(q.id)
            db.query('DELETE FROM line_commands WHERE id = ? AND NOT EXISTS (SELECT 1 FROM line_queue WHERE command_id = line_commands.id)').run(q.command_id)
        }
        db.query('DELETE FROM item_marks WHERE namespace = ? AND line_id = ?').run(namespace, lineId)
        db.query('DELETE FROM line_events WHERE namespace = ? AND line_id = ?').run(namespace, lineId)
        db.query('DELETE FROM line_event_daily WHERE namespace = ? AND line_id = ?').run(namespace, lineId)
        db.query('DELETE FROM work_lines WHERE id = ?').run(lineId) // its spec, holds and memberships go with it
        // The record that it was there and taken back, in the same transaction. The view rides along when it fits.
        const data = { lineId, requestId, line: view }
        const fits = Buffer.byteLength(JSON.stringify(data)) <= EVENT_DATA_MAX_BYTES
        kernel.events.append({ type: 'line_discarded', lineId: null, data: fits ? data : { lineId, requestId }, actor: 'user', dedupeKey: `discard:${requestId}` })
    }).immediate()
}
