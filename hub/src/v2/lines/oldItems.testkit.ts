/**
 * Tests only. The items as an earlier version worked them out, each with its own statements: slow and easy to
 * follow. items.contrast.test.ts holds the lists of today against it. A rule that is changed on purpose is changed here too.
 */
import type { Database } from 'bun:sqlite'
import { LINE_KIND_REGISTRY, type ItemStanding } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { lastProgress, stuckAfterMs } from '../monitor/stuck'
import { Helpers } from './helpers'
import { XIAOHA_NOTE, safeLine, type Conclusion } from './conclusion'
import { toConversation } from './conversation'
import { asBefore, hasOpenCard, runOf } from './runReports'
import type { LinesRuntime } from './runtime'
import type { LineScheduler } from './scheduler'
import { isAsleep } from './sleep'
import { UNOPENED_MS, standingOf, type Facts } from './standing'
import type { LineRow } from './store'
import { deliveryView, lineView, specView } from './views'
import { waitOf } from './waits'

type Stuck = NonNullable<ItemStanding['stuck']>

/** Reads the facts. Made anew for each request: the open questions and the threshold are read once for all items of it. */
class Standings {
    private readonly now: number
    private readonly asked: Set<string>
    private readonly quietMs: number
    private readonly paused = new Map<string, boolean>()

    constructor(private readonly kernel: V2Kernel, private readonly s: LineScheduler) {
        this.now = kernel.clock.now()
        this.asked = new Set(kernel.openAsks?.lines() ?? [])
        this.quietMs = stuckAfterMs(kernel.db)
    }

    of(l: LineRow, tree = this.s.store.subtree(l.id)): ItemStanding & { busy: boolean } {
        if (l.status === 'closed' || l.status === 'failed') return { place: 'none', out: 'over', busy: false }
        const { db, namespace } = this.kernel, { store } = this.s
        const mark = db.query('SELECT archived_at AS archived, snoozed_until AS until, seen_at AS seen FROM item_marks WHERE namespace = ? AND line_id = ?').get(namespace, l.id) as { archived: number | null; until: number | null; seen: number | null } | null
        const work = this.work(l, tree), hold = this.s.pauseReason(l.id, this.now), freed = Math.max(0, ...store.holdsOn([l.id]).map((h) => h.released_at ?? 0))
        const waits = waitOf(this.kernel, tree.filter((x) => x.status !== 'closed' && x.status !== 'failed').map((x) => x.id), this.now)
        // Nothing came in the time given: that is news too, also after 知道了.
        const resultAt = Math.max(this.resultAt(l, tree), waits && waits.until <= this.now ? waits.until : 0)
        const facts: Facts = {
            status: l.status, archived: !!mark?.archived, hold, snoozed: (mark?.until ?? 0) > this.now, owned: !!(store.spec(l.id)?.employee_id ?? this.s.ownerOf(l.id)),
            asks: tree.some((x) => this.asked.has(x.id)), hangs: work.hangs, session: l.current_session_id !== null,
            active: work.active, words: work.words, waits, seen: mark?.seen != null && mark.seen >= resultAt, forUser: this.forUser(l, tree), freeSince: Math.max(l.created_at, l.updated_at, freed),
        }
        const at = standingOf(l.id, facts, this.now)
        return { ...at, ...(at.place === 'given' ? { resultAt } : {}), busy: work.active || work.words }
    }

    /** When the newest thing for the user came: a hand-in, also a note of a helper to the user, or the end of an answer. */
    private resultAt(l: LineRow, tree: LineRow[]): number {
        const r = this.kernel.db.query(`SELECT (SELECT MAX(created_at) FROM deliveries WHERE line_id = ?1 OR (to_line_id IS NULL AND line_id IN (SELECT value FROM json_each(?2)))) AS given,
            (SELECT MAX(finished_at) FROM line_rounds WHERE destination_line_id = ?1 AND status = 'completed') AS said`).get(l.id, JSON.stringify(tree.map((x) => x.id))) as { given: number | null; said: number | null }
        return Math.max(r.given ?? 0, r.said ?? 0, l.created_at)
    }

    private isPaused(id: string): boolean {
        const had = this.paused.get(id)
        if (had !== undefined) return had
        const is = this.s.isPaused(id, this.now)
        this.paused.set(id, is)
        return is
    }

    private forUser(l: LineRow, tree: LineRow[]): boolean {
        const { db } = this.kernel, run = l.upstream === 'schedule' ? runOf(db, l.id) : null
        if (asBefore(run) && (l.upstream === 'user' || l.parent_id === null)) return true
        // A scheduled run is for the user while its card is there: a newer run of the same schedule takes the card, and with it the place on the list.
        if (run && hasOpenCard(db, JSON.stringify(tree.map((x) => x.id)))) return true
        // Handed to the user by it, or as a note of a helper; not the answer to a question between employees.
        if (asBefore(run) && db.query(`SELECT 1 FROM deliveries WHERE to_line_id IS NULL AND line_id IN (SELECT value FROM json_each(?)) LIMIT 1`).get(JSON.stringify(tree.filter((x) => x.kind !== 'ask' && x.kind !== 'tell').map((x) => x.id)))) return true
        // The user spoke in it, also with a decision: then the answer to that is theirs, whoever sent it out.
        return !!db.query(`SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.sender_line_id IS NULL AND (c.actor_id = 'user' OR c.request_id LIKE 'answered:%') AND q.kind = 'message'
            AND q.round_id = (SELECT id FROM line_rounds WHERE destination_line_id = ? AND status = 'completed' ORDER BY finished_at DESC, rowid DESC LIMIT 1) LIMIT 1`).get(l.id)
    }

    private work(l: LineRow, tree: LineRow[]): { active: boolean; words: boolean; hangs: Stuck | null } {
        const { db } = this.kernel, { store } = this.s
        const lines = tree.filter((x) => x.status !== 'closed' && x.status !== 'failed'), ids = JSON.stringify(lines.map((x) => x.id))
        // A question to a colleague is worked on in the dialogue of the colleague, not under this item.
        const asked = JSON.stringify(lines.filter((x) => x.kind === 'ask').map((x) => x.id))
        const rounds = db.query(`SELECT destination_line_id AS line, created_at AS at FROM line_rounds WHERE status IN ('claimed','sent','running') AND destination_line_id IN (SELECT value FROM json_each(?))`).all(ids) as { line: string; at: number }[]
        // So is work given with a tell. A tell that only waits is
        // no work yet: it may be news for somebody who is busy with another thing for an hour, and would hide the result as long.
        const sent = JSON.stringify(lines.filter((x) => x.kind === 'ask' || x.kind === 'tell').map((x) => x.id))
        const away = sent !== '[]' && db.query(`SELECT 1 FROM line_queue WHERE kind IN ('ask','tell') AND status IN ('enqueued','running') AND work_line_id IN (SELECT value FROM json_each(?)) LIMIT 1`).get(sent) !== null
        const waiting = (db.query(`SELECT destination_line_id AS line, control_line_id AS control, created_at AS at FROM line_queue
            WHERE status = 'pending' AND (destination_line_id IN (SELECT value FROM json_each(?1)) OR (kind = 'ask' AND work_line_id IN (SELECT value FROM json_each(?2))))`).all(ids, asked) as { line: string; control: string; at: number }[])
            // Held back by 先记下, 挂起 or 暂停, its own or the one of its line: these words go nowhere now, so they are no work.
            .filter((q) => !this.isPaused(q.line) && !this.isPaused(q.control))
        const hangs = lines.flatMap((x): Stuck[] => {
            if (!LINE_KIND_REGISTRY[x.kind].holdsSession || this.isPaused(x.id)) return []
            const round = rounds.find((r) => r.line === x.id)
            if (round) { const since = lastProgress(db, x.id, round.at); return this.now - since >= this.quietMs ? [{ why: 'quiet', since, lineId: x.id }] : [] }
            const mine = waiting.filter((q) => q.line === x.id)
            if (!mine.length) return []
            // Let go a moment ago, or the round before them ended just now: they wait since then.
            const over = (db.query('SELECT MAX(finished_at) AS t FROM line_rounds WHERE destination_line_id = ?').get(x.id) as { t: number | null }).t ?? 0
            const since = Math.max(Math.min(...mine.map((q) => q.at)), over, ...store.holdsOn(store.ancestry(x.id).map((a) => a.id)).map((h) => h.released_at ?? 0))
            return this.now - since >= UNOPENED_MS ? [{ why: 'start', since, lineId: x.id }] : []
        })
        return {
            active: rounds.length > 0 || away || waiting.some((q) => q.line !== l.id), words: waiting.some((q) => q.line === l.id),
            // The item itself first, then the one that stands still longest.
            hangs: hangs.sort((a, b) => Number(b.lineId === l.id) - Number(a.lineId === l.id) || a.since - b.since)[0] ?? null,
        }
    }
}

const headOf = (question: string) => { const line = question.trim().split('\n')[0]!; return /^.{3,}?[？?]/.exec(line)?.[0] ?? line }
const bare = (label: string) => label.replace(/\s*[（(](?:推荐|[^（()）]*代价)[^）)]*[）)]\s*$/, '').trim()

interface Decided { question: string; choice: string; at: number }
/** What the user decided on this line, newest first: questions of the inbox and of its reports. */
function decisionsOf(db: Database, lineId: string, limit = 5): Decided[] {
    const inbox = (db.query(`SELECT payload, updated_at AS at FROM inbox_items WHERE line_id = ? AND kind = 'decision' AND status = 'done' ORDER BY updated_at DESC LIMIT ?`).all(lineId, limit) as { payload: string; at: number }[]).flatMap((r): Decided[] => {
        const p = JSON.parse(r.payload) as { question: string; options?: { id: string; label: string }[]; answer?: string }
        if (!p.answer) return []
        const option = p.options?.find((o) => p.answer === o.id || p.answer!.startsWith(`${o.id}：`))
        return [{ question: headOf(p.question), choice: option ? bare(option.label) + p.answer.slice(option.id.length) : p.answer, at: r.at }]
    })
    const reports = (db.query(`SELECT question, choice, note, answered_at AS at FROM report_ask_answers WHERE line_id = ? AND withdrawn_at IS NULL ORDER BY answered_at DESC LIMIT ?`).all(lineId, limit) as { question: string; choice: string | null; note: string | null; at: number }[])
        .map((r): Decided => ({ question: headOf(r.question), choice: [r.choice && bare(r.choice), r.note].filter(Boolean).join('。'), at: r.at }))
    return [...inbox, ...reports].sort((a, b) => b.at - a.at).slice(0, limit)
}

const hasMessages = (db: Database) => !!db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'`).get()

/** The last words of the last finished answer. */
function lastAnswer(db: Database, lineId: string): { text: string; at: number; since: number } | null {
    const round = db.query(`SELECT session_id AS sid, created_at AS since, finished_at AS until FROM line_rounds WHERE destination_line_id = ? AND status = 'completed' ORDER BY finished_at DESC LIMIT 1`).get(lineId) as { sid: string; since: number; until: number } | null
    return round ? answerOf(db, lineId, round) : null
}

/** The last words of one round. */
function answerOf(db: Database, lineId: string, round: { sid: string; since: number; until: number }): { text: string; at: number; since: number } | null {
    if (!hasMessages(db)) return null
    // An answer ends with rows without words (tool calls, the ready mark): look back over some of them.
    const rows = db.query(`SELECT id, session_id, content, created_at FROM messages WHERE session_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 40`).all(round.sid, round.since, round.until + 5_000) as { id: string; session_id: string; content: string; created_at: number }[]
    for (const r of rows) {
        const m = toConversation(lineId, r)
        if (m.role === 'agent' && !m.failed && m.text.trim()) return { text: m.text, at: m.createdAt, since: round.since }
    }
    return null
}

function conclusionOf(db: Database, lineId: string): Conclusion | null {
    const decided = decisionsOf(db, lineId, 1)[0]
    const given = db.query('SELECT text, created_at AS at FROM deliveries WHERE line_id = ? AND substr(text, 1, ?) <> ? ORDER BY created_at DESC LIMIT 1').get(lineId, XIAOHA_NOTE.length, XIAOHA_NOTE) as { text: string; at: number } | null
    const said = lastAnswer(db, lineId)
    const all: Conclusion[] = [
        ...(decided ? [{ text: safeLine(`用户选了「${decided.choice.replace(/[。\s]+$/, '')}」，问的是${decided.question.replace(/[？?\s]+$/, '')}`), at: decided.at, from: 'decision' as const }] : []),
        ...(given ? [{ text: safeLine(given.text), at: given.at, from: 'delivery' as const }] : []),
        // Handed in during that answer: the words after it are only 「交好了」.
        ...(said && !(given && given.at >= said.since) ? [{ text: safeLine(said.text), at: said.at, from: 'answer' as const }] : []),
    ]
    // 「好」 is no news while there is something else to say.
    const told = all.filter((c) => c.text).sort((a, b) => b.at - a.at)
    return told.find((c) => c.from !== 'answer' || c.text.length >= 4) ?? told[0] ?? null
}

export function oldItems(kernel: V2Kernel, rt: LinesRuntime) {
    const s = rt.scheduler, db = kernel.db, standings = () => new Standings(kernel, s)
    /** What employees sent out by themselves counts in the item it was sent out for. Each line is looked at anew. */
    const isOver = (l: LineRow) => l.status === 'closed' || l.status === 'failed'
    const whole = (l: LineRow): LineRow[] => {
        const open = isOver(l) ? [] : (db.query(`SELECT id FROM work_lines WHERE status NOT IN ('closed','failed') ORDER BY created_at, rowid`).all() as { id: string }[]).filter((x) => { const h = new Helpers(db, kernel.namespace); return h.is(x.id) && h.rowOf(x.id) === l.id })
        return [...s.store.subtree(l.id), ...open.flatMap((x) => s.store.subtree(x.id))]
    }
    const helperOf = (l: LineRow, at: Standings): string | null | undefined => {
        const h = new Helpers(db, kernel.namespace)
        if (!h.is(l.id)) return undefined
        if (isOver(l)) return null
        const id = h.rowOf(l.id), row = id ? s.line(id) : null
        if (!row || row.kind === 'main' || at.of(row, whole(row)).out === 'over') return null
        const since = (db.query(`SELECT created_at AS at FROM line_rounds WHERE destination_line_id = ? AND status = 'completed' ORDER BY finished_at DESC, rowid DESC LIMIT 1`).get(l.id) as { at: number } | null)?.at ?? 0
        const given = Math.max(0, ...s.store.deliveriesOf(l.id).map((d) => d.created_at))
        return at.of(l, whole(l)).place === 'given' && given < since ? null : row.id
    }
    const itemSummary = (l: LineRow, at = standings()) => {
        const spec = s.store.spec(l.id)
        const all = whole(l), helper = helperOf(l, at), sub = all.slice(1), { busy, ...standing } = at.of(l, all)
        const run = l.upstream === 'schedule' ? runOf(db, l.id) : null
        const kids = { n: sub.length, a: sub.filter((k) => ['opening', 'running', 'blocked'].includes(k.status)).length } // one that handed in helps no more
        const last = s.store.deliveriesOf(l.id).at(-1) ?? null
        const activity = db.query<{ t: number | null }, [string]>('SELECT MAX(updated_at) AS t FROM line_queue WHERE work_line_id = ?').get(l.id)!.t
        return {
            line: lineView(l),
            title: spec?.title ?? spec?.brief?.slice(0, 80) ?? l.kind,
            // Every item has an owner (AD-35); an old line without one shows its root's owner or the supervisor.
            employeeId: spec?.employee_id ?? s.ownerOf(l.id),
            employeeName: null,
            paused: s.isPaused(l.id),
            pauseReason: s.pauseReason(l.id),
            childCount: kids.n,
            activeChildCount: kids.a ?? 0,
            lastDelivery: last ? deliveryView(last) : null,
            standing,
            busy,
            asleep: isAsleep(db, l.id),
            conclusion: conclusionOf(db, l.id)?.text ?? null,
            lastActivityAt: Math.max(l.updated_at, activity ?? 0, last?.created_at ?? 0),
            legacyRef: spec?.legacy_ref ?? null,
            ...(helper !== undefined ? { helper: { of: helper } } : {}),
            ...(run ? { schedule: { id: run.scheduleId, name: run.name, reports: run.reports, quiet: run.quiet, at: run.at } } : {}),
        }
    }

    const tree = (l: LineRow): import('@matemind/protocol/v2').LineNode => ({
        line: lineView(l),
        spec: specView(s.store.spec(l.id)!),
        paused: s.isPaused(l.id),
        pauseReason: s.pauseReason(l.id),
        children: s.store.children(l.id).map(tree),
    })

    const detail = (l: LineRow) => {
            // The item's own subtree only (an item under a main line shares the main line's root).
            const deliveries = s.store.subtree(l.id).flatMap((x) => s.store.deliveriesOf(x.id)).sort((x, y) => x.created_at - y.created_at)
            const now = s.effectivePlacement(l.id), own = JSON.parse(s.store.spec(l.id)?.placement || '{}') as { model?: string; effort?: typeof now.effort; account?: string }
            const runs = { model: now.model ?? null, effort: now.effort ?? null, own: { model: own.model ?? null, effort: own.effort ?? null, ...(own.account ? { account: own.account } : {}) } }
            return { item: itemSummary(l), runs, tree: tree(l), deliveries: deliveries.map(deliveryView), injectedMemories: [] }
    }
    return { itemSummary, detail, standings }
}
