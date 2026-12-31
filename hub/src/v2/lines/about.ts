/**
 * What a round of a dialogue is about: which words of the user it goes back to. Else a page about a report
 * opens on the result of a scheduled check. The page puts the newest words that are about those of the user on top, and no others.
 *
 * It is written down nowhere, so it is read from who sent out what, like helpers.ts does it for the rows of 事项, but down to the round: a
 * result comes from a line; that line was opened, or written to, in rounds of this dialogue; and so on, back to rounds that heard the user.
 */
import type { Database } from 'bun:sqlite'
import { SENT_BACK } from './helpers'

export interface About {
    /** Rounds of this line with words of its asker, this one included. None: a schedule, a notice, or what a colleague wanted. */
    rounds: string[]
    /** It asked the user something, or handed something in to them by itself: that is for the user whatever it is about. */
    toUser: boolean
}

type Heard = { round: string; kind: string; work: string; sender: string | null; at: number }
type Round = { id: string; at: number; until: number | null }
/** So long after a round what it did can still be written down. */
const GRACE = 60_000
const add = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const had = m.get(k); if (had) had.push(v); else m.set(k, [v]) }

/** Made anew for each request, for one line. It reads the line once, and only when a round is asked for: a busy dialogue has hundreds of them. */
export class Abouts {
    private readonly known = new Map<string, string[]>()
    private readonly under = new Map<string, string | null>()
    private all: ReturnType<Abouts['read']> | undefined
    constructor(private readonly db: Database, private readonly line: string) {}

    of(round: string): About | undefined {
        const all = this.all ??= this.read(), r = all.byId.get(round)
        return r ? { rounds: this.back(round), toUser: all.asked.some((at) => at >= r.at && at <= (r.until ?? Infinity) + GRACE) } : undefined
    }

    private read() {
        const rounds = this.db.query('SELECT id, created_at AS at, finished_at AS until FROM line_rounds WHERE destination_line_id = ? ORDER BY created_at, rowid').all(this.line) as Round[]
        const heard = new Map<string, Heard[]>(), own = new Set<string>(), wrote = new Map<string, number[]>(), opened = new Map<string, { at: number; scheduled: boolean }>()
        for (const q of this.db.query(`SELECT q.round_id AS round, q.kind, q.work_line_id AS work, q.sender_line_id AS sender, q.created_at AS at FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id = ? AND q.round_id IS NOT NULL AND (q.kind <> 'notice' OR ${SENT_BACK}) ORDER BY q.created_at, q.rowid`).all(this.line) as Heard[]) {
            add(heard, q.round, q)
            // Words of the user, or what the line was opened with.
            if (q.kind !== 'notice' && (!q.sender || q.kind === 'trigger')) own.add(q.round)
        }
        for (const l of this.db.query('SELECT w.id, w.created_at AS at, w.upstream, s.assignee_line_id AS who FROM work_lines w LEFT JOIN line_specs s ON s.line_id = w.id WHERE w.parent_id = ?').all(this.line) as { id: string; at: number; upstream: string; who: string | null }[]) {
            opened.set(l.id, { at: l.at, scheduled: l.upstream === 'schedule' })
            if (l.who) add(wrote, l.who, l.at)
        }
        for (const q of this.db.query("SELECT destination_line_id AS to_, created_at AS at FROM line_queue WHERE sender_line_id = ? AND kind <> 'notice'").all(this.line) as { to_: string; at: number }[]) add(wrote, q.to_, q.at)
        return { rounds, byId: new Map(rounds.map((r) => [r.id, r])), heard, own, wrote, opened, asked: this.asked() }
    }

    private back(round: string): string[] {
        const had = this.known.get(round)
        if (had) return had
        this.known.set(round, []) // two that lead to each other lead nowhere
        const all = this.all!, out = new Set<string>()
        if (all.own.has(round)) out.add(round)
        for (const q of all.heard.get(round) ?? []) {
            // A question of its own came back with 「do it to the end」: it goes on with what it asked that in.
            if (q.kind === 'notice') { const asked = this.roundAt(q.at); if (asked && asked !== round) for (const id of this.back(asked)) out.add(id); continue }
            if (!q.sender || q.kind === 'trigger') continue
            const helper = this.sentOut(q.work !== this.line ? q.work : q.sender), began = helper ? all.opened.get(helper)! : undefined
            // A run of a schedule stands under the dialogue of its employee, but nobody opened it there.
            if (began?.scheduled) continue
            // Opened for words of the user, at any distance.
            const from = began && this.roundAt(began.at)
            if (from && from !== round) for (const id of this.back(from)) out.add(id)
            // Written to: only in a round of theirs, for employees write to each other about anything. The last such round counts.
            const before = all.byId.get(round)!.at, said = (all.wrote.get(helper ?? q.sender) ?? []).filter((at) => at < before).sort((a, b) => b - a).map((at) => this.roundAt(at)).find((r) => r && all.own.has(r))
            if (said) out.add(said)
        }
        const list = [...out]
        this.known.set(round, list)
        return list
    }

    /** The line right under this one that `id` is, or works for. null: it is of somebody else. */
    private sentOut(id: string): string | null {
        const had = this.under.get(id)
        if (had !== undefined) return had
        let found: string | null = null
        for (let at: string | null = id, n = 0; at && !found && n < 8; n++) {
            if (this.all!.opened.has(at)) found = at
            else at = (this.db.query('SELECT parent_id AS up FROM work_lines WHERE id = ?').get(at) as { up: string | null } | null)?.up ?? null
        }
        this.under.set(id, found)
        return found
    }

    /** The round that ran at that moment, or the last one before it. */
    private roundAt(at: number): string | undefined {
        const { rounds } = this.all!
        let lo = 0, hi = rounds.length
        while (lo < hi) { const mid = (lo + hi) >> 1; if (rounds[mid]!.at <= at) lo = mid + 1; else hi = mid }
        return rounds[lo - 1]?.id
    }

    /** When it asked the user something, or handed something in to them by itself. */
    private asked(): number[] {
        const at = (sql: string) => (this.db.query(sql).all(this.line) as { at: number }[]).map((r) => r.at)
        // What the system handed in for it (代交) is no word that it is done.
        const given = at("SELECT d.created_at AS at FROM deliveries d LEFT JOIN line_commands c ON c.id = d.command_id WHERE d.line_id = ? AND d.to_line_id IS NULL AND d.source_ref IS NULL AND coalesce(c.request_id, '') NOT LIKE 'unsaid:%'")
        const cards = at("SELECT created_at AS at FROM inbox_items WHERE line_id = ? AND kind = 'decision'")
        try { return [...given, ...cards, ...at("SELECT created_at AS at FROM reports WHERE session_id IN (SELECT session_id FROM line_bindings WHERE line_id = ?) AND instr(markdown, char(10) || '```decide') > 0")] } catch { return [...given, ...cards] /* a bare v2 database has no reports */ }
    }
}
