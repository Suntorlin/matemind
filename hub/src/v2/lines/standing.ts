/**
 * Where an item stands. The pages each had a rule of their own and
 * did not agree. This is the one rule: every list, and every number, reads it.
 *
 * standingOf is the table, a pure function: from the top, the first that fits, so a thing is in one place only.
 * Standings reads the facts for it.
 */
import { LINE_KIND_REGISTRY, type ItemStanding, type LineStatus } from '@matemind/protocol/v2'
import { changesOf } from '../kernel/changes'
import type { V2Kernel } from '../kernel/ports'
import { LineFacts } from './facts'
import { ownTurnUntil, stuckAfterMs } from '../monitor/stuck'
import { asBefore } from './runReports'
import { QUICK_HOLD, type LineScheduler } from './scheduler'
import type { Wait } from './waits'
import type { LineRow } from './store'
import { putAwayAfterMs } from './talks'

/** Handed out, or words wait, and this long nobody took it. The same time as patrol.queue_wait. */
export const UNOPENED_MS = 10 * 60_000
const LOOK_AGAIN_MS = 60_000

type Stuck = NonNullable<ItemStanding['stuck']>
export interface Facts {
    status: LineStatus
    /** Closed with 归档, from before 关闭 was the one way. Or a dialogue of an employee: closed on the list, or nobody went on with it (talks.ts). */
    archived: boolean
    /** The reason of the hold that applies; null = nothing holds it. */
    hold: string | null
    /** 挂起 on the user's list, and its time is not over. */
    snoozed: boolean
    owned: boolean
    /** A question of it or of a line under it is open and not put aside. */
    asks: boolean
    /** A line of it stands still: a round without progress, or words that no session takes. */
    hangs: Stuck | null
    session: boolean
    /** A round runs on it or under it, or a helper or a colleague has words to work on. */
    active: boolean
    /** Words wait for the item itself, and nothing holds them back. */
    words: boolean
    /** Its employee said whom it waits for (waiting_on), and until when. */
    waits: Wait | null
    /** The user pressed 知道了, and it gave nothing since. */
    seen: boolean
    /** The newest result is for the user: it is their item, it was handed to them, or they spoke in it last. */
    forUser: boolean
    /** Since when it could have begun. */
    freeSince: number
}

export function standingOf(id: string, f: Facts, now: number): ItemStanding {
    // Not in the four.
    if (f.status === 'closed' || f.status === 'failed' || f.archived) return { place: 'none', out: 'over' }
    const begun = f.status !== 'opening', unstarted = f.hold === 'draft' || f.hold === 'migrated'
    // A draft hold on a line that had started = the user took it back. Once it handed in it is not a note any more.
    if ((unstarted && (!begun || f.status === 'running')) || (!begun && !f.owned)) return { place: 'none', out: 'noted' }
    if (f.snoozed || f.hold === 'snooze') return { place: 'none', out: 'snoozed' }
    // 小哈 answers it at once (QUICK_HOLD): that hold only keeps employees away, for the user it does not stand still.
    if (f.hold !== null && f.hold !== QUICK_HOLD) return { place: 'none', out: 'held' }

    const unopened = !begun && !f.session && !f.active && !f.words && now - f.freeSince >= UNOPENED_MS
    const stuck: Stuck | null = f.hangs ?? (unopened ? { why: 'unopened', since: f.freeSince, lineId: id } : null)
    // The question comes first, or it would be hidden behind the hang. Its row says that it hangs too.
    if (f.asks) return { place: 'ask', ...(stuck ? { stuck } : {}) }
    if (stuck) return { place: 'stuck', stuck }
    if (f.active || f.words || !begun) return { place: 'doing' }
    // Its turn is over, the thing is not: it goes on when the other one is done.
    const waits = f.waits ? { waits: f.waits } : {}
    if (f.waits && f.waits.until > now) return { place: 'doing', ...waits }
    // A colleague or the main dialogue has the result, and tells the user what matters.
    if (!f.forUser) return { place: 'none', out: 'passed' }
    // Read, and nothing new since. It is still open: the next words, or a new result, bring it back.
    if (f.seen) return { place: 'none', out: 'seen' }
    // Handed in, answered, or it waits for the user in another way: the user has the next word.
    return { place: 'given', ...waits }
}

/** Reads the facts. Made anew for each request: load() reads them for all items of it at once. */
export class Standings {
    readonly facts: LineFacts
    private readonly now: number
    private readonly asked: Set<string>
    private readonly quietMs: number
    private idleMs: number | undefined
    private readonly paused = new Map<string, boolean>()

    constructor(private readonly kernel: V2Kernel, s: LineScheduler) {
        this.now = kernel.clock.now()
        this.asked = new Set(changesOf(kernel.db).cached('openAsks', this.now, () => kernel.openAsks?.lines() ?? []))
        this.quietMs = stuckAfterMs(kernel.db)
        this.facts = new LineFacts(kernel, this.now, () => s.supervisorId())
    }

    /** Before of(), for a list: one reading for all of them. */
    load(items: readonly LineRow[], whole = false): this {
        this.facts.load(items, whole)
        return this
    }

    of(l: LineRow): ItemStanding & { busy: boolean } {
        if (l.status === 'closed' || l.status === 'failed') return { place: 'none', out: 'over', busy: false }
        const { facts } = this.load([l]), tree = facts.own(l), talk = facts.talks.get(l.id)
        const mark = facts.marks.get(l.id), work = this.work(l, tree)
        const waits = facts.waitOf(tree.filter((x) => x.status !== 'closed' && x.status !== 'failed'))
        // Nothing came in the time given: that is news too, also after 知道了.
        const resultAt = Math.max(this.resultAt(l, tree), waits && !this.isAhead(waits.until) ? waits.until : 0)
        const asks = tree.some((x) => this.asked.has(x.id)), idle = !work.active && !work.words && !asks && !(waits && waits.until > this.now)
        const read: Facts = {
            status: l.status, archived: talk ? (mark?.archived ?? 0) >= talk.at || (idle && this.isOld(Math.max(resultAt, mark?.until ?? 0))) : !!mark?.archived, hold: facts.pauseReason(l.id), snoozed: this.isAhead(mark?.until ?? 0), owned: !!facts.ownerOf(l),
            asks, hangs: work.hangs, session: l.current_session_id !== null,
            active: work.active, words: work.words, waits, seen: mark?.seen != null && mark.seen >= resultAt, forUser: this.forUser(l, tree), freeSince: Math.max(l.created_at, l.updated_at, facts.freed(l.id)),
        }
        this.isAhead(read.freeSince + UNOPENED_MS)
        const at = standingOf(l.id, read, this.now)
        return { ...at, ...(at.place === 'given' ? { resultAt } : {}), busy: work.active || work.words }
    }

    /**
     * The row a helper counts in; null = it has none that is there, so 收件箱 keeps its place when it needs the user. undefined = it is no helper.
     * What it said to the user themself, after a question of theirs, and did not hand in, no row knows of.
     */
    helperOf(l: LineRow): string | null | undefined {
        const { facts } = this.load([l])
        if (!facts.helpers.is(l.id)) return undefined
        if (l.status === 'closed' || l.status === 'failed') return null // it counts nowhere any more
        const id = facts.helpers.rowOf(l.id), row = id ? this.kernel.db.query('SELECT * FROM work_lines WHERE id = ?').get(id) as LineRow | null : null
        if (!row || (row.kind === 'main' && !this.load([row]).facts.talks.has(row.id)) || this.of(row).out === 'over') return null
        return this.of(l).place === 'given' && (facts.given.get(l.id)?.any ?? 0) < (facts.answered.get(l.id)?.since ?? 0) ? null : row.id
    }

    /** Is this moment still to come? Then what was worked out here holds only up to it. */
    private isAhead(at: number): boolean {
        if (at <= this.now) return false
        changesOf(this.kernel.db).until(at)
        return true
    }

    /** A dialogue nobody went on with since then. */
    private isOld(at: number): boolean {
        this.idleMs ??= putAwayAfterMs(this.kernel.db) ?? Infinity
        return this.idleMs !== Infinity && !this.isAhead(at + this.idleMs)
    }

    /** When the newest thing for the user came: a hand-in, also a note of a helper to the user, or the end of an answer. */
    private resultAt(l: LineRow, tree: LineRow[]): number {
        const { given, answered, talks } = this.facts, talk = talks.get(l.id)
        // What else it handed in is no answer to the user, and has a card of its own.
        if (talk) return Math.max(talk.at, answered.get(l.id)?.until ?? 0)
        return Math.max(given.get(l.id)?.any ?? 0, ...tree.map((x) => given.get(x.id)?.user ?? 0), answered.get(l.id)?.until ?? 0, l.created_at)
    }

    private isPaused(id: string): boolean {
        const had = this.paused.get(id)
        if (had !== undefined) return had
        const is = this.facts.isPaused(id)
        this.paused.set(id, is)
        return is
    }

    private forUser(l: LineRow, tree: LineRow[]): boolean {
        const { given, answered, spoken, runs, cards } = this.facts, run = runs.get(l.id) ?? null
        if (asBefore(run) && (l.upstream === 'user' || l.parent_id === null)) return true
        // A scheduled run is for the user while its card is there: a newer run of the same schedule takes the card, and with it the place on the list.
        if (run && tree.some((x) => cards.has(x.id))) return true
        // Handed to the user by it, or as a note of a helper; not the answer to a question between employees.
        if (asBefore(run) && tree.some((x) => x.kind !== 'ask' && x.kind !== 'tell' && given.get(x.id)?.user != null)) return true
        // The user spoke in it, also with a decision: then the answer to that is theirs, whoever sent it out.
        return spoken.has(answered.get(l.id)?.id ?? '')
    }

    private work(l: LineRow, tree: LineRow[]): { active: boolean; words: boolean; hangs: Stuck | null } {
        const { facts } = this, talk = facts.talks.get(l.id)
        const lines = tree.filter((x) => x.status !== 'closed' && x.status !== 'failed')
        // A question to a colleague is worked on in the dialogue of the colleague, not under this item.
        const asks = lines.filter((x) => x.kind === 'ask')
        // So is work given with a tell. A tell that only waits is
        // no work yet: it may be news for somebody who is busy with another thing for an hour, and would hide the result as long.
        const away = lines.some((x) => (x.kind === 'ask' || x.kind === 'tell') && facts.away.has(x.id))
        const waiting = [...new Set([...lines.flatMap((x) => facts.waitingFor.get(x.id) ?? []), ...asks.flatMap((x) => facts.waitingOf.get(x.id) ?? [])])]
            // Held back by 先记下, 挂起 or 暂停, its own or the one of its line: these words go nowhere now, so they are no work.
            .filter((q) => !this.isPaused(q.line) && !this.isPaused(q.control) && (!talk || q.line !== l.id || talk.words.has(q.id)))
        const hangs = lines.flatMap((x): Stuck[] => {
            if (!LINE_KIND_REGISTRY[x.kind].holdsSession || this.isPaused(x.id)) return []
            const round = facts.rounds.get(x.id)
            // A dialogue that works on something else hangs only for the user when their words wait behind that.
            if (round && !facts.isOwn(x.id, round.id) && !waiting.length) return []
            if (round) { const since = Math.max(round.at, facts.progress.get(x.id) ?? 0); return this.isAhead(since + this.quietMs) ? [] : [{ why: 'quiet', since, lineId: x.id }] }
            const mine = waiting.filter((q) => q.line === x.id)
            if (!mine.length) return []
            // Let go a moment ago, or the round before them ended just now: they wait since then.
            const since = Math.max(Math.min(...mine.map((q) => q.at)), facts.settled.get(x.id) ?? 0, facts.freed(x.id, true))
            if (this.isAhead(since + UNOPENED_MS)) return []
            // The session works on a turn of its own. What it says is in no table, so this is looked at again in a minute.
            const until = ownTurnUntil(this.kernel.db, this.kernel.liveness, x.id, x.current_session_id, UNOPENED_MS, this.quietMs)
            return until !== null && until > this.now && this.isAhead(Math.min(until, this.now + LOOK_AGAIN_MS)) ? [] : [{ why: 'start', since, lineId: x.id }]
        })
        return {
            active: lines.some((x) => { const r = facts.rounds.get(x.id); return !!r && facts.isOwn(x.id, r.id) }) || away || waiting.some((q) => q.line !== l.id), words: waiting.some((q) => q.line === l.id),
            // The item itself first, then the one that stands still longest.
            hangs: hangs.sort((a, b) => Number(b.lineId === l.id) - Number(a.lineId === l.id) || a.since - b.since)[0] ?? null,
        }
    }
}
