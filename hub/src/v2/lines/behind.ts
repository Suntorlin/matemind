/**
 * What the same sender wrote next, and still waits: a round takes one work line, so 「接着做」 would go alone while the 「停」 sent a
 * moment later stands behind it. It is shown under the words of the round. The
 * rows stay as they are: each still comes in its own round and is answered there, on its own line.
 */
import type { Database } from 'bun:sqlite'
import { ownWords } from '../kernel/ownWords'
import type { QueueRow, RoundRow } from './store'

/** The newest ones, when more wait. */
export const BEHIND_MAX = 10
/** Letters of one message, and of all together. The end of a long one is kept too: a change of mind often stands there. */
export const BEHIND_EACH = 1_200
export const BEHIND_ALL = 6_000

/**
 * The rows behind this round, oldest first. Up to its claim only: the same round reads the same when it is sent again. Between private
 * words only: a scheduled run and a group have a scope of their own, and nothing goes from one into the other. No sender (the user,
 * Matemind) matches nothing.
 */
export function rowsBehind(db: Database, round: Pick<RoundRow, 'id' | 'destination_line_id' | 'scope' | 'created_at'>): QueueRow[] {
    if (!round.scope.startsWith('private:')) return []
    return db.query<QueueRow, [string, number, string]>(
        `SELECT q.* FROM line_queue q WHERE q.destination_line_id = ?1 AND q.status = 'pending' AND q.scope LIKE 'private:%' AND q.kind <> 'notice' AND q.created_at <= ?2
           AND EXISTS (SELECT 1 FROM line_queue r WHERE r.round_id = ?3 AND r.sender_line_id = q.sender_line_id AND (r.created_at < q.created_at OR (r.created_at = q.created_at AND r.rowid < q.rowid)))
         ORDER BY q.created_at, q.rowid`).all(round.destination_line_id, round.created_at, round.id)
}

/** HH:MM:SS, on the clock of this machine; with the day when it is not the day of the round. */
function timeOf(at: number, round: number): string {
    const two = (n: number) => String(n).padStart(2, '0'), d = new Date(at)
    const day = d.toDateString() === new Date(round).toDateString() ? '' : `${two(d.getMonth() + 1)}-${two(d.getDate())} `
    return `${day}${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

function quoted(text: string): string {
    // Its [m:x] marker goes: this is not that message, only word of it (as in noticeText). Its background goes too.
    const words = ownWords(text).replace(/\[m:[A-Za-z0-9_.-]+\]/g, '').replaceAll('【背景】', '【 背景】').trim(), letters = [...words]
    if (letters.length <= BEHIND_EACH) return words
    const head = Math.floor(BEHIND_EACH * 2 / 3), tail = BEHIND_EACH - head
    return `${letters.slice(0, head).join('')}\n……（中间略去 ${letters.length - head - tail} 字，送到时是全文）……\n${letters.slice(-tail).join('')}`
}

/** The lines under the words of a round. '' when nobody in it wrote more. free: its control line is open and not paused, so it will come. */
export function behindNote(db: Database, round: Pick<RoundRow, 'id' | 'destination_line_id' | 'scope' | 'created_at'>, free: (q: QueueRow) => boolean, from: (q: QueueRow) => string): string {
    const rows = rowsBehind(db, round).filter(free)
    if (!rows.length) return ''
    // The newest first until it is full: the last word counts.
    const shown: { q: QueueRow; text: string }[] = []
    let left = BEHIND_ALL
    for (const q of rows.slice(-BEHIND_MAX).reverse()) {
        const text = quoted(q.text)
        if (shown.length && text.length > left) break
        left -= text.length
        shown.unshift({ q, text })
    }
    const more = rows.length - shown.length
    const sent = db.query<{ sender: string; at: number }, [string]>('SELECT sender_line_id AS sender, created_at AS at FROM line_queue WHERE round_id = ? AND sender_line_id IS NOT NULL ORDER BY created_at, rowid').all(round.id)
    const parts = [...new Set(shown.map((s) => s.q.sender_line_id!))].map((sender) => {
        const mine = shown.filter((s) => s.q.sender_line_id === sender)
        const times = sent.filter((s) => s.sender === sender).map((s) => timeOf(s.at, round.created_at)).join('、')
        return [`${from(mine[0]!.q)} 上面的话发于 ${times}。同一位后来又发了：`, ...mine.map(({ q, text }) => `[${timeOf(q.created_at, round.created_at)} ${q.kind}] ${text}`)].join('\n')
    })
    return [
        `开始前先看：上面的话发出后，同一位发送者又发了 ${rows.length} 条，还在排队。`,
        ...(more ? [`这里只列最近的 ${shown.length} 条，另外 ${more} 条更早。`] : []),
        ...parts,
        '同一位发送者的话前后不一致时，以后发的为准，不要再照旧的做。用户的话不受影响。',
        '排队的每一条随后都会照常送到。要回答的、新派的活，等它送到再答、再做。',
    ].join('\n')
}
