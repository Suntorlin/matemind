/**
 * 要你定的: open decisions of the inbox plus open ```decide questions of new reports, as one list.
 * An answer always lands first (inbox item or report_ask_answers), then goes to the line that asked.
 * A stopped line keeps the message waiting; a frozen instance gets no message until it runs again.
 */
import { LINE_KIND_REGISTRY, asksBack, type Ask, type AskState, type GoneAsk, type ItemAsk, type LineKind, type OutboxPayload, type Refusal, type SaidBefore } from '@matemind/protocol/v2'
import { changesOf } from '../kernel/changes'
import type { V2Kernel } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { decisionPayload } from '../inbox/store'
import { askedByClosed } from '../lines/closeNotice'
import { remarkOf } from './card'
import { parseOption, type DecideOption, type DecideQuestion } from './decide'
import { lockOf } from './locks'
import type { DeskPorts } from './ports'
import { Fresh, type FreshReport } from './fresh'
import { Guesses } from './guesses'
import { Moot } from './moot'
import { askedAgain, rewordedOnly, sameAsked, sameDecision } from './older'
import { sentencesOf, shortly, termsOf } from './plain'
import { Repeats, type Before } from './repeats'
import { ReportAsks, type AskedReport } from './reports'
import type { Gone } from './stale'
import { command, isRefusal, questionKey, refusal, tableExists } from './util'

type InboxRow = { id: string; title: string; line_id: string | null; employee_id: string | null; status: string; payload: string; created_at: number }
export type AnswerRow = { id: string; report_id: string; n: number; question_key: string; question: string; choice: string | null; note: string | null; line_id: string | null; sent_to_line_id: string | null; queue_id: string | null }
type Twin = { id: string; status: string; createdAt: number; words: Set<string>; options: { id: string; core: string }[] }
type Mark = { ask_id: string; question: string; title: string; line_id: string | null; closed_at: number | null; snoozed_until: number | null; apart_at: number | null; told: 'closed' | 'open' | null; told_round: string | null }
/** How a closed question reads where answers stand. */
export const CLOSED = '不用定了'
export const MERGED = '新报告里又问了，在那边定'
/** One question of a report the user is done with, in the words it had then. */
type Settled = { key: string; question: string; choice: string | null; closed: boolean; answer: string }
type SaidRow = { report_id: string; question_key: string; question: string; choice: string | null; note: string | null; answered_at: number; title: string }
/** Questions whose words are kept in memory: some weeks of them. */
const KNOWN_MAX = 5000
export type Marked = { ok: true; changed: string[]; gone?: GoneAsk[]; decided?: string[] }
type Ref = { from: 'inbox'; id: string } | { from: 'report'; reportId: string; key: string }

const OK = { ok: true as const }
/** stillOpen: the words were kept or passed on, and the question still needs an answer. asked: they went to the employee as a question. */
type Answered = { ok: true; stillOpen?: true; asked?: true }
/** An option without the remark in brackets behind it. */
const core = (label: string) => questionKey(label.replace(/\s*[(（][^()（）]*[)）]\s*$/, ''), [])
/** The option as its card says it: the name, and the gain and the price under it. */
const worded = (o: Pick<DecideOption, 'label' | 'why'>, more?: string | null) => { const { name, note } = remarkOf(o.label), all = [o.why, note].filter(Boolean).join('；') || more; return all ? { name, note: all } : {} }
/** What stands behind the question of ask_user: two sentences, and all of it when there is more. */
const told = (rest: string, about: string) => { const { short, more } = shortly([sentencesOf(rest)], about); return { background: short, ...(more ? { detail: rest } : {}) } }
/** An inbox question this long before the report counts as the same asking. */
const TWIN_BEFORE_MS = 24 * 3600_000

/** The question itself, and the background its employee wrote behind it: 「哪种风格？选好后我再动笔…」. Two questions in a row stay together. */
export function headOf(text: string): { question: string; rest: string } {
    const t = text.trim(), line = t.split('\n')[0]!.trim(), at = line.search(/[？?]/)
    const tail = at < 0 ? '' : line.slice(at + 1).trim()
    const head = at >= 3 && tail && !/[？?]/.test(tail) && !/^[（(」』”"]/.test(tail) ? line.slice(0, at + 1) : line
    return { question: head, rest: t.slice(t.indexOf(head) + head.length).trim() }
}

/** An unsent answer (frozen instance, no line to take it) is tried again this often. */
export const RESEND_EVERY_MS = 60_000

export function parseAskId(id: string): Ref | null {
    if (id.startsWith('inbox:') && id.length > 6) return { from: 'inbox', id: id.slice(6) }
    // The last part is the hash of the question and its options, never its place: a report that was edited in
    // the meantime can only answer 「not found」, not take the answer for another question.
    const m = /^report:(.+):([0-9a-f]{16}(?:-\d+)?)$/.exec(id)
    return m ? { from: 'report', reportId: m[1]!, key: m[2]! } : null
}

/** Option id of a report question: from its words, so another order of the options changes nothing. */
function optionIds(labels: string[]): string[] {
    const seen = new Map<string, number>()
    return labels.map((label) => {
        const id = questionKey(label, []).slice(0, 10)
        const nth = (seen.get(id) ?? 0) + 1
        seen.set(id, nth)
        return nth > 1 ? `${id}-${nth}` : id
    })
}

export class Asks {
    readonly reports: ReportAsks
    readonly guesses: Guesses
    /** What an answer leaves without a point, and what was asked once more. */
    readonly moot: Moot
    /** The same question in another report. */
    readonly repeats: Repeats
    /** New questions of reports that are not with the user yet. */
    readonly fresh: Fresh
    private readonly texts = new WeakMap<DecideQuestion, { question: string; key: string; lock: Ask['lock']; options: Ask['options'] }>()
    private twins = new Map<string, Twin[]>()
    /** The words of every report question that was shown, by id: the id alone says nothing once its report was changed. Newest last. */
    private readonly known = new Map<string, { question: string; options: string[]; lineId: string | null }>()
    private lastResend = 0
    private warm = false

    constructor(private readonly kernel: V2Kernel, private readonly ports: DeskPorts, waitMs = 0) {
        this.reports = new ReportAsks(kernel)
        this.guesses = new Guesses(kernel, () => this.open().filter((a) => !this.isMemoryCard(a.id)), (id) => this.find(id) !== null, (ask, optionId, from) => this.answerSaid(ask, optionId, from))
        this.moot = new Moot(kernel, { open: () => this.open(), itemOf: (id) => this.guesses.itemOf(id), isMemoryCard: (id) => this.isMemoryCard(id), close: (ask, gone, tell) => this.closeStale(ask, gone, tell), receiver: (id) => this.receiver(id), said: (round) => this.guesses.said(round) })
        this.repeats = new Repeats(kernel, ports, { open: () => this.all(), before: (since) => this.before(since), closeAs: (ask, was, p) => this.closeAs(ask, was, p) })
        let of: AskedReport[] | null = null, made: FreshReport[] = []
        this.fresh = new Fresh(kernel, {
            reports: () => {
                const list = this.reports.list()
                if (list !== of) { of = list; made = list.map((r) => ({ id: r.id, createdAt: r.createdAt, updatedAt: r.updatedAt, keys: r.questions.map((q) => this.key(r, q)) })) }
                return made
            },
            open: () => this.all(), spokeSince: (lineId, since) => this.guesses.spokeSince(lineId, since), tell: (id) => this.tell(id, 'system:desk'),
            settled: (id) => { const ref = parseAskId(id); return ref?.from === 'report' && (!!this.openAnswer(ref.reportId, ref.key) || (!!this.markOf(id)?.closed_at && !this.wentBecause(id))) },
        }, waitMs)
    }

    /* ---------------------------------------------------------------- read */

    list(): Ask[] {
        return this.guesses.decorate(this.shown()).map((a) => this.withItem(a))
    }

    /** itemId: the item a question belongs to, also when a helper under it asked. Not in the contract; an older page does not read it. */
    private withItem<T extends Ask>(a: T): T {
        const itemId = a.lineId ? this.guesses.itemOf(a.lineId).at(-1) : undefined
        return itemId ? { ...a, itemId } : a
    }

    /** What the user is to decide now: a new question of a report comes a little later (fresh.ts). */
    shown(): Ask[] {
        return this.open().filter((a) => !this.fresh.until(a))
    }

    /** The same with those, without what the user said about them since. For every check of the desk. */
    open(): Ask[] {
        const now = this.kernel.clock.now(), marks = this.marks()
        // One that is put off comes back by itself.
        for (const m of marks.values()) if ((m.snoozed_until ?? 0) > now) changesOf(this.kernel.db).until(m.snoozed_until!)
        return this.all().filter((ask) => (marks.get(ask.id)?.snoozed_until ?? 0) <= now)
    }

    /** 先放着: not on the list until its time. The next one to come back stands first. */
    later(): Ask[] {
        const now = this.kernel.clock.now(), marks = this.marks()
        return this.all().flatMap((ask) => { const until = marks.get(ask.id)?.snoozed_until ?? 0; return until > now ? [this.withItem({ ...ask, snoozedUntil: until })] : [] }).sort((a, b) => a.snoozedUntil! - b.snoozedUntil!)
    }

    private all(): Ask[] {
        const inbox = new Map(this.inboxAsks().map((ask) => [ask.id, ask]))
        const fromReports: Ask[] = []
        const open = this.openReportQuestions(), { into, maybe } = this.askedLater(open)
        for (const { report, q } of open) {
            if (into.has(`${report.id} ${this.key(report, q)}`)) continue
            const twin = this.twinOf(report, q)
            const ask = twin && inbox.get(`inbox:${twin.id}`)
            if (ask) inbox.set(ask.id, this.merged(ask, this.reportAsk(report, q)))
            else if (!twin) fromReports.push(this.reportAsk(report, q))
            // A twin that is done closed this one too.
        }
        const answers = new Map<string, SaidRow[]>()
        const asks = [...inbox.values(), ...fromReports].map((ask): Ask => {
            const older = [...into.values()].filter((x) => x.to === ask.id).map((x) => x.old), hint = maybe.get(ask.id), said = ask.id.startsWith('report:') ? this.saidBefore({ question: ask.question, options: ask.options.map((o) => o.label), lineId: ask.lineId }, ask.reportId!, answers) ?? this.repeats.said(ask.id) : null
            return older.length || hint || said ? { ...ask, ...(older.length ? { older } : {}), ...(hint ? { maybeOld: hint } : {}), ...(said ? { said } : {}) } : ask
        })
        const blocking = this.blockingLines(asks.map((ask) => ask.lineId).filter((id): id is string => id !== null))
        // ask_user is asked in the middle of the work: whoever asked stands there until it is answered.
        const held = (ask: Ask) => (ask.lineId === null ? 2 : blocking.has(ask.lineId) ? 0 : ask.id.startsWith('inbox:') ? 1 : 2)
        // Someone waits for it first, then the one that has waited longest; one report keeps its own order.
        return asks.sort((a, b) => held(a) - held(b) || a.createdAt - b.createdAt)
    }

    /* ---------------------------------------------------- 不用定了, 先放着 */

    private marks(): Map<string, Mark> {
        return new Map((this.kernel.db.query('SELECT * FROM ask_marks WHERE namespace = ?').all(this.kernel.namespace) as Mark[]).map((m) => [m.ask_id, m]))
    }

    private markOf(id: string): Mark | null {
        return this.kernel.db.query('SELECT * FROM ask_marks WHERE namespace = ? AND ask_id = ?').get(this.kernel.namespace, id) as Mark | null
    }

    /**
     * Questions that a newer report of the same employee asks again. Worked out on each read and written nowhere: when the
     * newer report no longer asks it, the old question is there again. It does not matter if the newer one is still open.
     */
    private askedLater(open: { report: AskedReport; q: DecideQuestion }[]) {
        const into = new Map<string, { to: string; old: { id: string; reportId: string; title: string } }>(), maybe = new Map<string, { reportId: string; title: string }>()
        if (!open.length) return { into, maybe }
        const marks = this.marks(), reports = this.reports.list()
        for (const { report, q } of open) {
            if (!report.employeeId) continue
            const id = `report:${report.id}:${this.key(report, q)}`, old = { question: this.fixed(report, q).question, q, lineId: report.lineId }
            // Newest first, so a chain of three goes into the last one.
            const newer = reports.filter((r) => r.employeeId === report.employeeId && r.createdAt > report.createdAt).sort((a, b) => b.createdAt - a.createdAt)
            for (const r of newer) for (const x of r.questions) {
                const how = into.has(`${report.id} ${this.key(report, q)}`) ? null : this.compared(id, `${r.id}:${this.key(r, x)}`, () => askedAgain(old, { question: this.fixed(r, x).question, q: x, lineId: r.lineId }))
                if (how === 'same' && !marks.get(id)?.apart_at) {
                    const twin = this.twinOf(r, x)
                    into.set(`${report.id} ${this.key(report, q)}`, { to: twin ? `inbox:${twin.id}` : `report:${r.id}:${this.key(r, x)}`, old: { id, reportId: report.id, title: report.title } })
                } else if (how && !maybe.has(id)) maybe.set(id, { reportId: r.id, title: r.title })
            }
        }
        return { into, maybe }
    }

    /** The words behind a key never change, so two of them are compared once. */
    private readonly pairs = new Map<string, 'same' | 'maybe' | null>()
    private compared(a: string, b: string, work: () => 'same' | 'maybe' | null) {
        const key = `${a} ${b}`, hit = this.pairs.get(key)
        if (hit !== undefined) return hit
        if (this.pairs.size > 20_000) this.pairs.clear()
        const made = work()
        this.pairs.set(key, made)
        return made
    }

    mark(body: { ids: string[]; requestId: string } & ({ op: 'close' } | { op: 'later'; until: number } | { op: 'open' })): Promise<Marked | Refusal> {
        const { requestId, ...what } = body
        return command<Marked>(this.kernel, requestId, { ...what, op: `mark:${what.op}` }, () => {
            const now = this.kernel.clock.now(), changed: string[] = [], gone: GoneAsk[] = [], decided: string[] = []
            if (what.op === 'later' && what.until <= now) return refusal('invalid_input', '这个时间已经过了。', '换一个晚一点的时间。')
            let why: Refusal | null = null
            for (const asked of new Set(what.ids)) {
                const res = what.op === 'close' ? this.close(asked, now) : what.op === 'later' ? this.putOff(asked, what.until) : this.bringBack(asked, now)
                if (!isRefusal(res)) changed.push(asked)
                // Not there, or answered: there is nothing left to put away, and that is what the user wanted.
                else if (res.code === 'not_found') gone.push(this.goneOf(asked))
                else if (res.code === 'invalid_transition' && what.op !== 'open') decided.push(asked)
                else why ??= res
            }
            return changed.length + gone.length + decided.length ? { ok: true as const, changed, ...(gone.length ? { gone } : {}), ...(decided.length ? { decided } : {}) } : why!
        })
    }

    private put(ask: Pick<Ask, 'id' | 'question' | 'title' | 'lineId'>, set: Partial<Pick<Mark, 'closed_at' | 'snoozed_until' | 'apart_at'>>, by: 'user' | 'system:desk' = 'user'): void {
        const { db, namespace } = this.kernel, m = { ...{ closed_at: null, snoozed_until: null, apart_at: null }, ...this.markOf(ask.id), ...set }
        db.query(`INSERT INTO ask_marks (namespace, ask_id, question, title, line_id, closed_at, snoozed_until, apart_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (namespace, ask_id) DO UPDATE SET closed_at = excluded.closed_at, snoozed_until = excluded.snoozed_until, apart_at = excluded.apart_at`)
            .run(namespace, ask.id, ask.question.slice(0, 500), ask.title.slice(0, 200), ask.lineId, m.closed_at, m.snoozed_until, m.apart_at)
        this.tell(ask.id, by)
    }

    /** Other devices of the user (events/stream.ts). */
    private tell(askId: string, by: 'user' | 'system:desk' = 'user'): void { this.kernel.events.append({ type: 'ask_marked', lineId: null, data: { askId }, actor: by }) }

    /** The newest answer of the user to the same question in another report of the same item. rows: read once a line. */
    private saidBefore(asked: { question: string; options: string[]; lineId: string | null }, reportId: string, rows = new Map<string, SaidRow[]>()): SaidBefore | null {
        const { db, namespace } = this.kernel, { lineId } = asked
        if (!lineId) return null
        if (!rows.has(lineId)) rows.set(lineId, db.query(`SELECT a.report_id, a.question_key, a.question, a.choice, a.note, a.answered_at, r.title FROM report_ask_answers a JOIN reports r ON r.id = a.report_id
            WHERE a.namespace = ? AND a.line_id = ? AND a.withdrawn_at IS NULL ORDER BY a.answered_at DESC, a.rowid DESC LIMIT 200`).all(namespace, lineId) as SaidRow[])
        const hit = rows.get(lineId)!.find((r) => r.report_id !== reportId && sameAsked(asked, { question: r.question, options: () => this.reportQuestion({ from: 'report', reportId: r.report_id, key: r.question_key })?.q.options.map((o) => o.label) ?? [r.choice ?? ''] }))
        return hit ? { reportId: hit.report_id, title: hit.title, answer: [hit.choice, hit.note].filter(Boolean).join('。'), picked: hit.choice !== null, at: hit.answered_at } : null
    }

    /** What became of questions that a page still shows. */
    states(ids: string[]): AskState[] {
        return ids.map((asked): AskState => {
            const { id } = this.canonical(asked), found = this.find(id), ref = parseAskId(id)
            if (!found || !ref) return { id: asked, state: 'gone', gone: this.goneOf(asked) }
            if (found.answered) {
                const answer = ref.from === 'inbox' ? this.inboxAnswer(ref.id) ?? CLOSED : this.reportAnswer(ref.reportId, ref.key) ?? CLOSED
                const why = answer === CLOSED ? this.wentBecause(id) : null
                // why: not in the contract; an older page does not read it.
                return answer === CLOSED ? { id: asked, state: 'closed', ...why } as AskState : { id: asked, state: 'answered', answer }
            }
            return { id: asked, state: (this.markOf(id)?.snoozed_until ?? 0) > this.kernel.clock.now() ? 'later' : 'open' }
        })
    }

    /** What became of a question that is not there: only what is on record. */
    goneOf(askId: string): GoneAsk {
        const ref = parseAskId(askId), reportId = ref?.from === 'report' ? ref.reportId : null, about = reportId ? this.reports.about(reportId) : null
        const words = this.known.get(askId), said = words && reportId ? this.saidBefore(words, reportId) : null
        return { ...(said ? { said } : {}), id: askId, reportId, title: about?.title ?? null, employeeId: about?.employeeId ?? null, updatedAt: about?.updatedAt ?? null }
    }

    /** not_found with what happened, so that no page has to say 「它不在了」. rest: what that means for what the user just did. */
    missing(askId: string, rest = ''): Refusal {
        const gone = this.goneOf(askId)
        const what = !gone.reportId ? '服务器上没有这道题了' : gone.title === null ? '这道题所在的报告已经删掉了' : gone.updatedAt ? '报告更新过，里面没有这道题了' : '报告里没有这道题'
        return { ...refusal('not_found', `${what}${rest}。`), gone }
    }

    /** An ask that still waits, or why nothing can be done with it. */
    private waiting(askId: string): Ask | Refusal {
        const { id } = this.canonical(askId), found = this.find(id)
        if (!found) return this.missing(askId)
        return found.answered ? refusal('invalid_transition', '这件你已经定过了。', '想改就先撤回。') : found.ask
    }

    private close(askId: string, now: number): { ok: true } | Refusal {
        // Closed already, in another tab: it is as the user wants it, and 撤回 still opens it.
        if (this.markOf(this.canonical(askId).id)?.closed_at) return OK
        const ask = this.waiting(askId)
        if (isRefusal(ask)) return ask
        const ref = parseAskId(ask.id)!
        // An inbox question has a state for this, which every other reader of the inbox knows.
        const res = ref.from === 'inbox' ? this.ports.inbox.dismiss(ref.id) : OK
        if (isRefusal(res)) return res
        this.put(ask, { closed_at: now, snoozed_until: null })
        return OK
    }

    private putOff(askId: string, until: number): { ok: true } | Refusal {
        const ask = this.waiting(askId)
        if (isRefusal(ask)) return ask
        this.put(ask, { snoozed_until: until })
        return OK
    }

    private bringBack(askId: string, now: number): { ok: true } | Refusal {
        const id = this.settledId(this.canonical(askId).id), was = this.markOf(id)
        if (was?.closed_at) return this.unclose(id)
        if (was?.snoozed_until) { this.put({ id, question: was.question, title: was.title, lineId: was.line_id }, { snoozed_until: null }); return OK }
        const ask = this.waiting(askId)
        if (isRefusal(ask)) return ask
        this.put(ask, { apart_at: now })
        return OK
    }

    private unclose(id: string): { ok: true } | Refusal {
        const was = this.markOf(id)!, ref = parseAskId(id)!
        const res = ref.from === 'inbox' ? this.ports.inbox.reopen(ref.id) : OK
        if (isRefusal(res)) return res
        this.put({ id, question: was.question, title: was.title, lineId: was.line_id }, { closed_at: null, snoozed_until: null })
        return OK
    }

    /** What the user closed, or opened again, since this line last got something to do. Said once; it starts nothing. */
    noteFor(lineId: string, roundId: string): string {
        const { db, namespace } = this.kernel
        const news = (db.query(`SELECT m.* FROM ask_marks m LEFT JOIN line_rounds r ON r.id = m.told_round WHERE m.namespace = ?1 AND (
                m.told_round = ?2 OR r.status = 'aborted' OR (m.closed_at IS NOT NULL AND m.told IS NOT 'closed') OR (m.closed_at IS NULL AND m.told = 'closed'))`).all(namespace, roundId) as Mark[])
            .filter((m) => (m.closed_at !== null || m.told !== null) && this.receiver(m.line_id) === lineId)
        if (!news.length) return ''
        for (const m of news) db.query('UPDATE ask_marks SET told = ?, told_round = ? WHERE namespace = ? AND ask_id = ?').run(m.closed_at !== null ? 'closed' : 'open', roundId, namespace, m.ask_id)
        const line = (m: Mark) => `- 《${m.title}》：${m.question.split('\n')[0]}`, went = news.filter((m) => m.closed_at !== null && this.wentBecause(m.ask_id)), back = went.filter((m) => this.takenBack(m)), merged = went.filter((m) => !back.includes(m)), closed = news.filter((m) => m.closed_at !== null && !went.includes(m)), open = news.filter((m) => m.closed_at === null)
        return [
            ...(closed.length ? ['用户关掉了下面的问题，说不用定了。这不是同意任何选项：不要按推荐的做，也不要再问同一题。', ...closed.map(line)] : []),
            ...(merged.length ? ['你问的下面几题已经并进后来的题，从用户的卡上拿掉了。它们没有得到批准：不要按任何选项做，也不要再问，等新题的答案。', ...merged.map(line)] : []),
            ...(back.length ? ['派活的人替你收回了下面的问题，原因在括号里。用户没有看，也没有同意：不要按任何选项做。以后真要问，可以再问。', ...back.map(line)] : []),
            ...(open.length ? ['下面的问题用户又打开了，还等他定。', ...open.map(line)] : []),
        ].join('\n')
    }

    private isMemoryCard(id: string): boolean {
        const ref = parseAskId(id)
        return ref?.from === 'inbox' && !!(this.kernel.db.query("SELECT json_extract(payload, '$.source') AS source FROM inbox_items WHERE id = ? AND json_valid(payload)").get(ref.id) as { source: string | null } | null)?.source?.startsWith('memory:')
    }

    /** Report questions the user picked an answer for, or closed, since then. Own words are left out: they mostly asked for another round. */
    private before(since: number): Before[] {
        const { db, namespace } = this.kernel
        const picked = db.query(`SELECT a.report_id AS reportId, a.question_key AS key, a.question, a.choice, a.note, a.answered_at AS at, r.title FROM report_ask_answers a JOIN reports r ON r.id = a.report_id
            WHERE a.namespace = ? AND a.withdrawn_at IS NULL AND a.choice IS NOT NULL AND a.answered_at >= ?`).all(namespace, since) as { reportId: string; key: string; question: string; choice: string; note: string | null; at: number; title: string }[]
        // Closed by closeAs or closeStale at that very time, and not again by the user since.
        const byItself = new Set((db.query("SELECT substr(dedupe_key, instr(dedupe_key, ':') + 1) || ':' || created_at AS k FROM held_asks WHERE namespace = ? AND substr(dedupe_key, 1, instr(dedupe_key, ':')) IN ('repeat:','done:','dropped:','closed:','moot:','again:','own:')").all(namespace) as { k: string }[]).map((r) => r.k))
        const closed = [...this.marks().values()].flatMap((m): Before[] => {
            const ref = m.closed_at !== null && m.closed_at >= since && !byItself.has(`${m.ask_id}:${m.closed_at}`) ? parseAskId(m.ask_id) : null
            return ref?.from === 'report' ? [{ reportId: ref.reportId, key: ref.key, question: m.question, title: m.title, answer: CLOSED, closed: true, at: m.closed_at! }] : []
        })
        return [...picked.map(({ choice, note, ...row }) => ({ ...row, answer: [choice, note].filter(Boolean).join('。'), closed: false })), ...closed]
    }

    /** Closed like the user's own 不用定了, once: a question they put off or opened again keeps its mark and is left alone. */
    private closeAs(ask: Ask, was: Before, probability: number): void {
        if (this.markOf(ask.id) || isRefusal(this.waiting(ask.id))) return
        // The judge alone is not enough. Its report may ask something else by now: then nobody can say, and the question stays.
        const old = this.optionsOf(`report:${was.reportId}:${was.key}`)
        if (!old || !sameDecision({ question: ask.question, options: ask.options.map((o) => o.label) }, { question: was.question, options: old })) return
        const { db, namespace, clock } = this.kernel, now = clock.now()
        db.transaction(() => {
            // On record with the questions that did not reach the user: which one it was taken for, and how sure that was.
            db.query(`INSERT OR IGNORE INTO held_asks (id, namespace, mode, reason, question, how, reply, ref, probability, employee_id, line_id, dedupe_key, created_at) VALUES (?, ?, 'held', 'ruled', ?, ?, '{}', ?, ?, ?, ?, ?, ?)`)
                .run(newId('ha', now), namespace, ask.question, `和你在《${was.title}》里关掉的「${was.question}」是同一题`, `report:${was.reportId}:${was.key}`, probability, ask.employeeId, ask.lineId, `repeat:${ask.id}`, now)
            this.markClosed(ask, was, now)
        })()
    }
    private optionsOf(id: string): string[] | null {
        const ref = parseAskId(id), at = ref?.from === 'report' ? this.reportQuestion(ref) : null
        return at ? at.q.options.map((o) => o.label) : this.known.get(id)?.options ?? null
    }
    private markClosed(ask: Ask, was: Before, now: number): void {
        this.put({ ...ask, question: `${ask.question}（和《${was.title}》里关掉的「${was.question}」是同一题）` }, { closed_at: now }, 'system:desk')
    }

    /** Out of date for certain (stale.ts): put away like 不用定了, once, with the reason on record. 撤回 opens it for good. Its employee is not told when it comes from them. */
    closeStale(ask: Ask, gone: Gone, tell = false, note?: string): boolean {
        const ref = parseAskId(ask.id)
        if (!ref || this.markOf(ask.id) || isRefusal(this.waiting(ask.id))) return false
        // The one that asked is over (the user may have closed it), or nobody may start now: then nobody is told to go on, and the user gets the question.
        if (note && (!ask.lineId || this.receiver(ask.lineId) !== ask.lineId || this.mustWait(ask.lineId))) return false
        const { db, namespace, clock } = this.kernel, now = clock.now()
        return db.transaction(() => {
            if (ref.from === 'inbox' && isRefusal(this.ports.inbox.dismiss(ref.id))) return false
            db.query(`INSERT OR IGNORE INTO held_asks (id, namespace, mode, reason, question, how, reply, ref, probability, employee_id, line_id, dedupe_key, created_at) VALUES (?, ?, 'held', 'ruled', ?, ?, '{}', ?, ?, ?, ?, ?, ?)`)
                .run(newId('ha', now), namespace, ask.question, gone.why, gone.ref, gone.probability, ask.employeeId, ask.lineId, `${gone.key}:${ask.id}`, now)
            this.put({ ...ask, question: `${ask.question}（${gone.why}）` }, { closed_at: now }, 'system:desk')
            if (!tell) db.query("UPDATE ask_marks SET told = 'closed' WHERE namespace = ? AND ask_id = ?").run(namespace, ask.id)
            // What the employee is to do instead (reportGate.ts), as a note of Matemind: with the closing, or not at all.
            if (note) this.kernel.outbox.enqueue('desk.say', { lineId: ask.lineId, text: note, system: true } satisfies OutboxPayload<'desk.say'>)
            return true
        })()
    }

    /** Why a question went by itself, in words for the user. Null: they closed it, or it is open. */
    private wentBecause(askId: string): { why: string } | null {
        const at = this.markOf(askId)?.closed_at
        const row = at ? this.kernel.db.query("SELECT how AS why FROM held_asks WHERE namespace = ? AND created_at = ? AND dedupe_key IN (?, ?, ?, ?, ?, ?)").get(this.kernel.namespace, at, ...['moot', 'again', 'dropped', 'done', 'closed', 'own'].map((k) => `${k}:${askId}`)) as { why: string } | null : null
        return row
    }

    /** By the line that asked, or the one that opened it (stale.ts). */
    private takenBack(m: Mark): boolean {
        return this.kernel.db.query('SELECT 1 FROM held_asks WHERE namespace = ? AND created_at = ? AND dedupe_key = ?').get(this.kernel.namespace, m.closed_at, `dropped:${m.ask_id}`) !== null
    }

    /** The answer that made these needless was taken back: they are asked again. */
    private reopenMoot(askId: string): void {
        for (const { key } of this.kernel.db.query("SELECT dedupe_key AS key FROM held_asks WHERE namespace = ? AND ref = ? AND dedupe_key LIKE 'moot:%'").all(this.kernel.namespace, `answer:${askId}`) as { key: string }[]) {
            const id = key.slice('moot:'.length)
            if (this.wentBecause(id) && this.find(id)) this.unclose(id)
        }
    }

    private inboxAsks(id?: string): Ask[] {
        const { db, namespace } = this.kernel
        const rows = db
            .query(`SELECT i.id, i.title, i.line_id, i.employee_id, i.status, i.payload, i.created_at, s.title AS line_title
                FROM inbox_items i LEFT JOIN line_specs s ON s.line_id = i.line_id
                WHERE i.namespace = ? AND i.kind = 'decision' AND ${id ? 'i.id = ?' : "i.status IN ('open','seen')"}`)
            .all(...(id ? [namespace, id] : [namespace])) as (InboxRow & { line_title: string | null })[]
        return rows.map((row) => {
            const payload = decisionPayload(row.payload)
            // One bad row must not take the list down, and must not vanish: it stands there and can be closed.
            if (!payload) return {
                id: `inbox:${row.id}`, question: `这条读不出来：${row.title || '没有标题'}`, why: `内容存坏了，选不了，也答不了。可以点「不用定了」收起来。编号 ${row.id}`,
                options: [], employeeId: row.employee_id, lineId: row.line_id, reportId: null, title: row.line_title ?? row.title, lock: null, createdAt: row.created_at,
            }
            // Options of a memory card are whole memory texts; nothing in them is a mark.
            const isMemory = payload.source.startsWith('memory:')
            const parsed = payload.options.map((o) => ({ id: o.id, option: isMemory ? { label: o.label, recommended: !!o.recommended, why: null } : parseOption(o.label), recommended: o.recommended }))
            const options = parsed.map((p) => ({ id: p.id, label: p.option.label, recommended: p.recommended ?? p.option.recommended, ...(isMemory ? {} : worded(p.option)) }))
            // An employee often writes its background behind the question. Only the question is the title.
            const { question, rest } = isMemory ? { question: payload.question, rest: '' } : headOf(payload.question)
            const reason = parsed.find((_, i) => options[i]!.recommended)?.option.why ?? null
            return {
                id: `inbox:${row.id}`,
                question,
                // A memory card keeps the user's words until an option is picked; show them, so they are not lost.
                why: payload.note ? `你写过：${payload.note}` : [rest, rest && reason ? `推荐的理由：${reason}` : reason].filter(Boolean).join('\n') || null,
                options,
                ...(isMemory ? {} : told(rest, [payload.question.slice(0, payload.question.length - rest.length), ...payload.options.map((o) => o.label)].join('\n'))),
                employeeId: row.employee_id,
                lineId: row.line_id,
                reportId: null,
                title: row.line_title ?? row.title,
                lock: lockOf(payload.question, payload.options.map((o) => o.label)),
                createdAt: row.created_at,
            }
        })
    }

    private goneEmployees(): Set<string> {
        if (!tableExists(this.kernel, 'employees')) return new Set()
        return new Set((this.kernel.db.query("SELECT id FROM employees WHERE namespace = ? AND status IN ('retired','archived')").all(this.kernel.namespace) as { id: string }[]).map((r) => r.id))
    }

    /** Questions of new reports without a standing answer of their own. */
    private openReportQuestions(): { report: AskedReport; q: DecideQuestion }[] {
        // An employee the user removed asks nothing any more: nobody is left to read the answer. What it handed over has a new owner.
        const gone = this.goneEmployees()
        const reports = this.reports.list().filter((r) => !r.employeeId || !gone.has(r.employeeId))
        if (reports.length === 0) return []
        this.twins = this.inboxQuestions([...new Set(reports.map((r) => r.lineId).filter((id): id is string => id !== null))])
        const answered = new Set(
            (this.kernel.db.query('SELECT report_id, question_key FROM report_ask_answers WHERE namespace = ? AND withdrawn_at IS NULL').all(this.kernel.namespace) as { report_id: string; question_key: string }[]).map((r) => `${r.report_id} ${r.question_key}`),
        )
        for (const m of this.marks().values()) { const ref = m.closed_at ? parseAskId(m.ask_id) : null; if (ref?.from === 'report') answered.add(`${ref.reportId} ${ref.key}`) }
        const settled = this.settled()
        return reports.flatMap((report) => report.questions.filter((q) => !answered.has(`${report.id} ${this.key(report, q)}`) && !this.reworded(report, q, settled)).map((q) => ({ report, q })))
    }

    /** What the user answered or closed, by report. only = one report. */
    private settled(only?: string): Map<string, Settled[]> {
        const { db, namespace } = this.kernel, out = new Map<string, Settled[]>()
        const put = (reportId: string, row: Settled) => out.set(reportId, [...(out.get(reportId) ?? []), row])
        const rows = db.query(`SELECT report_id, question_key, question, choice, note FROM report_ask_answers WHERE namespace = ? AND withdrawn_at IS NULL ${only ? 'AND report_id = ?' : ''} ORDER BY answered_at DESC, rowid DESC`).all(...(only ? [namespace, only] : [namespace])) as SaidRow[]
        for (const r of rows) put(r.report_id, { key: r.question_key, question: r.question, choice: r.choice, closed: false, answer: [r.choice, r.note].filter(Boolean).join('。') })
        for (const m of this.marks().values()) {
            const ref = m.closed_at ? parseAskId(m.ask_id) : null
            if (ref?.from === 'report' && (!only || ref.reportId === only)) put(ref.reportId, { key: ref.key, question: m.question, choice: null, closed: true, answer: CLOSED })
        }
        return out
    }

    /** The question the user settled in this report before its employee changed the words. One that is still in the report stands for itself. */
    private reworded(report: AskedReport, q: DecideQuestion, settled = this.settled(report.id)): Settled | null {
        const rows = settled.get(report.id)
        if (!rows) return null
        const { question, options } = this.fixed(report, q), now = { question, options: options.map((o) => o.label) }
        const there = new Set(report.questions.map((x) => this.key(report, x)))
        return rows.find((r) => !there.has(r.key) && !this.markOf(`report:${report.id}:${this.key(report, q)}`)?.apart_at && rewordedOnly(now, r)) ?? null
    }

    /* An employee often asks the same thing twice: with ask_user and in its report. The inbox item is the one that
     * counts: it carries the answer, and the report question is open or closed with it. No second record is kept. */

    /** Questions of the inbox by line, newest first, answered ones too. */
    private inboxQuestions(lineIds: string[]): Map<string, Twin[]> {
        const out = new Map<string, Twin[]>()
        if (lineIds.length === 0) return out
        const rows = this.kernel.db
            .query(`SELECT id, line_id, status, payload, created_at FROM inbox_items WHERE namespace = ? AND kind = 'decision' AND line_id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC, rowid DESC`)
            .all(this.kernel.namespace, JSON.stringify(lineIds)) as (Pick<InboxRow, 'id' | 'status' | 'payload' | 'created_at'> & { line_id: string })[]
        for (const row of rows) {
            const payload = decisionPayload(row.payload)
            if (!payload) continue // no words to compare; inboxAsks shows it
            if (payload.source.startsWith('memory:')) continue
            // ask_user may carry the background below the question.
            const words = new Set([payload.question, payload.question.split('\n')[0]!, headOf(payload.question).question].map((text) => questionKey(text, [])))
            const list = out.get(row.line_id) ?? []
            out.set(row.line_id, list)
            list.push({ id: row.id, status: row.status, createdAt: row.created_at, words, options: payload.options.map((o) => ({ id: o.id, core: core(o.label) })) })
        }
        return out
    }

    /** The inbox question of the same line that asks this in the same words and shares an option (or one side has none). */
    private twinOf(report: AskedReport, q: DecideQuestion): Twin | null {
        const words = questionKey(q.question || report.title, [])
        const mine = q.options.map((o) => core(o.label))
        return (report.lineId && this.twins.get(report.lineId)?.find((t) =>
            t.words.has(words) && t.createdAt >= report.createdAt - TWIN_BEFORE_MS && (mine.length === 0 || t.options.length === 0 || t.options.some((o) => mine.includes(o.core))))) || null
    }

    private merged(inbox: Ask, report: Ask): Ask {
        const known = inbox.options.some((o) => o.recommended)
        return {
            ...inbox,
            reportId: inbox.reportId ?? report.reportId,
            why: inbox.why && report.why && !known ? `${inbox.why}\n推荐的理由：${report.why}` : inbox.why ?? report.why,
            lock: inbox.lock ?? report.lock,
            ...(inbox.background || inbox.detail ? {} : { background: report.background, ...(report.detail ? { detail: report.detail } : {}) }),
            ...(report.pictures ? { pictures: report.pictures } : {}),
            options: inbox.options.map((o) => { const twin = report.options.find((r) => core(r.label) === core(o.label)); return { ...o, ...(!o.note && twin?.note ? { name: o.label, note: twin.note } : {}), recommended: known ? o.recommended : !!twin?.recommended } }),
        }
    }

    /** What depends only on the text of a question, worked out once per parsed question. */
    private fixed(report: AskedReport, q: DecideQuestion) {
        const hit = this.texts.get(q)
        if (hit) return hit
        const question = q.question || report.title
        const labels = q.options.map((o) => o.label)
        const hash = (x: DecideQuestion) => questionKey(x.question || report.title, x.options.map((o) => o.label))
        const own = hash(q)
        // Word for word the same question twice in one report: the second one gets its own key.
        const nth = report.questions.filter((x) => x.n <= q.n && hash(x) === own).length
        const ids = optionIds(labels)
        const fresh = {
            question,
            key: own + (nth > 1 ? `-${nth}` : ''),
            // Also what the card says under an option and in front of the question: a price that stands in the report alone, and what a yes allows as well.
            lock: lockOf(question, [...q.options.map((o) => o.raw), ...termsOf({ why: q.why, notes: q.card.notes, about: q.card.detail ?? q.card.background })]),
            options: q.options.map((o, i) => ({ id: ids[i]!, label: o.label, recommended: o.recommended, ...worded(o, q.card.notes[i]) })),
        }
        this.texts.set(q, fresh)
        return fresh
    }

    private key(report: AskedReport, q: DecideQuestion): string {
        return this.fixed(report, q).key
    }

    private reportAsk(report: AskedReport, q: DecideQuestion): Ask {
        const { question, options, lock } = this.fixed(report, q), id = `report:${report.id}:${this.key(report, q)}`
        this.known.delete(id)
        this.known.set(id, { question, options: options.map((o) => o.label), lineId: report.lineId })
        if (this.known.size > KNOWN_MAX) this.known.delete(this.known.keys().next().value!)
        return {
            id,
            question,
            why: q.why,
            options,
            background: q.card.background,
            ...(q.card.detail ? { detail: q.card.detail } : {}),
            ...(q.card.pictures.length ? { pictures: q.card.pictures } : {}),
            employeeId: report.employeeId,
            lineId: report.lineId,
            reportId: report.id,
            title: report.title,
            lock,
            createdAt: report.createdAt,
        }
    }

    /** Lines that stand still, or whose result another active line waits for. */
    private blockingLines(ids: string[]): Set<string> {
        const unique = [...new Set(ids)]
        if (unique.length === 0) return new Set()
        const marks = unique.map(() => '?').join(',')
        const rows = this.kernel.db
            .query(`SELECT l.id FROM work_lines l LEFT JOIN work_lines p ON p.id = l.parent_id
                WHERE l.id IN (${marks}) AND l.status IN ('opening','running','blocked','delivered') AND (
                    l.status = 'blocked'
                    OR (p.kind NOT IN ('main','key') AND p.status IN ('opening','running','blocked') AND l.expected_delivery <> 'none')
                    OR EXISTS (SELECT 1 FROM line_specs s JOIN work_lines a ON a.id = s.line_id WHERE s.assignee_line_id = l.id AND a.kind = 'ask' AND a.status IN ('opening','running','blocked')))`)
            .all(...unique) as { id: string }[]
        return new Set(rows.map((r) => r.id))
    }

    /** Every question of the reports of one item and of `more` reports, with what the user chose. Oldest report first. */
    ofItem(lineId: string, more: string[]): ItemAsk[] {
        const { db, namespace } = this.kernel
        const own = db.query(`WITH RECURSIVE tree(id) AS (SELECT id FROM work_lines WHERE namespace = ? AND id = ? UNION SELECT l.id FROM work_lines l JOIN tree t ON l.parent_id = t.id)
            SELECT d.report_id AS id, MIN(d.created_at) AS at FROM deliveries d WHERE d.line_id IN (SELECT id FROM tree) AND d.report_id IS NOT NULL
              AND (SELECT kind FROM work_lines WHERE id = ?) NOT IN ('main','key') GROUP BY d.report_id ORDER BY at`).all(namespace, lineId, lineId) as { id: string }[]
        const ids = [...new Set([...own.map((r) => r.id), ...more])].slice(0, 200), now = this.kernel.clock.now()
        /** One the user put off is there and is not asked: it says until when. */
        const later = (a: ItemAsk): ItemAsk => { const until = a.answer === null ? this.markOf(a.id)?.snoozed_until ?? 0 : 0; if (until <= now) return a; changesOf(db).until(until); return { ...a, snoozedUntil: until } }
        return ids.flatMap((id) => {
            const report = this.reports.list(id)[0]
            if (!report) return []
            const old = this.reports.isOld(id), gone = !!report.employeeId && this.goneEmployees().has(report.employeeId)
            const { into } = old ? { into: new Map() } : this.askedLater(report.questions.map((q) => ({ report, q })))
            const all = report.questions.map((q): ItemAsk => {
                const ask = this.reportAsk(report, q), { id: real } = this.canonical(ask.id), ref = parseAskId(real)!
                if (ref.from === 'inbox') {
                    const answer = this.inboxAnswer(ref.id)
                    return answer === null ? { ...(this.inboxAsks(ref.id)[0] ?? ask), id: real, reportId: id, old, answer } : { ...ask, id: real, old, answer }
                }
                const said = this.reportAnswer(id, ref.key)
                if (said === null && this.markOf(ask.id)?.closed_at) return { ...ask, old, answer: CLOSED }
                const to = said !== null ? undefined : into.get(`${id} ${ref.key}`) as { to: string } | undefined
                if (to) return { ...ask, old, answer: MERGED }
                return { ...ask, old, answer: said }
            })
            return (gone ? all.filter((a) => a.answer !== null) : all).map(later)
        })
    }

    /** What was answered in the inbox, in words. Null = open. */
    private inboxAnswer(id: string): string | null {
        const row = this.kernel.db.query('SELECT status, payload FROM inbox_items WHERE id = ?').get(id) as { status: string; payload: string } | null
        if (row?.status === 'dismissed') return CLOSED
        if (row?.status !== 'done') return null
        // Kept as 「<option id>」 or 「<option id>：<note>」; the words of the option are in its list.
        const kept = decisionPayload(row.payload), option = kept?.options.find((o) => kept.answer === o.id || kept.answer?.startsWith(`${o.id}：`))
        return option ? parseOption(option.label).label + kept!.answer!.slice(option.id.length) : kept?.answer ?? '定过了'
    }

    private reportAnswer(reportId: string, key: string): string | null {
        const said = this.openAnswer(reportId, key)
        if (said) return [said.choice, said.note].filter(Boolean).join('。')
        const at = this.markOf(`report:${reportId}:${key}`)?.closed_at ? null : this.reportQuestion({ from: 'report', reportId, key })
        return at && (this.reworded(at.report, at.q)?.answer ?? null)
    }

    /** One ask with its state, or null when it does not exist (any more). */
    find(id: string): { ask: Ask; answered: boolean; memoryCard: boolean; unreadable?: true } | null {
        const ref = parseAskId(id)
        if (!ref) return null
        if (ref.from === 'inbox') {
            const ask = this.inboxAsks(ref.id)[0]
            if (!ask) return null
            const row = this.kernel.db.query("SELECT status, payload FROM inbox_items WHERE id = ?").get(ref.id) as { status: string; payload: string }, payload = decisionPayload(row.payload)
const answered = row.status === 'done' || row.status === 'dismissed'
            // As the page shows it: the lock and the suggestion of the same question in a report count too.
            const shown = answered ? undefined : this.list().find((x) => x.id === id)
            return { ask: shown ?? ask, answered, memoryCard: !!payload?.source.startsWith('memory:'), ...(payload ? {} : { unreadable: true as const }) }
        }
        const at = this.reportQuestion(ref)
        return at && { ask: this.reportAsk(at.report, at.q), answered: this.openAnswer(ref.reportId, ref.key) !== null || !!this.markOf(id)?.closed_at || this.reworded(at.report, at.q) !== null, memoryCard: false }
    }

    /**
     * The ask that counts for an id: a report question with a twin in the inbox stands for that inbox item.
     * `option` turns an option of the report into the one of the inbox item, or into words when it has no such option.
     */
    canonical(id: string): { id: string; option: (optionId: string) => { optionId?: string; words?: string } } {
        const same = { id, option: (optionId: string) => ({ optionId }) }
        const ref = parseAskId(id)
        if (ref?.from !== 'report' || this.openAnswer(ref.reportId, ref.key)) return same
        const at = this.reportQuestion(ref)
        if (!at?.report.lineId) return same
        this.twins = this.inboxQuestions([at.report.lineId])
        const twin = this.twinOf(at.report, at.q)
        if (!twin) return same
        const options = this.reportAsk(at.report, at.q).options
        return {
            id: `inbox:${twin.id}`,
            option: (optionId) => {
                const label = options.find((o) => o.id === optionId)?.label
                const match = label === undefined ? undefined : twin.options.find((o) => o.core === core(label))
                return match ? { optionId: match.id } : label === undefined ? { optionId } : { words: label }
            },
        }
    }

    private reportQuestion(ref: Extract<Ref, { from: 'report' }>): { report: AskedReport; q: DecideQuestion } | null {
        const report = this.reports.list(ref.reportId)[0]
        const q = report?.questions.find((x) => this.key(report, x) === ref.key)
        return report && q ? { report, q } : null
    }

    private openAnswer(reportId: string, key: string): AnswerRow | null {
        return this.kernel.db.query('SELECT * FROM report_ask_answers WHERE namespace = ? AND report_id = ? AND question_key = ? AND withdrawn_at IS NULL').get(this.kernel.namespace, reportId, key) as AnswerRow | null
    }

    /* -------------------------------------------------------------- answer */

    answer(id: string, body: { optionId?: string; note?: string; decided?: true; requestId: string }): Promise<Answered | Refusal> {
        const { optionId, note, decided } = body
        return command<Answered>(this.kernel, body.requestId, { op: 'answer', id, optionId: optionId ?? null, note: note ?? null, ...(decided ? { decided } : {}) }, () => (!optionId && !decided && note?.trim() ? this.askBack(id, note.trim()) : null) ?? this.record(id, optionId, note), () => this.flush())
    }

    /**
     * 「这是做什么用的」 in the box of a question is no answer: it goes to the one who asked, as words of the user, and the question stays. A card
     * of the memory keeps its note as before. Null: these words decide, or there is nothing to ask about. Nobody there to answer it: the user hears so, and their words stay in the box.
     */
    private askBack(askId: string, words: string): Answered | Refusal | null {
        const { id } = this.canonical(askId), found = this.find(id)
        if (!found || found.answered || found.unreadable || found.memoryCard || !asksBack(words, found.ask.options.map((o) => o.label))) return null
        const { ask } = found
        if (!this.receiver(ask.lineId)) return refusal('conflict', '这是一个问题，但问你的人已经不在了，没人能答。', '直接选一项，或写明怎么定。')
        this.kernel.outbox.enqueue('desk.say', { lineId: ask.lineId, text: `《${ask.title}》「${ask.question}」\n${words}\n（我先问一句，这题还没定。答了我再选。）`, asked: true } satisfies OutboxPayload<'desk.say'>)
        return { ok: true, stillOpen: true, asked: true }
    }

    /** Writes the answer down. Runs inside the transaction of the command; flush() sends it afterwards. */
    record(askId: string, picked: string | undefined, words: string | undefined): { ok: true; stillOpen?: true } | Refusal {
        const { id, option: translate } = this.canonical(askId)
        const { optionId: chosen, words: other } = picked ? translate(picked) as { optionId?: string; words?: string } : {}
        const rawNote = [other, words].filter(Boolean).join('。')
        const found = this.find(id)
        if (!found) return this.missing(askId, '，你的选择没记下')
        if (found.answered) return refusal('invalid_transition', '这件你已经定过了。', '想改就先撤回，再重新选。')
        if (found.unreadable) return refusal('conflict', '这条内容存坏了，答不了，这次没有记下。', '点「不用定了」收起来。')
        const note = rawNote.trim() || undefined
        const option = found.ask.options.find((o) => o.id === chosen)
        if (chosen && !option) return refusal('conflict', '选项刚才变了，这次没有记下。', '刷新后重新选。')
        if (!option && !note) return refusal('invalid_input', '还没有选，也没有写答复。', '选一项，或写一句话。')
        const ref = parseAskId(id)!
        // The user's own words stand as the choice, so the line and the decision record read them in full.
        if (ref.from === 'inbox') return this.ports.inbox.answer(ref.id, option?.id ?? note!, note)

        const { report, q } = this.reportQuestion(ref)!
        const now = this.kernel.clock.now()
        const answerId = newId('ra', now)
        this.kernel.db
            .query('INSERT INTO report_ask_answers (id, namespace, report_id, n, question_key, question, choice, note, line_id, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(answerId, this.kernel.namespace, ref.reportId, q.n, ref.key, found.ask.question, option?.label ?? null, note ?? null, report.lineId, now)
        this.tell(id)
        this.ports.memory.recordDecision({ question: found.ask.question, options: found.ask.options.map((o) => o.label), choice: option?.label ?? note!, lineId: report.lineId, sourceRef: `report_answer:${answerId}` })
        return OK
    }

    /**
     * The user answered it in the dialogue (guesses.ts, settles.ts): kept like a press on the card, with their words. The line that asked hears of it like of
     * any answer ('sent'), but not when it is the one that has the words in hand ('here'): it would read, and answer, the same thing twice.
     * Once only: when the user took it back, their next press decides.
     */
    private answerSaid(ask: Ask, optionId: string, from: { queueId: string; sentence: string; lineId: string }): 'here' | 'sent' | null {
        const { db, namespace, clock } = this.kernel, ref = parseAskId(ask.id), now = clock.now(), key = `said:${ask.id}`
        if (!ref || this.saidRow(ask.id) || this.isMemoryCard(ask.id)) return null
        const went = db.transaction((): 'here' | 'sent' | null => {
            const option = ask.options.find((o) => o.id === optionId)!, here = this.receiver(ask.lineId) === from.lineId
            if (isRefusal(this.record(ask.id, optionId, `在对话里说的：「${from.sentence}」`))) return null
            db.query(`INSERT INTO held_asks (id, namespace, mode, reason, question, how, reply, ref, probability, employee_id, line_id, dedupe_key, created_at) VALUES (?, ?, 'held', 'ruled', ?, ?, '{}', ?, NULL, ?, ?, ?, ?)`)
                .run(newId('ha', now), namespace, ask.question, `你在对话里说了「${from.sentence}」，按「${option.label}」定了`, `message:${from.queueId}`, ask.employeeId, ask.lineId, key, now)
            if (!here) return 'sent'
            if (ref.from === 'inbox') db.query("UPDATE outbox SET status = 'done', done_at = ?, error = 'said in the dialogue' WHERE topic = 'inbox.answered' AND status = 'pending' AND id LIKE ?").run(now, `inbox.answered:${ref.id}:%`)
            else db.query('UPDATE report_ask_answers SET queue_id = ?, sent_to_line_id = ? WHERE namespace = ? AND report_id = ? AND question_key = ? AND withdrawn_at IS NULL').run(from.queueId, from.lineId, namespace, ref.reportId, ref.key)
            return 'here'
        }).immediate()
        if (went === 'sent') void this.flush().catch((error) => console.error('[v2 desk] not sent yet, the tick tries again:', error instanceof Error ? error.message : error))
        return went
    }

    /** The message that answered this question in the dialogue, when one did. */
    private saidRow(askId: string): { queueId: string } | null {
        const row = this.kernel.db.query('SELECT ref FROM held_asks WHERE namespace = ? AND dedupe_key = ?').get(this.kernel.namespace, `said:${askId}`) as { ref: string } | null
        return row && { queueId: row.ref.slice('message:'.length) }
    }

    /** Puts a kept answer on a line. Leaves it unsent (queue_id NULL) when nothing may take it now. */
    private async send(answerId: string): Promise<void> {
        const row = this.kernel.db.query('SELECT * FROM report_ask_answers WHERE id = ? AND queue_id IS NULL AND withdrawn_at IS NULL').get(answerId) as AnswerRow | null
        const to = row ? this.receiver(row.line_id) : null
        if (!row || !to || this.mustWait(to)) return
        const said = row.choice ? ` → ${row.choice}。${row.note ? `补充：${row.note}` : ''}` : ` → ${row.note}`
        const over = to !== row.line_id && this.kernel.db.query("SELECT l.id, s.title FROM work_lines l LEFT JOIN line_specs s ON s.line_id = l.id WHERE l.id = ? AND l.status IN ('closed','failed')").get(row.line_id) as { id: string; title: string | null } | null
        const sent = await this.ports.lines.postAsUser(to, `《${this.reportTitle(row.report_id)}》我定了：${row.question}${said}${over ? askedByClosed(over.id, over.title) : ''}`, `ask:${row.id}`)
        if (isRefusal(sent)) return
        this.kernel.db.query('UPDATE report_ask_answers SET queue_id = ?, sent_to_line_id = ? WHERE id = ?').run(sent.queueId, to, row.id)
    }

    /** A message on a line nothing holds could start a session, so a frozen instance waits. */
    private mustWait(lineId: string): boolean {
        return this.ports.lines.frozen(lineId) && !this.ports.lines.isPaused(lineId)
    }

    /** The asking line; when it is closed, the nearest open line above it; else the main line of its employee. */
    private receiver(lineId: string | null): string | null {
        const { db, namespace } = this.kernel
        const seen = new Set<string>()
        let employeeId: string | null = null
        for (let id = lineId; id && !seen.has(id); ) {
            seen.add(id)
            const line = db.query('SELECT l.kind, l.status, l.parent_id, s.employee_id FROM work_lines l LEFT JOIN line_specs s ON s.line_id = l.id WHERE l.id = ?').get(id) as { kind: LineKind; status: string; parent_id: string | null; employee_id: string | null } | null
            if (!line) break
            employeeId ??= line.employee_id
            if (LINE_KIND_REGISTRY[line.kind].holdsSession && line.status !== 'closed' && line.status !== 'failed') return id
            id = line.parent_id
        }
        if (!employeeId) return null
        const main = db.query("SELECT s.line_id FROM line_slots s JOIN work_lines l ON l.id = s.line_id WHERE s.namespace = ? AND s.employee_id = ? AND s.slot_key = 'main' AND l.status NOT IN ('closed','failed')").get(namespace, employeeId) as { line_id: string } | null
        return main?.line_id ?? null
    }

    /** Tick: answers kept while the instance was frozen go out once it runs. */
    async resend(now: number): Promise<void> {
        if (!this.warm) {
            // The first read of every new report costs tens of ms; do it here, not in the user's first request.
            this.warm = true
            this.openReportQuestions()
        }
        if (now - this.lastResend < RESEND_EVERY_MS) return
        this.lastResend = now
        await this.flush()
    }

    /** Sends what is written down and may go out now: take-backs first, then answers, each oldest first. */
    async flush(): Promise<void> {
        const { db, namespace, clock } = this.kernel
        const says = db.query("SELECT id, payload FROM outbox WHERE namespace = ? AND topic = 'desk.say' AND status = 'pending' ORDER BY created_at, rowid LIMIT 50").all(namespace) as { id: string; payload: string }[]
        for (const row of says) {
            const { lineId, text, asked, system } = JSON.parse(row.payload) as OutboxPayload<'desk.say'>
            const to = this.receiver(lineId)
            if (!to || this.mustWait(to) || isRefusal(await (system ? this.ports.lines.tell(to, text, row.id) : this.ports.lines.postAsUser(to, text, asked ? `asked:${row.id}` : row.id)))) continue
            db.query("UPDATE outbox SET status = 'done', attempts = attempts + 1, done_at = ? WHERE id = ?").run(clock.now(), row.id)
        }
        const rows = db.query('SELECT id FROM report_ask_answers WHERE queue_id IS NULL AND withdrawn_at IS NULL AND namespace = ? ORDER BY answered_at, rowid LIMIT 50').all(namespace) as { id: string }[]
        for (const row of rows) await this.send(row.id)
    }

    /* -------------------------------------------------------------- reopen */

    reopen(id: string, requestId: string): Promise<{ ok: true } | Refusal> {
        return command(this.kernel, requestId, { op: 'reopen', id }, () => this.takeBack(id), () => this.flush())
    }

    private takeBack(askId: string): { ok: true } | Refusal {
        const id = this.settledId(this.canonical(askId).id)
        if (this.markOf(id)?.closed_at) return this.unclose(id)
        const ref = parseAskId(id)
        const found = this.find(id)
        // A kept answer is found by its own key, also when the report no longer asks this.
        const row = ref?.from === 'report' ? this.openAnswer(ref.reportId, ref.key) : null
        if (!ref || (!found && !row)) return this.missing(askId, '，什么都没有撤')
        if (!row && !found!.answered) {
            // It went into the question of a newer report: from now on it stands by itself.
            const at = ref.from === 'report' ? this.reportQuestion(ref) : null
            if (at && this.askedLater([at]).into.size) this.put(found!.ask, { apart_at: this.kernel.clock.now() })
            return OK
        }
        this.reopenMoot(id)
        let lineId = found?.ask.lineId ?? null
        let state: 'recalled' | 'sent' | 'none'
        let what: string
        if (ref.from === 'inbox') {
            if (found!.memoryCard && !this.ports.memory.takeBackCard(ref.id)) return refusal('conflict', '这条记忆后来又改过，不能直接撤回。', '去记忆页改这一条。')
            const back = this.ports.inbox.reopen(ref.id)
            if (isRefusal(back)) return back
            state = found!.memoryCard ? 'none' : this.ports.lines.recallInboxAnswer(ref.id)
            // Its employee read it in the dialogue; no message of the desk went out that could be called back.
            if (state === 'none' && this.saidRow(id)) state = 'sent'
            this.ports.memory.withdraw(`inbox:${ref.id}`)
            what = `「${found!.ask.question}」`
        } else {
            this.kernel.db.query('UPDATE report_ask_answers SET withdrawn_at = ? WHERE id = ?').run(this.kernel.clock.now(), row!.id)
            this.tell(id)
            // The words themselves are the message then: they stay, and so does what else was learnt from them.
            const words = row!.queue_id !== null && this.saidRow(id)?.queueId === row!.queue_id
            state = words ? 'sent' : row!.queue_id ? this.ports.lines.recall(row!.queue_id) : 'none'
            lineId = row!.sent_to_line_id
            this.ports.memory.withdraw(`report_answer:${row!.id}`)
            if (row!.queue_id && !words) this.ports.memory.withdraw(`message:${row!.queue_id}`)
            what = `《${this.reportTitle(ref.reportId)}》「${row!.question}」`
        }
        this.ports.memory.withdraw(`ask:${id}`) // the 「以后别问我」 rule made from this question
        if (state !== 'sent') return OK
        // The line has read the answer: it must also read that it no longer holds.
        this.kernel.outbox.enqueue('desk.say', { lineId, text: `撤回：${what}我刚才的决定先不算。先别按它做，等我重新定。` } satisfies OutboxPayload<'desk.say'>)
        return OK
    }

    /** The words of a report changed after the user settled a question: 撤回 on the new words takes back what stands under the old ones. */
    private settledId(id: string): string {
        const ref = parseAskId(id)
        if (ref?.from !== 'report' || this.openAnswer(ref.reportId, ref.key) || this.markOf(id)?.closed_at) return id
        const at = this.reportQuestion(ref), was = at && this.reworded(at.report, at.q)
        return was ? `report:${ref.reportId}:${was.key}` : id
    }

    private reportTitle(id: string): string {
        return (this.kernel.db.query('SELECT title FROM reports WHERE id = ?').get(id) as { title: string } | null)?.title ?? ''
    }
}
