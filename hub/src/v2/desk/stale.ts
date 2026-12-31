/**
 * What went out of date goes by itself. The time line of an item is
 * what the user said, picked and closed in it and what its employee handed in; the later one counts. It is read from the tables that are there.
 * A question goes when
 *   the user answered it in the dialogue                                 (guesses.ts, settles.ts: that is an answer, not a closing)
 *   its employee says so in a later hand-in: 「不用答了：「<the question>」，<why>」. So may the line that opened the one that asked, also when
 *   that one is closed. Not when it needs the user's own
 *   word and the reason is that the step was taken: a thing done without them is what they should see
 *   the user had said what they want, in words too thin to count alone, and the hand-in says that exactly this is done (judge)
 *   the user closed the item and left the question alone for some hours. Users
 *   answer a question of a closed item up to an hour or two later, and questions of items that an employee or Matemind closed. Those stay
 * A hand-in card goes when the same item hands in again, or the user writes in it after that.
 * What goes is on record with the reason, and 撤回 opens it for good. Only what happens from now on is read (cursors desk.stale, desk.closed).
 */
import type { Ask, JudgeQuestion } from '@matemind/protocol/v2'
import { readCursor, writeCursor } from '../events/fold'
import { ownWords } from '../kernel/ownWords'
import type { V2Kernel } from '../kernel/ports'
import { needsUser } from '../lines/runReports'
import { answersHandIn, needsOwnWord, saysTaken } from './settles'
import type { DeskPorts } from './ports'

export const STALE = { done: 0.9, everyMs: 3_000, batch: 200, tries: 3, closedMs: 3 * 3_600_000, closedEveryMs: 60_000 } as const
const CONSUMER = 'desk.stale', CLOSED = 'desk.closed'

/** An open question with what the user said about it in the dialogue: the message, the words in it, the option it means. */
export type Said = { ask: Ask; queueId: string; quote: string; option: string }
/** why: for the user, on the closed question. ref: what it stands on. */
export type Gone = { why: string; ref: string; key: 'done' | 'dropped' | 'closed' | 'moot' | 'again' | /** back to its employee (reportGate.ts) */ 'own'; probability: number | null }

export function saysDone(question: string, option: string, handIn: string): JudgeQuestion {
    return {
        id: 'done', type: 'yes_no', candidate: `QUESTION: ${question}\nTHE USER WANTS: ${option}\n\nHANDED IN LATER: ${handIn}`,
        instructions: '`candidate` holds a question to a user whether to take a step, what the user wants, and what the employee handed in later. Does the hand-in say that this very step has been taken, so that the question comes too late to decide anything? A side wish of the user (send me the link) or a remark about what was not tested does not change that. No when the step is only begun, prepared, planned, done in part or on a test site, when it failed or was taken back, when something else was done than the user wants, or when the hand-in is about another thing.',
    }
}

const flat = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s?!.,。，！？、「」"']+/g, '')
/** Where the 「 before this text ends. A question may quote words itself: 「条款页写着「…」，要不要删？」. */
function closing(text: string): number {
    let depth = 1
    for (let i = 0; i < text.length; i++) { if (text[i] === '「') depth++; else if (text[i] === '」' && --depth === 0) return i }
    return text.indexOf('」') // one is missing: the first that closes, as before
}
/** The lines of a hand-in that take a question back. Without a reason it does not count. */
export function takenBack(text: string): { question: string; why: string }[] {
    return [...text.matchAll(/^[ \t]*(?:[-*]\s*)?\**不用答了\**[:：][ \t]*「(.*)$/gm)].flatMap((m) => {
        const at = closing(m[1]!), question = m[1]!.slice(0, at), why = m[1]!.slice(at + 1).replace(/^[\s，,。：:]*(?:(?:原因|因为)[：:]\s*)?/, '').trim()
        return at >= 6 && at <= 400 && why ? [{ question, why: why.slice(0, 200) }] : []
    })
}
/** 「测试误发」, 「内容是编的」: about the card, not about the step it asks for. */
const SLIP = /误发|错发|发错|问错|不该(?:发|问)|重复(?:发|问)|测试(?:卡|题|时|用|数据)|编造|(?:是|都)编的/
/** Does the reason say that the step was taken? What it says of a card sent by mistake does not count: 「测试时误发了部署卡」. */
export const tookStep = (why: string): boolean => saysTaken(why.split(/[，,。；;]/).filter((part) => !SLIP.test(part)).join('，'))

/** The one open question that begins with these words. Two of them, or none: nothing. */
export function meant(asks: readonly Ask[], words: string): Ask | null {
    const w = flat(words), hits = w.length >= 5 ? asks.filter((a) => { const q = flat(a.question); return q.startsWith(w) || (q.length >= 5 && w.startsWith(q)) }) : []
    return hits.length === 1 ? hits[0]! : null
}

export class StaleAsks {
    private busy = false
    private notBefore = 0
    private readonly tried = new Map<number, number>()
    private closedAfter = 0

    constructor(private readonly kernel: V2Kernel, private readonly ports: Pick<DeskPorts, 'masked'>, private readonly asks: { open(): Ask[]; itemOf(lineId: string): string[]; inItem(lineId: string): Ask[]; said(lineId: string): Said[]; close(ask: Ask, gone: Gone, tell?: boolean): void }) {}

    async tick(now: number): Promise<void> {
        if (this.busy || now < this.notBefore) return
        this.busy = true
        this.notBefore = now + STALE.everyMs
        try {
            const { db, events, clock } = this.kernel
            // The first time: from here on. What was there before stays as it is.
            const there = (c: string) => db.query('SELECT 1 FROM event_cursors WHERE consumer = ?').get(c) !== null
            // A time and no event: it never moves, and the archive keeps every event after the oldest cursor (events/archive.ts).
            if (!there(CLOSED)) writeCursor(db, CLOSED, now, now)
            if (!there(CONSUMER)) return void writeCursor(db, CONSUMER, (db.query('SELECT COALESCE(MAX(id), 0) AS id FROM line_events').get() as { id: number }).id, now)
            this.closedItems(now)
            for (const e of events.readAfter(readCursor(db, CONSUMER), STALE.batch)) {
                try {
                    if (e.type === 'enqueued' && e.lineId && e.data.from === null && e.data.kind === 'message') this.wrote(e.lineId, e.data.queueId)
                    if (e.type === 'delivered' && e.lineId) await this.handedIn(e.lineId, e.data.deliveryId)
                } catch {
                    // No judge, no budget: a few more tries, then the question stays.
                    const n = (this.tried.get(e.id) ?? 0) + 1
                    this.tried.set(e.id, n)
                    if (n < STALE.tries) return
                }
                this.tried.delete(e.id)
                writeCursor(db, CONSUMER, e.id, clock.now())
            }
        } finally { this.busy = false }
    }

    private async handedIn(lineId: string, deliveryId: string): Promise<void> {
        const row = this.kernel.db.query('SELECT text, status, created_at AS at, to_line_id AS receiver FROM deliveries WHERE id = ?').get(deliveryId) as { text: string; status: string; at: number; receiver: string | null } | null
        if (!row) return
        this.takeBack(lineId, row, deliveryId)
        // The rest is about what the user got to see.
        if (row.receiver !== null) return
        // A note on the way (「顺便告诉你…」) does not take the place of the result.
        if (this.kernel.db.query('SELECT 1 FROM line_specs WHERE line_id = ? AND final_delivery_id = ?').get(lineId, deliveryId)) this.settleCards(lineId, row.at, `delivery:${deliveryId}`)
        const text = row.status === 'ok' ? this.ports.masked(row.text.slice(0, 3000)) : null
        if (text === null) return
        for (const { ask, quote, queueId, option } of this.asks.said(lineId)) {
            const question = this.ports.masked(ask.question)
            if (question === null || ask.createdAt >= row.at) continue
            const [answer] = await this.kernel.judge.ask([saysDone(question, option, text)]), p = answer?.probabilities.yes ?? 0
            if (p >= STALE.done) this.asks.close(ask, { why: `你在对话里说过「${quote}」，他交付说已经做完：${row.text.replace(/\s+/g, ' ').trim().slice(0, 160)}`, ref: `message:${queueId}`, key: 'done', probability: p })
        }
    }

    /** Whoever it is handed in to. The asker hears of it when somebody else took its question back. */
    private takeBack(lineId: string, row: { text: string; at: number; receiver: string | null }, deliveryId: string): void {
        const lines = takenBack(row.text)
        if (!lines.length) return
        const item = row.receiver === null ? this.asks.inItem(lineId) : []
        for (const back of lines) {
            const mine = new Map([...item, ...this.asks.open().filter((a) => a.lineId && this.opened(lineId, a.lineId))].map((a) => [a.id, a]))
            const ask = meant([...mine.values()].filter((a) => a.createdAt < row.at), back.question)
            if (ask && !(needsOwnWord(ask) && tookStep(back.why))) this.asks.close(ask, { why: `他说这题不用答了：${back.why}`, ref: `delivery:${deliveryId}`, key: 'dropped', probability: null }, ask.lineId !== lineId && !item.some((a) => a.id === ask.id))
        }
    }

    /** Is it the line itself, or did it open that one, or the one that opened it? Not what the user opened under an employee: that is theirs. */
    private opened(by: string, lineId: string): boolean {
        const up = this.kernel.db.query('SELECT parent_id AS parent, upstream FROM work_lines WHERE id = ?')
        for (let id: string | null = lineId, n = 0; id && n < 8; n++) {
            if (id === by) return true
            const line = up.get(id) as { parent: string | null; upstream: string } | null
            id = line?.upstream === 'line' ? line.parent : null
        }
        return false
    }

    /** The user wrote in an item: what was handed in there before that, they have answered. */
    private wrote(lineId: string, queueId: string): void {
        const m = this.kernel.db.query("SELECT q.text, q.created_at AS at FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.id = ? AND c.actor_id = 'user' AND c.request_id NOT LIKE 'ask:%' AND c.request_id NOT LIKE 'asked:%' AND c.request_id NOT GLOB 'ob_*'").get(queueId) as { text: string; at: number } | null
        if (m && answersHandIn(ownWords(m.text))) this.settleCards(lineId, m.at)
    }

    /**
     * Hand-in cards of this line from before. by: the hand-in that takes their place, when it has a card. Not those of an employee's own dialogue,
     * where each is about another thing, and not 「要用户处理：…」: that is done when the user did it.
     */
    private settleCards(lineId: string, before: number, by?: string): void {
        const { db, namespace, inbox } = this.kernel
        const line = db.query('SELECT kind FROM work_lines WHERE id = ?').get(lineId) as { kind: string } | null
        if (!line || line.kind === 'main' || line.kind === 'key') return
        const cards = db.query("SELECT dedupe_key AS key, created_at AS at, json_extract(payload, '$.excerpt') AS text FROM inbox_items WHERE namespace = ? AND kind = 'delivery' AND line_id = ? AND status IN ('open','seen') AND dedupe_key IS NOT NULL").all(namespace, lineId) as { key: string; at: number; text: string | null }[]
        if (by && !cards.some((c) => c.key === by)) return
        for (const c of cards) if (c.at < before && c.key !== by && !needsUser(c.text ?? '')) inbox.settle?.(c.key)
    }

    /** Questions of items the user closed themself some hours ago, and did nothing with since. */
    private closedItems(now: number): void {
        if (now < this.closedAfter) return
        this.closedAfter = now + STALE.closedEveryMs
        const { db } = this.kernel, start = readCursor(db, CLOSED)
        const closing = db.query("SELECT e.actor, e.at FROM line_events e JOIN work_lines w ON w.id = e.line_id WHERE e.line_id = ? AND w.status = 'closed' AND e.type = 'line_status' AND json_extract(e.data, '$.to') = 'closed' ORDER BY e.id DESC LIMIT 1")
        for (const ask of this.asks.open()) {
            const item = ask.lineId ? this.asks.itemOf(ask.lineId).at(-1) : undefined, c = item ? (closing.get(item) as { actor: string; at: number } | null) : null
            if (c && c.actor === 'user' && c.at > start && ask.createdAt < c.at && now - c.at >= STALE.closedMs) this.asks.close(ask, { why: '你关掉了这件事，之后没有再答这题', ref: `line:${item}`, key: 'closed', probability: null })
        }
    }
}
