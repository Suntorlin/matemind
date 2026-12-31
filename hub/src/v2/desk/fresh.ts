/**
 * A new question of a report does not go to the user at once. An employee often corrects its report
 * right after it is out, and its questions with it. Until then a question is not on the
 * list, in the numbers or under 要你定的. The report itself shows it and takes an answer, and every check of the desk sees it.
 *   waitMs     from the moment it stood there in these words. Other words or options are another question, which waits anew.
 *   mostMs     from the moment it was first asked, in whatever words: then it goes to the user.
 *   no wait    the user wrote in that item since `waitMs` before it was asked: they are there and wait for it.
 *              Nor for one that takes the place of a question which is with the user already (asks.ts askedLater), nor for ask_user.
 * When a question came is on record as an event, for a report keeps only its last change and the hub may start anew.
 * What stood there before this was here never waits. Off: MATEMIND_ASK_WAIT_MIN=0.
 */
import type { Ask } from '@matemind/protocol/v2'
import { changesOf } from '../kernel/changes'
import type { V2Kernel } from '../kernel/ports'

export const FRESH = { waitMs: 15 * 60_000, mostMs: 45 * 60_000 } as const
export function askWaitMs(env: Record<string, string | undefined> = process.env): number {
    const set = env.MATEMIND_ASK_WAIT_MIN?.trim(), minutes = Number(set)
    return set && Number.isFinite(minutes) && minutes >= 0 ? minutes * 60_000 : FRESH.waitMs
}

/** at: since when it stands there in these words. first: since when it is asked at all. Both 0: from before this was here. */
type Seen = { at: number; first: number }
export type FreshReport = { id: string; createdAt: number; updatedAt: number; keys: string[] }
const KEY = 'ask_new:', START = 'ask_new_from', OLD: Seen = { at: 0, first: 0 }

export interface FreshPorts {
    /** The same array while nothing changed. */
    reports(): FreshReport[]
    /** Questions that stand open, before the wait. */
    open(): Ask[]
    /** The user answered or closed it: what comes in its place is the next question, not the same one in other words. */
    settled(askId: string): boolean
    spokeSince(lineId: string, since: number): boolean
    tell(askId: string): void
}

export class Fresh {
    /** By report and key. */
    private seen: Map<string, Map<string, Seen>> | null = null
    /** The first time this ran on this database. Null: it never did. */
    private from: number | null = null
    private readonly last = new Map<string, { updatedAt: number; keys: Set<string> }>()
    private waiting = new Set<string>()
    private looked: FreshReport[] | null = null

    constructor(private readonly kernel: V2Kernel, private readonly asks: FreshPorts, private readonly waitMs: number) {}

    /** Until when this question is kept from the user. 0: it is theirs. */
    until(ask: Ask): number {
        const { db, clock } = this.kernel, now = clock.now()
        if (!this.waitMs || !ask.id.startsWith('report:')) return 0
        const changes = changesOf(db), times = [this.times(ask.id), ...(ask.older ?? []).filter((o) => o.id.startsWith('report:')).map((o) => this.times(o.id))]
        changes.reads('desk.fresh')
        const due = Math.min(...times.map((t) => Math.min(t.at + this.waitMs, t.first + Math.max(this.waitMs, FRESH.mostMs))))
        if (due <= now || (ask.lineId && this.asks.spokeSince(ask.lineId, times[0]!.first - this.waitMs))) return 0
        changes.until(due)
        return due
    }

    /** Since when it stands there in these words. 0: from before this was here, or it does not wait (waitMs 0). */
    since(askId: string): number { return this.waitMs && askId.startsWith('report:') ? this.times(askId).at : 0 }

    private times(askId: string): Seen {
        const { reportId, key } = split(askId), had = this.records().get(reportId)?.get(key)
        if (had) return had
        // Not looked at yet (tick), or from before this was here.
        const r = this.asks.reports().find((x) => x.id === reportId)
        return r ? this.came(r) : OLD
    }
    private came(r: FreshReport): Seen {
        const at = Math.max(r.updatedAt, r.createdAt)
        // An older report that was changed while the hub was down: nobody can say what came then, so nothing is kept back.
        return this.from === null || at <= this.from || (r.createdAt <= this.from && !this.last.has(r.id)) ? OLD : { at, first: at }
    }

    private records(): Map<string, Map<string, Seen>> {
        if (this.seen) return this.seen
        const { db, namespace } = this.kernel, seen = this.seen = new Map<string, Map<string, Seen>>()
        for (const row of db.query("SELECT dedupe_key AS key, data FROM line_events WHERE dedupe_key >= 'ask_new:' AND dedupe_key < 'ask_new;' AND namespace = ?").all(namespace) as { key: string; data: string }[]) {
            const { reportId, key } = split(row.key.slice(KEY.length)), { at, first } = JSON.parse(row.data) as Seen
            this.of(reportId).set(key, { at, first })
        }
        this.from = (db.query('SELECT at FROM line_events WHERE dedupe_key = ? AND namespace = ?').get(`${START}:${namespace}`, namespace) as { at: number } | null)?.at ?? null
        return seen
    }
    private of(reportId: string): Map<string, Seen> {
        const seen = this.records()
        if (!seen.has(reportId)) seen.set(reportId, new Map())
        return seen.get(reportId)!
    }

    tick(now: number): void {
        this.records()
        if (this.from === null) {
            this.record(null, OLD, now)
            this.from = now
            changesOf(this.kernel.db).wrote('desk.fresh')
        }
        const reports = this.asks.reports()
        if (reports !== this.looked) for (const r of reports) {
            const had = this.last.get(r.id)
            if (had?.updatedAt === r.updatedAt) continue
            this.note(r, had?.keys, now)
            this.last.set(r.id, { updatedAt: r.updatedAt, keys: new Set(r.keys) })
        }
        this.looked = reports
        if (!this.waiting.size && !this.anyWaits(now)) return
        // The pages are told when one becomes the user's: nothing else happens at that moment.
        const open = this.asks.open(), waits = new Set(open.filter((a) => this.until(a) > 0).map((a) => a.id))
        for (const a of open) if (this.waiting.has(a.id) && !waits.has(a.id)) this.asks.tell(a.id)
        this.waiting = waits
    }
    private anyWaits(now: number): boolean {
        for (const keys of this.records().values()) for (const t of keys.values()) if (t.at + this.waitMs > now) return true
        return false
    }

    private note(r: FreshReport, before: Set<string> | undefined, now: number): void {
        const seen = this.of(r.id), added = r.keys.filter((k) => !seen.has(k))
        if (!added.length) return
        // Its words from before: gone with this change, or a short while ago (taken out and put back in two steps, or while the hub was down).
        const gone = [...new Set([...seen.keys(), ...(before ?? [])])].filter((k) => !r.keys.includes(k) && (before?.has(k) || (seen.get(k)?.first ?? 0) > now - FRESH.mostMs) && !this.asks.settled(`report:${r.id}:${k}`))
        const firsts = gone.map((k) => (seen.get(k) ?? OLD).first), come = this.came(r)
        for (const key of added) {
            // It was there when this started, or it comes while nothing waits: then it is with the user.
            const is = before?.has(key) || !this.waitMs || come === OLD ? OLD : { at: come.at, first: Math.min(come.first, ...firsts) }
            seen.set(key, is)
            // Most of the old ones never change: the start says enough about them.
            if (come !== OLD || before) this.record(`report:${r.id}:${key}`, is, now)
        }
        changesOf(this.kernel.db).wrote('desk.fresh')
    }

    private record(askId: string | null, is: Seen, now: number): void {
        const data = { askId: askId ?? '', ...is }
        this.kernel.events.append({ type: 'ask_marked', lineId: null, data, actor: 'system:desk', at: now, dedupeKey: askId ? KEY + askId : `${START}:${this.kernel.namespace}` })
    }
}

const split = (askId: string) => { const at = askId.lastIndexOf(':'); return { reportId: askId.slice('report:'.length, at), key: askId.slice(at + 1) } }
