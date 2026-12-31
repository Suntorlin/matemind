/**
 * What the lists read about their items, for all of them at once: the number of statements does not grow with the items
 *. Rows only. The rules are in standing.ts,
 * the last words in conclusion.ts.
 */
import type { V2Kernel } from '../kernel/ports'
import { changesOf } from '../kernel/changes'
import { PROGRESS_EVENTS } from '../monitor/stuck'
import { Helpers } from './helpers'
import { XIAOHA_NOTE, type ConclusionSource } from './conclusion'
import type { RunOf } from './runReports'
import { QUICK_HOLD } from './scheduler'
import type { DeliveryRow, HoldRow, LineRow } from './store'
import { putAwayAfterMs, readTalks, type Talk } from './talks'
import type { Wait } from './waits'

export interface ItemSpec { line_id: string; employee_id: string | null; title: string | null; brief: string | null; legacy_ref: string | null }
export interface Mark { archived: number | null; until: number | null; seen: number | null }
export interface LastRound { id: string; line: string; sid: string; since: number; until: number }
export interface Waiting { id: string; line: string; control: string; work: string; kind: string; at: number }

const over = (l: LineRow) => l.status === 'closed' || l.status === 'failed'
const put = <T>(map: Map<string, T[]>, key: string, value: T) => { const had = map.get(key); if (had) had.push(value); else map.set(key, [value]) }

export class LineFacts {
    private readonly items = new Set<string>()
    private readonly lines = new Map<string, LineRow>()
    /** The lines whose lines above are here too, up to the root. */
    private readonly known = new Set<string>()
    private readonly kids = new Map<string, LineRow[]>()
    private readonly holds = new Map<string, HoldRow[]>()
    readonly specs = new Map<string, ItemSpec>()
    readonly marks = new Map<string, Mark>()
    readonly last = new Map<string, DeliveryRow>()
    /** The newest hand-in of a line, and the newest one that went to the user. */
    readonly given = new Map<string, { any: number; user: number | null }>()
    readonly touched = new Map<string, number>()
    readonly asleep = new Set<string>()
    /** The last round that ended with an answer. */
    readonly answered = new Map<string, LastRound>()
    readonly rounds = new Map<string, { id: string; line: string; at: number }>()
    readonly progress = new Map<string, number>()
    readonly settled = new Map<string, number>()
    /** The schedule an item is a run of (runReports.runOf). */
    readonly runs = new Map<string, RunOf>()
    /** Lines with a hand-in card in the inbox that nobody read. */
    readonly cards = new Set<string>()
    /** What a line said it waits for, while that turn is its newest one. */
    private readonly waits = new Map<string, Wait>()
    /** Lines that asked or told a colleague who works on it now. */
    readonly away = new Set<string>()
    /** Words that no session has: by the line they are for, and questions by the line that asks. */
    readonly waitingFor = new Map<string, Waiting[]>()
    readonly waitingOf = new Map<string, Waiting[]>()
    /** Rounds that began with words of the user. */
    readonly spoken = new Set<string>()
    readonly words = new Map<string, ConclusionSource>()
    /** The dialogues of employees the user wrote in. Of these only the rounds about the user's words are read, and of what is under them only the helpers sent out for these words. */
    readonly talks = new Map<string, Talk>()
    /** What employees sent out by themselves: it has no row, and counts in the one it was sent out for. */
    readonly helpers: Helpers
    private boss: string | null | undefined

    constructor(private readonly kernel: V2Kernel, private readonly now: number, private readonly supervisor: () => string | null) { this.helpers = new Helpers(kernel.db, kernel.namespace) }

    has(id: string): boolean { return this.items.has(id) }

    /** Reads all there is to know about these items and the lines under them. whole: also all under a dialogue, for its own page. */
    load(items: readonly LineRow[], whole = false): void {
        const fresh = items.filter((l) => !this.items.has(l.id))
        if (!fresh.length) return
        const { namespace } = this.kernel, ids = JSON.stringify(fresh.map((l) => l.id))
        for (const l of fresh) this.items.add(l.id)
        const mains = fresh.filter((l) => l.kind === 'main').map((l) => l.id)
        // What is older than the time after which a dialogue is put away does not change where it stands.
        const quiet = mains.length ? putAwayAfterMs(this.kernel.db) ?? Infinity : 0
        if (mains.length) for (const [id, t] of readTalks(this.kernel.db, JSON.stringify(mains))) {
            const since = Math.max(t.at, this.now - quiet)
            for (const read of [() => this.helpers.goesOn(id, since), () => this.helpers.cameBack(id, since, t.rounds)]) {
                const on = read()
                for (const r of on.rounds) t.rounds.add(r)
                for (const q of on.words) t.words.add(q)
            }
            this.talks.set(id, t)
        }
        this.helpers.load(fresh.map((l) => l.id))
        const seeds = JSON.stringify(fresh.flatMap((l) => [l.id, ...(over(l) ? [] : this.helpers.under(l.id))]))

        // The lines under them, in the order of LineStore.children, then the ones above.
        const under = this.all<LineRow>(`WITH RECURSIVE tree(id) AS (SELECT value FROM json_each(?1) UNION SELECT l.id FROM work_lines l JOIN tree t ON l.parent_id = t.id WHERE t.id NOT IN (SELECT value FROM json_each(?2)))
            SELECT l.* FROM tree t JOIN work_lines l ON l.id = t.id ORDER BY l.created_at, l.status, l.rowid`, seeds, JSON.stringify(whole ? [] : mains.filter((id) => this.talks.has(id))))
        const isNew = new Set(under.filter((l) => !this.kids.has(l.id)).map((l) => l.id))
        for (const id of isNew) this.kids.set(id, [])
        for (const l of under) { this.lines.set(l.id, l); if (l.parent_id && isNew.has(l.parent_id)) this.kids.get(l.parent_id)?.push(l) }
        this.reach([...under.map((l) => l.id), ...fresh.map((l) => l.root_id)])

        const roots = JSON.stringify([...new Set(fresh.flatMap((l) => [l.id, l.root_id]))])
        // The title of an item without one is the head of its brief. A brief can be long, and 80 characters are never fewer than 80 code units.
        for (const s of this.all<ItemSpec>('SELECT line_id, employee_id, title, substr(brief, 1, 80) AS brief, legacy_ref FROM line_specs WHERE line_id IN (SELECT value FROM json_each(?))', roots)) this.specs.set(s.line_id, s)
        for (const d of this.all<DeliveryRow>('SELECT d.* FROM json_each(?) i JOIN deliveries d ON d.rowid = (SELECT x.rowid FROM deliveries x WHERE x.line_id = i.value ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)', ids)) this.last.set(d.line_id, d)
        for (const r of this.all<{ id: string; t: number }>('SELECT work_line_id AS id, MAX(updated_at) AS t FROM line_queue WHERE work_line_id IN (SELECT value FROM json_each(?)) GROUP BY work_line_id', ids)) this.touched.set(r.id, r.t)
        for (const r of this.all<{ id: string }>(`SELECT DISTINCT w.id FROM json_each(?) i JOIN work_lines w ON w.id = i.value JOIN line_sleeps z ON z.line_id = w.id AND z.mode = 'on' AND z.woke_at IS NULL WHERE w.current_session_id IS NULL AND w.status IN ('running','blocked','delivered')`, ids)) this.asleep.add(r.id)
        for (const r of this.all<LastRound>(`SELECT r.id, r.destination_line_id AS line, r.session_id AS sid, r.created_at AS since, r.finished_at AS until FROM json_each(?) i JOIN line_rounds r
            ON r.rowid = (SELECT x.rowid FROM line_rounds x WHERE x.destination_line_id = i.value AND x.status = 'completed' ORDER BY x.finished_at DESC, x.rowid DESC LIMIT 1)`, ids)) if (!this.talks.has(r.line)) this.answered.set(r.line, r)
        const spoken = JSON.stringify([...this.talks.values()].flatMap((t) => [...t.rounds]))
        for (const r of this.all<LastRound>(`SELECT id, destination_line_id AS line, session_id AS sid, created_at AS since, finished_at AS until FROM line_rounds
            WHERE id IN (SELECT value FROM json_each(?)) AND status = 'completed' ORDER BY finished_at, rowid`, spoken)) this.answered.set(r.line, r)
        const runs = JSON.stringify(fresh.filter((l) => l.upstream === 'schedule').map((l) => l.id))
        for (const r of this.all<{ line: string; id: string; name: string; reports: number; quiet: number; at: number }>(`SELECT r.line_id AS line, s.id, s.name, s.reports, s.reports = 0 AND s.reports_by IS 'user' AS quiet, r.created_at AS at
            FROM json_each(?) i JOIN schedule_runs r ON r.line_id = i.value JOIN schedules s ON s.id = r.schedule_id ORDER BY r.created_at DESC, r.rowid`, runs)) if (!this.runs.has(r.line)) this.runs.set(r.line, { scheduleId: r.id, name: r.name, reports: r.reports === 1, quiet: r.quiet === 1, at: r.at })
        this.loadWords(fresh, ids)

        // The rest is for the ones that are not over.
        const open = fresh.filter((l) => !over(l))
        if (!open.length) return
        const openIds = JSON.stringify(open.map((l) => l.id)), trees = open.flatMap((l) => this.own(l)), treeIds = JSON.stringify(trees.map((l) => l.id))
        for (const m of this.all<Mark & { id: string }>('SELECT line_id AS id, archived_at AS archived, snoozed_until AS until, seen_at AS seen FROM item_marks WHERE namespace = ? AND line_id IN (SELECT value FROM json_each(?))', namespace, openIds)) this.marks.set(m.id, m)
        for (const d of this.all<{ id: string; any: number; user: number | null }>('SELECT line_id AS id, MAX(created_at) AS "any", MAX(CASE WHEN to_line_id IS NULL THEN created_at END) AS user FROM deliveries WHERE line_id IN (SELECT value FROM json_each(?)) GROUP BY line_id', treeIds)) this.given.set(d.id, d)
        const live = trees.filter((l) => !over(l)), liveIds = JSON.stringify(live.map((l) => l.id)), asks = JSON.stringify(live.filter((l) => l.kind === 'ask').map((l) => l.id))
        const sent = JSON.stringify(live.filter((l) => l.kind === 'ask' || l.kind === 'tell').map((l) => l.id))
        for (const c of this.all<{ id: string }>(`SELECT DISTINCT line_id AS id FROM inbox_items WHERE kind = 'delivery' AND status IN ('open','seen') AND line_id IN (SELECT value FROM json_each(?))`, treeIds)) this.cards.add(c.id)
        for (const { id, round, ...w } of this.all<Wait & { id: string; round: string }>(`SELECT w.line_id AS id, w.round_id AS round, w.who, w.what, w.since, w.until FROM line_waits w WHERE w.line_id IN (SELECT value FROM json_each(?))
            AND w.round_id = (SELECT r.id FROM line_rounds r WHERE r.destination_line_id = w.line_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1)`, liveIds)) if (this.isOwn(id, round)) this.waits.set(id, w)
        for (const r of this.all<{ id: string; line: string; at: number }>(`SELECT id, destination_line_id AS line, created_at AS at FROM line_rounds WHERE status IN ('claimed','sent','running') AND destination_line_id IN (SELECT value FROM json_each(?))`, liveIds)) this.rounds.set(r.line, r)
        for (const p of this.all<{ id: string; t: number }>('SELECT line_id AS id, MAX(at) AS t FROM line_events WHERE line_id IN (SELECT value FROM json_each(?)) AND type IN (SELECT value FROM json_each(?)) GROUP BY line_id', JSON.stringify([...this.rounds.keys()]), JSON.stringify(PROGRESS_EVENTS))) this.progress.set(p.id, p.t)
        for (const r of this.all<{ id: string }>(`SELECT DISTINCT work_line_id AS id FROM line_queue WHERE kind IN ('ask','tell') AND status IN ('enqueued','running') AND work_line_id IN (SELECT value FROM json_each(?))`, sent)) this.away.add(r.id)
        const waiting = this.all<Waiting>(`SELECT id, destination_line_id AS line, control_line_id AS control, work_line_id AS work, kind, created_at AS at FROM line_queue
            WHERE status = 'pending' AND (destination_line_id IN (SELECT value FROM json_each(?1)) OR (kind = 'ask' AND work_line_id IN (SELECT value FROM json_each(?2))))`, liveIds, asks)
        for (const q of waiting) { put(this.waitingFor, q.line, q); if (q.kind === 'ask') put(this.waitingOf, q.work, q) }
        this.reach(waiting.flatMap((q) => [q.line, q.control]))
        for (const r of this.all<{ id: string; t: number | null }>('SELECT destination_line_id AS id, MAX(finished_at) AS t FROM line_rounds WHERE destination_line_id IN (SELECT value FROM json_each(?)) GROUP BY destination_line_id', JSON.stringify([...this.waitingFor.keys()]))) this.settled.set(r.id, r.t ?? 0)
        const said = JSON.stringify(open.flatMap((l) => this.answered.get(l.id)?.id ?? []))
        for (const r of this.all<{ id: string }>(`SELECT DISTINCT q.round_id AS id FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.round_id IN (SELECT value FROM json_each(?)) AND q.sender_line_id IS NULL
            AND (c.actor_id = 'user' OR c.request_id LIKE 'answered:%') AND q.kind = 'message'`, said)) this.spoken.add(r.id)
    }

    /** What an item said last: a decision, a hand-in, an answer. */
    private loadWords(items: readonly LineRow[], ids: string): void {
        for (const l of items) this.words.set(l.id, { decided: [], answers: [], given: null, round: this.answered.get(l.id) ?? null })
        items = items.filter((l) => !this.talks.has(l.id)); ids = JSON.stringify(items.map((l) => l.id)) // of a dialogue only the answer: the rest is about other things
        for (const r of this.all<{ id: string; payload: string; at: number }>(`SELECT line_id AS id, payload, updated_at AS at FROM inbox_items WHERE kind = 'decision' AND status = 'done' AND line_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, rowid`, ids)) this.words.get(r.id)!.decided.push(r)
        for (const r of this.all<{ id: string; question: string; choice: string | null; note: string | null; at: number }>('SELECT line_id AS id, question, choice, note, answered_at AS at FROM report_ask_answers WHERE withdrawn_at IS NULL AND line_id IN (SELECT value FROM json_each(?)) ORDER BY answered_at DESC, rowid', ids)) this.words.get(r.id)!.answers.push(r)
        for (const r of this.all<{ id: string; text: string; at: number }>('SELECT d.line_id AS id, d.text, d.created_at AS at FROM json_each(?1) i JOIN deliveries d ON d.rowid = (SELECT x.rowid FROM deliveries x WHERE x.line_id = i.value AND substr(x.text, 1, ?2) <> ?3 ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)', ids, XIAOHA_NOTE.length, XIAOHA_NOTE)) this.words.get(r.id)!.given = r
    }

    /** These lines, all lines above them, and what holds them. */
    private reach(ids: readonly string[]): void {
        const missing = [...new Set(ids)].filter((id) => !this.known.has(id))
        if (!missing.length) return
        const rows = this.all<LineRow>('WITH RECURSIVE up(id) AS (SELECT value FROM json_each(?) UNION SELECT l.parent_id FROM work_lines l JOIN up ON l.id = up.id WHERE l.parent_id IS NOT NULL) SELECT l.* FROM up JOIN work_lines l ON l.id = up.id', JSON.stringify(missing))
        const added = rows.filter((l) => !this.known.has(l.id))
        for (const l of added) { this.known.add(l.id); this.lines.set(l.id, l) }
        for (const h of this.all<HoldRow>('SELECT * FROM line_pause_holds WHERE line_id IN (SELECT value FROM json_each(?)) ORDER BY rowid', JSON.stringify(added.map((l) => l.id)))) {
            put(this.holds, h.line_id, h)
            if (h.released_at === null && h.until_at !== null && h.until_at > this.now) changesOf(this.kernel.db).until(h.until_at)
        }
    }

    private all<T>(sql: string, ...params: (string | number)[]): T[] { return this.kernel.db.query(sql).all(...params) as T[] }

    /** The line and all lines under it, breadth first (subtree() of the store). */
    tree(l: LineRow): LineRow[] {
        const out = [this.lines.get(l.id) ?? l]
        for (let i = 0; i < out.length; i++) out.push(...this.children(out[i]!.id))
        return out
    }

    /** What counts for where it stands: it and all under it, of a dialogue only itself; and the helpers employees sent out for it. */
    own(l: LineRow): LineRow[] {
        const self = this.talks.has(l.id) ? [this.lines.get(l.id) ?? l] : this.tree(l)
        return [...self, ...(over(l) ? [] : this.helpers.under(l.id)).flatMap((id) => { const h = this.lines.get(id); return h && id !== l.id ? this.tree(h) : [] })]
    }

    /** Is this round of the line the user's business? In a dialogue only one with their words, or about them. */
    isOwn(line: string, round: string): boolean { return this.talks.get(line)?.rounds.has(round) ?? true }

    children(id: string): LineRow[] { return this.kids.get(id) ?? [] }

    /** The line and every line above it, nearest first (ancestry() of the store). */
    private *up(id: string): Generator<LineRow> {
        const seen = new Set<string>()
        for (let at = this.lines.get(id); at && !seen.has(at.id); at = at.parent_id ? this.lines.get(at.parent_id) : undefined) { seen.add(at.id); yield at }
    }

    private held(id: string, of: string): HoldRow[] {
        return (this.holds.get(id) ?? []).filter((h) => h.released_at === null && (h.until_at === null || h.until_at > this.now) && (h.reason !== QUICK_HOLD || id === of))
    }

    /** LineScheduler.pauseReason */
    pauseReason(id: string): string | null {
        for (const l of this.up(id)) {
            const holds = this.held(l.id, id)
            if (holds.length) return holds.sort((a, b) => b.started_at - a.started_at)[0]!.reason
        }
        return null
    }

    /** LineScheduler.isPaused */
    isPaused(id: string): boolean {
        for (const l of this.up(id)) if (this.held(l.id, id).length) return true
        return false
    }

    /** When the line, or with above also a line above it, was let go for the last time. */
    freed(id: string, above = false): number {
        let at = 0
        for (const l of this.up(id)) {
            for (const h of this.holds.get(l.id) ?? []) at = Math.max(at, h.released_at ?? 0)
            if (!above) break
        }
        return at
    }

    /** waits.waitOf: the wait of the first of these lines that has one, a wait that is not over yet before one that is. */
    waitOf(lines: readonly LineRow[]): Wait | null {
        const all = lines.flatMap((l) => this.waits.get(l.id) ?? [])
        return all.find((w) => w.until > this.now) ?? all[0] ?? null
    }

    /** LineScheduler.ownerOf */
    ownerOf(l: LineRow): string | null {
        return this.specs.get(l.id)?.employee_id ?? this.specs.get(l.root_id)?.employee_id ?? (this.boss === undefined ? this.boss = this.supervisor() : this.boss)
    }
}
