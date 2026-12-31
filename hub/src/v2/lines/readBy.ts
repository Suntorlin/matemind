/**
 * Who reads what a session says at the end of a round. The link check at the end of a turn (cli shareLinkReminder.ts) is for replies to the
 * user. A clone is not held for it: nobody but the line that opened it
 * reads what it says.
 *
 * Said only when it is sure that another line reads it. Everything else (a thing of the user, a schedule, a result that came back to
 * an employee's dialogue) is as before.
 */
import type { Database } from 'bun:sqlite'
import { holdsUserWords } from './breakOff'
import type { RoundRow } from './store'

export function readByOf(db: Database, round: Pick<RoundRow, 'id' | 'destination_line_id'>): 'line' | undefined {
    const line = db.query<{ kind: string; upstream: string }, [string]>('SELECT kind, upstream FROM work_lines WHERE id = ?').get(round.destination_line_id)
    // The user can speak in any line: that round is a talk with them.
    if (!line || holdsUserWords(db, round.id)) return undefined
    if (line.upstream === 'line') return 'line'
    // An ask or a tell has no session of its own: it comes to the dialogue of the employee, and the one who sent it reads the answer.
    if (line.kind !== 'main' && line.kind !== 'key') return undefined
    const { n, sent } = db.query<{ n: number; sent: number }, [string]>(`SELECT COUNT(*) AS n, COALESCE(SUM(kind IN ('ask','tell') AND sender_line_id IS NOT NULL), 0) AS sent FROM line_queue WHERE round_id = ?`).get(round.id)!
    return n > 0 && n === sent ? 'line' : undefined
}
