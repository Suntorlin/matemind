/**
 * What an employee sends out by itself has no row of its own: a list of every helper is a mess. It counts in the row it was sent out for: while it works, that row is 在做.
 *
 * A row for itself needs something of the user: they began it, wrote in it, pinned it or put it with other things. What came from the old
 * system has one too, for nobody knows who began that.
 *
 * What it was sent out for is not written down anywhere. The round it was opened in says it: that round heard the words of the user, a
 * question of another item, or the result of an earlier helper, which leads on to the round that one came from.
 */
import type { Database } from 'bun:sqlite'
import { TYPED, WORK_SQL } from './talks'

/** l: work_lines, p: the line above it (LEFT JOIN). */
export const HELPER_SQL = (l: string, p: string) => `(${p}.kind = 'main' AND ${l}.upstream = 'line' AND ${WORK_SQL(l, p)}
    AND NOT EXISTS (SELECT 1 FROM line_specs o WHERE o.line_id = ${l}.id AND o.legacy_ref IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id = ${l}.id AND ${TYPED})
    AND NOT EXISTS (SELECT 1 FROM item_marks o WHERE o.line_id = ${l}.id AND o.pinned_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM item_group_members o WHERE o.line_id = ${l}.id))`

/** A row of line_queue (q) with its command (c): Matemind gave a question back to who asked it, with what to do instead (desk/reportGate.ts). Its work on the same words goes on in that round. */
export const SENT_BACK = "(q.kind = 'notice' AND c.actor_id = 'system:desk')"

type Line = { id: string; kind: string; parent_id: string | null; upstream: string; created_at: number; above: string | null; ask: string | null }
type Heard = { work: string; sender: string | null; own: number }

/** Reads who sent out what, and what for. Made anew for each request, like the facts. */
export class Helpers {
    private readonly known = new Map<string, boolean>()
    private readonly from = new Map<string, string | null>()
    private open: Map<string, string[]> | undefined

    constructor(private readonly db: Database, private readonly namespace: string) {}

    /** For a list: one statement for all of it. */
    load(ids: readonly string[]): void {
        const fresh = ids.filter((id) => !this.known.has(id))
        if (!fresh.length) return
        for (const id of fresh) this.known.set(id, false)
        for (const r of this.db.query(`SELECT l.id FROM json_each(?) i JOIN work_lines l ON l.id = i.value JOIN work_lines p ON p.id = l.parent_id WHERE ${HELPER_SQL('l', 'p')}`).all(JSON.stringify(fresh)) as { id: string }[]) this.known.set(r.id, true)
    }

    is(id: string): boolean { this.load([id]); return this.known.get(id)! }

    /** The helpers that are not over, by the row they were sent out for. */
    under(id: string): string[] {
        if (!this.open) {
            this.open = new Map()
            for (const { id: helper } of this.db.query(`SELECT l.id FROM work_lines l JOIN work_lines p ON p.id = l.parent_id
                WHERE l.namespace = ? AND l.status IN ('opening','running','blocked','delivered') AND ${HELPER_SQL('l', 'p')} ORDER BY l.created_at, l.rowid`).all(this.namespace) as { id: string }[]) {
                this.known.set(helper, true)
                const row = this.rowOf(helper)
                if (row) this.open.set(row, [...(this.open.get(row) ?? []), helper])
            }
        }
        return this.open.get(id) ?? []
    }

    /** The item, or the dialogue of an employee, that this line works for. null: a schedule, or nobody can tell. */
    rowOf(id: string): string | null {
        const had = this.from.get(id)
        if (had !== undefined) return had
        this.from.set(id, null) // two that lead to each other lead nowhere
        const row = this.find(id)
        this.from.set(id, row)
        return row
    }

    private find(id: string): string | null {
        let top = this.line(id)
        while (top?.parent_id && top.above !== 'main' && top.above !== 'key') top = this.line(top.parent_id)
        if (!top || top.upstream === 'schedule') return null // the row of a scheduled run stays as it is
        if (!top.parent_id) return top.kind === 'main' || top.kind === 'key' ? null : top.id
        if ((top.kind === 'clone' || top.kind === 'task') && !this.is(top.id)) return top.id
        // An employee sent it out, in its dialogue: a helper, or words to a colleague.
        if (top.ask) return this.rowOf(top.ask)
        const heard = this.db.query(`SELECT q.work_line_id AS work, q.sender_line_id AS sender, (${TYPED}) OR c.request_id LIKE 'answered:%' AS own FROM line_queue q JOIN line_commands c ON c.id = q.command_id
            WHERE q.round_id = (SELECT r.id FROM line_rounds r WHERE r.destination_line_id = ? AND r.created_at <= ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) ORDER BY q.created_at, q.rowid`).all(top.parent_id, top.created_at) as Heard[]
        if (heard.some((q) => q.own)) return top.parent_id
        for (const q of heard) {
            const by = q.work !== top.parent_id ? q.work : q.sender, row = by && by !== top.id ? this.rowOf(by) : null
            if (row) return row
        }
        return null
    }

    private line(id: string): Line | null {
        return this.db.query('SELECT l.id, l.kind, l.parent_id, l.upstream, l.created_at, p.kind AS above, s.linked_ask_line_id AS ask FROM work_lines l LEFT JOIN work_lines p ON p.id = l.parent_id LEFT JOIN line_specs s ON s.line_id = l.id WHERE l.id = ?').get(id) as Line | null
    }

    /**
     * What else in this dialogue is about the user's words: the rounds after them that heard a helper sent out for them, or a colleague asked
     * for them, back to the last one that is over; and what waits from those. The answer to the user is most often there.
     */
    goesOn(main: string, since: number): { rounds: string[]; words: string[] } {
        const rounds: string[] = [], words: string[] = []
        // Newest first, what waits before all: one statement, for a busy dialogue has hundreds of rounds.
        const heard = this.db.query(`SELECT q.id, q.round_id AS round, r.status, q.work_line_id AS work, q.sender_line_id AS sender FROM line_queue q
            JOIN work_lines w ON w.id = q.work_line_id JOIN work_lines s ON s.id = q.sender_line_id LEFT JOIN line_rounds r ON r.id = q.round_id
            WHERE q.destination_line_id = ?1 AND ?1 IN (w.parent_id, s.parent_id) AND q.kind <> 'notice' AND (q.status = 'pending' OR r.created_at > ?2) ORDER BY r.id IS NOT NULL, r.created_at DESC, r.rowid DESC`).all(main, since) as { id: string; round: string | null; status: string | null; work: string; sender: string }[]
        for (const q of heard) {
            if (q.round !== null && rounds.includes(q.round)) continue
            if (this.rowOf(q.work !== main ? q.work : q.sender) !== main) continue
            if (q.round === null) { words.push(q.id); continue }
            rounds.push(q.round)
            if (q.status === 'completed') break
        }
        return { rounds, words }
    }

    /** A question from one of these rounds came back to this dialogue: the round that heard so goes on with them, and what waits does too. */
    cameBack(main: string, since: number, about: ReadonlySet<string>): { rounds: string[]; words: string[] } {
        const rounds: string[] = [], words: string[] = []
        for (const q of this.db.query(`SELECT q.id, q.round_id AS round, q.status, (SELECT r.id FROM line_rounds r WHERE r.destination_line_id = ?1 AND r.created_at <= q.created_at ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS asked
            FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id = ?1 AND q.created_at > ?2 AND ${SENT_BACK} ORDER BY q.created_at, q.rowid`).all(main, since) as { id: string; round: string | null; status: string; asked: string | null }[]) {
            if (!q.asked || !(about.has(q.asked) || rounds.includes(q.asked))) continue
            if (q.round !== null) rounds.push(q.round)
            else if (q.status === 'pending') words.push(q.id)
        }
        return { rounds, words }
    }
}
