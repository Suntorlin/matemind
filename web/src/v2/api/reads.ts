import { HANG_RULES, type SseV2Event, type V2RouteName } from '@matemind/protocol/v2'
import { isHeard } from './pushed'

/**
 * What was read from the hub, kept until the hub says that it changed (GET /api/v2/stream).
 * Several views read the same list, and each of them read it anew at every hint. Now a hint marks the answers it touches,
 * and a view that is made again reads only those. Without the stream nothing here is trusted: every read goes to the hub.
 */

/** From the stream of v2, or from the one below it (hooks/useSSE.ts): a session wrote something. */
export type Hint = SseV2Event | { type: 'session'; sessionId: string }

type Query = Record<string, string | number | undefined>
type Entry = { name: V2RouteName; params: Record<string, string>; query: Query; gen: number; at: number; data: unknown; has: boolean; old: boolean; size: number; going: { gen: number; answer: Promise<unknown> } | null }

const MIN = 60_000
/** Routes whose changes the streams tell, and how long an answer stands at most: some changes have no event (AD: 置顶, 分组, a card that settles by itself). */
const KEPT: Partial<Record<V2RouteName, number>> = {
    itemList: 5 * MIN, inboxList: 5 * MIN, askList: 5 * MIN, askOfItem: 5 * MIN, conversation: 5 * MIN, itemGet: 5 * MIN,
    itemMarks: 10 * MIN, groupList: 10 * MIN, employeeList: 10 * MIN, handoverGet: 10 * MIN, reportList: 10 * MIN, reportGet: 10 * MIN,
    opsOverview: MIN, opsLines: 5 * MIN, scheduleList: 5 * MIN, memoryRegistry: 10 * MIN,
}
/** While an employee writes: its session tells of each part of the answer, and this is the net under it. */
const BUSY_MS = 30_000
/** Views that open together ask for the same thing within this time. Shorter than the shortest poll (hooks.ts), or a poll would be answered from here. */
const TOGETHER_MS = 800
const MOST = 80
/** All answers together, in characters: a report that is a whole web page has nine million, and one letter takes two bytes. */
export const MOST_SIZE = 32_000_000

/** The characters of an answer, roughly. */
export function weigh(x: unknown): number {
    if (typeof x === 'string') return x.length
    if (typeof x !== 'object' || x === null) return 4
    let n = 16
    if (Array.isArray(x)) for (const v of x) n += weigh(v)
    else for (const k in x) n += 16 + weigh((x as Record<string, unknown>)[k])
    return n
}

export class Reads {
    private readonly all = new Map<string, Entry>()
    /** The stream is up and what was missed is known, so an answer without a mark is the newest. */
    live = false

    /** Does the hub send the messages of this line's session? */
    private heard(lineId: string): boolean {
        for (const e of this.all.values()) if (e.name === 'itemGet' && e.has && e.params.lineId === lineId) return isHeard((e.data as { item: { line: { currentSessionId: string | null } } }).item.line.currentSessionId)
        return false
    }

    keeps(name: V2RouteName): boolean { return name in KEPT }

    private fresh(e: Entry): boolean {
        if (!e.has || e.old) return false
        const age = Date.now() - e.at
        if (!this.live) return age < TOGETHER_MS
        if (e.name === 'conversation' && (e.data as { busy?: boolean }).busy) return age < (this.heard(e.params.lineId!) ? BUSY_MS : TOGETHER_MS)
        // The hub closes the alert of a thing that goes on again in its next round of checks, without an event.
        if (e.name === 'inboxList' && (e.data as Lined).items?.some(isHang)) return age < MIN
        // Time alone moves a thing too, and not every such moment is known here (dueAt): a round without progress, for one.
        if (e.name === 'itemList' && e.query.status === 'active') return age < MIN
        return age < KEPT[e.name]!
    }

    async get<T>(name: V2RouteName, params: Record<string, string>, query: Query, load: () => Promise<T>): Promise<T> {
        const key = keyOf(name, params, query)
        let e = this.all.get(key)
        if (!e) this.all.set(key, e = { name, params, query, gen: 0, at: 0, data: undefined, has: false, old: false, size: 0, going: null })
        else { this.all.delete(key); this.all.set(key, e) } // the newest use last
        if (this.fresh(e)) return e.data as T
        // One that left before the change was told may not have it, so it is not joined.
        if (e.going?.gen === e.gen) return e.going.answer as Promise<T>
        const mine = e, gen = e.gen, at = Date.now(), answer = load().then((data) => {
            if (mine.gen === gen) { Object.assign(mine, { data, at, has: true, old: false, size: weigh(data) }); this.trim(mine) }
            return data
        }).finally(() => { if (mine.going?.gen === gen) mine.going = null })
        e.going = { gen, answer }
        this.trim(e)
        return answer
    }

    /** What was not used for the longest time goes first. The one just read stays, however large. */
    private trim(newest: Entry) {
        let size = 0
        for (const e of this.all.values()) size += e.size
        for (const [k, e] of this.all) {
            if (this.all.size <= MOST && size <= MOST_SIZE) return
            if (e.going || e === newest) continue
            this.all.delete(k); size -= e.size
        }
    }

    /** The answer that was read before, also when a mark says that it may be wrong by now. */
    had<T>(name: V2RouteName, params: Record<string, string>, query: Query): T | undefined {
        const e = this.all.get(keyOf(name, params, query))
        return e?.has ? (e.data as T) : undefined
    }

    /** No page shows it any more. */
    drop(name: V2RouteName, params: Record<string, string>, query: Query) { this.all.delete(keyOf(name, params, query)) }

    /** The answer that is here or on its way; undefined = nobody asked. */
    peek<T>(name: V2RouteName, params: Record<string, string>, query: Query): Promise<T> | undefined {
        const e = this.all.get(keyOf(name, params, query))
        if (!e) return undefined
        return this.fresh(e) ? Promise.resolve(e.data as T) : e.going?.gen === e.gen ? (e.going.answer as Promise<T>) : undefined
    }

    /** When the first of these answers will be wrong by time alone, by the clock of the hub; null = none of them. What was due before an answer was read is in it. */
    nextDue(): number | null {
        let first: number | null = null
        for (const e of this.all.values()) if (e.has && !e.old) for (const at of this.moments(e)) if (at > e.at + this.skew && (first === null || at < first)) first = at
        return first
    }

    /** Those that are known, and the open items a minute after they were read: whatever else time did to them is seen then. */
    private moments(e: Readonly<Entry>): number[] { return e.name === 'itemList' && e.query.status === 'active' ? [...dueAt(e), e.at + this.skew + MIN] : dueAt(e) }

    /** The clock of the hub is so far ahead of this device. */
    skew = 0

    /** Marks what `at` made wrong. */
    passed(at: number) { this.mark((e) => e.has && this.moments(e).some((x) => x > e.at + this.skew && x <= at)) }

    mark(test: (e: Readonly<Entry>) => boolean) {
        for (const e of this.all.values()) if (test(e)) { e.gen++; e.old = true }
    }

    markAll() { this.mark(() => true) }

    /** These are wrong for certain: nothing of them is of use for the next read. */
    void(test: (e: Readonly<Entry>) => boolean) {
        for (const e of this.all.values()) if (test(e)) Object.assign(e, { gen: e.gen + 1, old: true, has: false, data: undefined, size: 0 })
    }

    entries(): Iterable<Readonly<Entry>> { return this.all.values() }
}

/** Handed out and nobody began: after so long it counts as stuck (hub lines/standing.ts UNOPENED_MS). */
const UNOPENED_MS = 10 * MIN
/** The moments at which this answer changes though nothing happens: 挂起 or 先放着 is over, the one it waits for is late, nobody began. */
function dueAt(e: Readonly<Entry>): number[] {
    type Row = { snoozedUntil?: number | null; line?: { status: string; createdAt: number; updatedAt: number }; standing?: { place: string; waits?: { until: number } } }
    const { items = [], later = [] } = (e.data ?? {}) as { items?: Row[]; later?: Row[] }, some = (l: (number | null | undefined)[]) => l.filter((n): n is number => !!n)
    if (e.name === 'itemMarks') return some(items.map((i) => i.snoozedUntil))
    if (e.name === 'askList') return some(later.map((a) => a.snoozedUntil))
    if (e.name === 'itemList' && e.query.status === 'active') return items.flatMap((i) => [...some([i.standing?.waits?.until]), ...(i.line?.status === 'opening' && i.standing?.place === 'doing' ? [Math.max(i.line.createdAt, i.line.updatedAt) + UNOPENED_MS] : [])])
    return []
}

const keyOf = (name: string, params: Record<string, string>, query: Query) => `${name} ${Object.values(params).join('/')} ${Object.entries(query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${v}`).sort().join('&')}`

type Lined = { items?: { lineId?: string | null; status?: string; payload?: { ruleKey?: string } }[]; later?: { lineId?: string | null }[] }
type Tree = { line: { id: string }; children: Tree[] }
/** An open alert that something hangs. */
const isHang = (i: NonNullable<Lined['items']>[number]) => (i.status === 'open' || i.status === 'seen') && HANG_RULES.includes(i.payload?.ruleKey ?? '')
const inTree = (t: Tree | undefined, id: string): boolean => !!t && (t.line.id === id || t.children.some((c) => inTree(c, id)))

/**
 * Marks what a hint touches. knows: is this line an item of the list or a dialogue of an employee, as far as the page knows?
 * A line nobody knows may be a new one under any of them.
 */
export function touch(reads: Reads, h: Hint, knows: (lineId: string) => boolean) {
    const names = (...n: V2RouteName[]) => reads.mark((e) => n.includes(e.name))
    /** Only what is open can change by itself: the pages of 全部 are put together from it (hub.ts everyItem). */
    const open = () => reads.mark((e) => e.name === 'itemList' && e.query.status === 'active')
    switch (h.type) {
        case 'inbox':
            open(); names('askList', 'askOfItem', 'handoverGet', 'itemGet')
            // A new one is among the open ones (hub.ts decisions). Only an answer changes the list of all.
            reads.mark((e) => e.name === 'inboxList' && (h.change !== 'created' || e.query.status === 'open'))
            break
        case 'report': // no id: any of them
            reads.mark((e) => ['askList', 'askOfItem', 'reportList'].includes(e.name) || (e.name === 'reportGet' && (!h.reportId || !e.has)))
            reads.void((e) => e.name === 'reportGet' && !!h.reportId && (e.params.id === h.reportId || (e.data as { summary?: { id: string } } | undefined)?.summary?.id === h.reportId))
            break
        case 'delivery':
            names('inboxList', 'askList', 'askOfItem', 'handoverGet', 'reportList', 'reportGet')
            line(h.lineId)
            break
        case 'line':
            names('opsLines', 'opsOverview', 'employeeList', 'scheduleList')
            line(h.lineId)
            break
        case 'message':
            names('employeeList')
            line(h.lineId, true)
            break
        // 置顶, 归档, 挂起, 知道了: the mark, and where the item stands with it.
        case 'marks': open(); names('itemMarks', 'itemGet'); break
        case 'group': names('groupList'); break
        // 先放着, 不用定了, or answered in its report: the item leaves 要你定的 with it.
        case 'ask': open(); names('askList', 'askOfItem', 'itemGet', 'employeeList'); reads.mark((e) => e.name === 'inboxList' && e.query.status === 'open'); break
        case 'employee': names('employeeList'); break
        case 'schedule': names('scheduleList'); break
        case 'ops': names('opsOverview'); break
        case 'session': {
            const of = new Set<string>()
            for (const e of reads.entries()) if (e.name === 'itemGet' && e.has) walk((e.data as { tree?: Tree & { line: { currentSessionId?: string | null } } }).tree, (t) => { if ((t.line as { currentSessionId?: string | null }).currentSessionId === h.sessionId) of.add(t.line.id) })
            reads.mark((e) => e.name === 'conversation' && of.has(e.params.lineId!))
            break
        }
        default: break
    }
    function line(id: string, words = false) {
        open()
        const known = knows(id) || [...reads.entries()].some((e) => e.name === 'itemGet' && e.has && inTree((e.data as { tree?: Tree }).tree, id))
        reads.mark((e) => {
            if (e.name === 'conversation') return e.params.lineId === id
            // On its way: the answer may be from before this.
            if (!e.has) return !!e.going && ['itemGet', 'inboxList', 'askList', 'askOfItem'].includes(e.name)
            if (e.name === 'itemGet') return !known || e.params.lineId === id || inTree((e.data as { tree?: Tree }).tree, id)
            // Its cards close when it closes. When it only goes on, that is so for the alert that it hangs. Questions name the line that asked, which may stand under the item.
            if (e.name === 'inboxList') return !!(e.data as Lined | undefined)?.items?.some((i) => i.lineId === id && (words ? isHang(i) : i.status === 'open' || i.status === 'seen'))
            if (e.name === 'askList' || e.name === 'askOfItem') { const d = e.data as Lined | undefined; return [...(d?.items ?? []), ...(d?.later ?? [])].some((a) => !!a.lineId && (a.lineId === id || !knows(a.lineId))) }
            return false
        })
    }
}
function walk(t: Tree | undefined, f: (t: Tree) => void) { if (t) { f(t); t.children.forEach((c) => walk(c, f)) } }

/** An event of the log as the stream tells it. The same table as the hub's (events/stream.ts eventToHints); reads.test.ts compares the two. */
export function hintsOf(e: { id: number; type: string; lineId: string | null; data: Record<string, unknown> }): Hint[] {
    const d = e.data, ops: Hint = { type: 'ops', eventId: e.id }
    switch (e.type) {
        case 'inbox_item': return [{ type: 'inbox', itemId: String(d.inboxItemId), change: 'created' }]
        case 'user_decision': return [{ type: 'inbox', itemId: String(d.inboxItemId), change: 'updated' }, ops]
        case 'inbox_changed': return [{ type: 'inbox', itemId: String(d.inboxItemId), change: 'updated' }]
        case 'item_marked': return [{ type: 'marks', lineIds: Array.isArray(d.lineIds) ? d.lineIds.map(String) : [] }]
        case 'item_grouped': return [{ type: 'group', groupId: String(d.groupId) }]
        case 'ask_marked': return [{ type: 'ask', askId: String(d.askId) }]
        case 'delivered': return e.lineId ? [{ type: 'delivery', lineId: e.lineId, deliveryId: String(d.deliveryId) }] : []
        case 'memory_written': return [{ type: 'memory', memoryId: String(d.memoryId), action: String(d.action) }]
        case 'user_message': return e.lineId ? [{ type: 'message', lineId: e.lineId, messageId: String(d.messageId) }] : []
        case 'round_claimed': case 'round_end': case 'user_message_taken_back':
            return e.lineId ? [{ type: 'message', lineId: e.lineId, messageId: String(d.roundId ?? d.queueId ?? e.id) }] : []
        case 'schedule_changed': return [{ type: 'schedule', scheduleId: String(d.scheduleId) }]
        case 'line_edited': return [{ type: 'line', lineId: String(d.lineId) }]
        // The line is gone, so the event does not stand under it.
        case 'line_discarded': return [...(d.lineId ? [{ type: 'line' as const, lineId: String(d.lineId) }] : []), ops]
        case 'line_opened': case 'line_status': case 'line_paused': case 'line_resumed':
            return e.lineId ? [{ type: 'line', lineId: e.lineId }, ops] : [ops]
        default: return [ops]
    }
}
