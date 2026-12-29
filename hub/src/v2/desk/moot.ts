/**
 * One item is one card with everything it still needs. When the user settles one
 * question of an item, the others are read again. The employee who gets the answer has all the facts, so it says which question the answer
 * leaves without a point (ask_answered with NEEDLESS), in the turn that brings the answer: no judge, no extra call. The rules here look at the
 * two texts on their own, and only when both agree the question goes. The same for a question that is asked once more (AGAIN).
 *
 * To go is no yes to any option. The employee is told that nothing was approved, the reason stands on the time line, and 找回 opens it for good.
 * What costs money, deletes, goes out to others, is pushed or touches data goes only when the answer says no to that very step or takes it out
 * of the employee's hands. In doubt it stays: a card too many costs a look.
 *
 * Only questions of the one who gets the answer are read again. Another helper of the item can mean something else with the same words:
 * 「先做 1 和 2」 there and 「第 1、2 项」 here can be two lists.
 */
import type { Actor, Ask, Refusal } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { ownWords } from '../kernel/ownWords'
import { decisionPayload } from '../inbox/store'
import { parseOption } from './decide'
import { askCode } from './guesses'
import { isNo, needsOwnWord, stepsIn, withoutSteps } from './settles'
import type { Gone } from './stale'
import { refusal } from './util'
import { hasWords, passedOn, sentenceOf, sharedTerms, unsure, withoutFiles } from './words'

/** Numbers no question has as an option. The tool takes a number, and its form is part of the CLI. */
export const NEEDLESS = 99, AGAIN = 98
const NOTE = { asks: 6, question: 80, option: 30, answer: 160 } as const

/** What the user settled: the question, the option they took and all their words. question null: said in the dialogue. */
export type Decided = { ref: string; askId: string | null; question: string | null; label: string | null; text: string }
type Card = Pick<Ask, 'question' | 'options' | 'lock' | 'why'>
export type Verdict = { ok: true } | { ok: false; why: 'unsure' | 'own-word' | 'other' }

const cut = (text: string, max: number) => { const t = text.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t }
const flat = (text: string) => text.replace(/\s+/g, '')
const numbers = (text: string) => new Set(text.normalize('NFKC').match(/\d+(?:\.\d+)?/g) ?? [])
/** An option without its remark: 「我自己发（代价：表单要你填）」. */
const bare = (label: string) => label.replace(/\s*[(（][\s\S]*$/, '').trim() || label
/** 「我自己发」, 「你自己来」: the user takes the step over. */
const OWN_HANDS = /(?:我|你|用户|老板)\s*(?:们)?\s*自己/
const strong = (card: Card) => card.lock === 'money' || card.lock === 'publish' || card.lock === 'delete' || needsOwnWord(card)

/** Does this answer leave the other question without a point? words: the option they took, or the sentence that says it. */
export function voids(card: Card, by: { question: string | null; label: string | null; words: string }): Verdict {
    const words = by.label ? bare(by.label) : by.words
    // Words that ask or set a condition settle nothing. An option they pressed is a decision, however it reads.
    if (!by.label && unsure(words)) return { ok: false, why: 'unsure' }
    // Words in the dialogue are about many things: only a clear 「不做了」 or 「我自己来」 leaves a question without a point.
    if (!by.question && !isNo(words) && !OWN_HANDS.test(words)) return { ok: false, why: 'other' }
    if (!strong(card)) return { ok: true }
    const asked = [card.question, ...card.options.map((o) => bare(o.label))].join('\n'), from = `${by.question ?? ''}\n${words}`, steps = stepsIn(card.question).length ? stepsIn(card.question) : stepsIn(asked)
    const clauses = words.split(/[，,。；;、\n]/).filter(Boolean)
    if (OWN_HANDS.test(words) && sharedTerms(asked, from) >= 2) return { ok: true }
    // 「先不公开」 to 「什么时候公开？」: the very step, and the thing it is about when the two questions name one.
    if (clauses.some((c) => isNo(c) && (steps.length ? stepsIn(c).some((s) => steps.includes(s)) : sharedTerms(c, card.question) >= 2)) && about(card, by.question)) return { ok: true }
    return { ok: false, why: 'own-word' }
}
/** Both name the same thing beside the step. */
const about = (card: Card, question: string | null) => !question || sharedTerms(withoutSteps(card.question), withoutSteps(question)) >= 2

/** Money and shares as an option names them: 「3 万积分」, 「$20」, 「25%」. */
const amounts = (card: Card) => new Set(card.options.flatMap((o) => bare(o.label).normalize('NFKC').match(/[$¥€]\s*\d+(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s*(?:万|元|美元|美金|刀|积分|%)/g) ?? []).map(flat))
/** More than what is named: 「另外几份材料」, 「其他页面」, 「全部」. */
const OPEN_END = /另外|其他|其它|其余|几[份个条页张]|全部|所有|\b(?:others?|all|rest)\b/i
/** What stands on both sides of an 「和」: 「直达链接和示例照」 names two things. */
const listed = (question: string) => [...question.matchAll(/([^，,。；;：:、\s和及与跟]{1,8})\s*(?:以及|和|及|与|跟|、)\s*(?=([^，,。；;：:、\s和及与跟]{1,5}))/g)].flatMap((m) => [m[1]!, m[2]!])
/** Every thing the one names stands in the other too. */
const covers = (a: string, b: string) => OPEN_END.test(a) === OPEN_END.test(b) && listed(a).every((x) => sharedTerms(x, b) > 0)
/** Deleting and paying are never only a way to speak. */
const HARD = [5, 6]

/**
 * Do two questions ask for the same step on the same thing, for the same amount, and reach equally far? In doubt no: then both stay.
 * 「菜单和另外几份海报」 and 「菜单和英文版菜单」 are two: they can get two answers.
 */
export function sameThing(a: Card, b: Card): boolean {
    const [x, y] = [a, b].map((c) => ({ question: c.question, asks: stepsIn(c.question), offers: [...new Set(c.options.flatMap((o) => stepsIn(bare(o.label))))], n: numbers(c.question), money: amounts(c) })) as [Side, Side]
    const equal = <T>(p: Set<T>, q: Set<T>) => p.size === q.size && [...p].every((v) => q.has(v))
    if (!equal(x.n, y.n) || !equal(x.money, y.money) || !covers(x.question, y.question) || !covers(y.question, x.question)) return false
    const shared = sharedTerms(withoutSteps(x.question), withoutSteps(y.question))
    if (x.asks.length || y.asks.length) return equal(new Set(x.asks), new Set(y.asks)) && shared >= 2
    // Neither question names a step (「…怎么处理？」): the options must not go apart, and the words must say more.
    if (x.offers.length && y.offers.length && !equal(new Set(x.offers), new Set(y.offers))) return false
    return shared >= 3 && !HARD.some((s) => x.offers.includes(s) !== y.offers.includes(s))
}
type Side = { question: string; asks: number[]; offers: number[]; n: Set<string>; money: Set<string> }

type Desk = {
    open(): Ask[]; itemOf(lineId: string): string[]; isMemoryCard(askId: string): boolean
    /** tell: whoever asked it is to hear of it with its next turn. */
    close(ask: Ask, gone: Gone, tell?: boolean): boolean
    receiver(lineId: string | null): string | null
    said(roundId: string): { id: string; text: string; at: number }[]
}

export class Moot {
    constructor(private readonly kernel: V2Kernel, private readonly desk: Desk) {}

    /** The other open questions of the one who asked this, in the same item. In the dialogue of an employee, which is about many things: of the same report. */
    private beside(at: { id: string | null; lineId: string | null; reportId?: string | null }): Ask[] {
        const item = at.lineId ? this.desk.itemOf(at.lineId).at(-1) : undefined
        return this.desk.open().filter((a) => a.id !== at.id && a.lineId && !this.desk.isMemoryCard(a.id) && a.lineId === at.lineId && (item ? true : !!at.reportId && a.reportId === at.reportId))
    }

    /** The answers of the user that this round brings, as they stand now: one they took back since is not there. */
    decidedIn(roundId: string): (Decided & { lineId: string | null; reportId: string | null })[] {
        const { db, namespace } = this.kernel
        const rows = db.query(`SELECT c.request_id AS key, q.id FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.round_id = ? AND q.kind = 'message' AND q.sender_line_id IS NULL
            AND ((c.actor_id = 'user' AND c.request_id LIKE 'ask:%') OR (c.actor_id = 'system:lines' AND c.request_id LIKE 'answered:%')) ORDER BY q.created_at, q.rowid`).all(roundId) as { key: string; id: string }[]
        const out = new Map<string, Decided & { lineId: string | null; reportId: string | null }>()
        for (const r of rows) {
            const [kind, id] = r.key.split(':') as [string, string], d = kind === 'ask' ? this.reportAnswer(id, namespace) : this.inboxAnswer(id)
            if (d) out.set(d.askId!, d)
        }
        return [...out.values()]
    }

    private reportAnswer(id: string, namespace: string) {
        const a = this.kernel.db.query('SELECT report_id, question_key, question, choice, note, line_id FROM report_ask_answers WHERE id = ? AND namespace = ? AND withdrawn_at IS NULL').get(id, namespace) as { report_id: string; question_key: string; question: string; choice: string | null; note: string | null; line_id: string | null } | null
        return a && { ref: `answer:report:${a.report_id}:${a.question_key}`, askId: `report:${a.report_id}:${a.question_key}`, question: a.question, label: a.choice, text: [a.choice, a.note].filter(Boolean).join('。'), lineId: a.line_id, reportId: a.report_id }
    }

    private inboxAnswer(id: string) {
        const row = this.kernel.db.query("SELECT line_id, payload FROM inbox_items WHERE id = ? AND status = 'done'").get(id) as { line_id: string | null; payload: string } | null, p = row && decisionPayload(row.payload)
        if (!p?.answer || p.source.startsWith('memory:')) return null
        const o = p.options.find((x) => p.answer === x.id || p.answer!.startsWith(`${x.id}：`)), label = o ? parseOption(o.label).label : null
        return { ref: `answer:inbox:${id}`, askId: `inbox:${id}`, question: p.question, label, text: [label, o ? p.answer.slice(o.id.length + 1) : p.answer].filter(Boolean).join('。'), lineId: row!.line_id, reportId: null }
    }

    /** Goes along with a round that brings an answer, while other questions of the item are open. Empty else. */
    noteFor(roundId: string): string {
        const decided = this.decidedIn(roundId), asks = new Map(decided.flatMap((d) => this.beside({ id: d.askId, lineId: d.lineId, reportId: d.reportId })).map((a) => [a.id, a]))
        for (const d of decided) asks.delete(d.askId!)
        if (!asks.size) return ''
        return [
            ...decided.map((d) => `用户刚定了：「${cut(d.question!.split('\n')[0]!, NOTE.question)}」→「${cut(d.text, NOTE.answer)}」`),
            ...this.list([...asks.values()]),
        ].join('\n')
    }

    private list(asks: Ask[]): string[] {
        return [
            `这件事里还有题开着。逐题看：他这个决定，是不是让这一题没有必要再答了（前提没了、已经一起定了、改由他自己做）？是，就用 ask_answered 标出来：option 填 ${NEEDLESS}，quote 照抄他选的那句。标了就从他的卡上拿掉，这不等于他同意了那一题的任何选项。`,
            '只是有关系、还能单独定、换个做法还用得上，或者拿不准，就不标：漏标只多一张卡，标错会丢掉他要定的事。没有这个工具就跳过。',
            ...asks.sort((a, b) => b.createdAt - a.createdAt).slice(0, NOTE.asks).map((a) => `- ${askCode(a.id)} ${cut(a.question, NOTE.question)} ${a.options.map((o, i) => `${i + 1}=${cut(o.label, NOTE.option)}`).join('；')}`),
        ]
    }

    /** After the user's words in the dialogue settled a question: what else stands open beside it. */
    after(lineId: string, code: string): string {
        const asks = this.beside({ id: null, lineId }).filter((a) => askCode(a.id) !== code.trim())
        return asks.length ? this.list(asks).join('\n') : ''
    }

    /** Open questions of the helpers under this line, in the same item: they are over or work for it, and it knows what they asked for. */
    private below(lineId: string): Ask[] {
        const item = this.desk.itemOf(lineId)
        return item.length ? this.desk.open().filter((a) => a.lineId && a.lineId !== lineId && !this.desk.isMemoryCard(a.id) && this.desk.itemOf(a.lineId).includes(lineId)) : []
    }

    /** The employee has just asked. Older open questions, its own and those of its helpers, that this one may take the place of. Empty: none. */
    asked(caller: Actor, inboxItemId: string): string {
        const id = `inbox:${inboxItemId}`, now = this.desk.open().find((a) => a.id === id)
        if (!now || caller.kind !== 'line' || String(caller.lineId) !== now.lineId) return ''
        const old = [...this.beside({ id, lineId: now.lineId }), ...this.below(now.lineId!)].filter((a) => a.createdAt <= now.createdAt && sameThing(a, now))
        return old.length ? [
            `这件事里更早的题还开着，是你或你手下的分身问的。你刚问的如果就是其中一题换了说法（同一个动作、同一个对象，金额和范围都没变），就用 ask_answered 标那道旧题：option 填 ${AGAIN}，quote 照抄你这次问的那句。旧题会并进新题，用户只看到一道；旧题没有得到批准。旧题的范围更大、多一个对象，或者拿不准，就不标。`,
            ...old.slice(0, NOTE.asks).map((a) => `- ${askCode(a.id)} ${cut(a.question, NOTE.question)}${a.lineId === now.lineId ? '' : '（分身问的）'} ${a.options.map((o, i) => `${i + 1}=${cut(o.label, NOTE.option)}`).join('；')}`),
        ].join('\n') : ''
    }

    /** ask_answered with NEEDLESS or AGAIN. Null: it is about an option. */
    mark(caller: Actor, input: { ask: string; option: number; quote: string }): Refusal | null {
        if (input.option !== NEEDLESS && input.option !== AGAIN) return null
        const lineId = caller.kind === 'line' ? String(caller.lineId) : null
        const ask = lineId ? this.desk.open().find((a) => a.lineId && !this.desk.isMemoryCard(a.id) && askCode(a.id) === input.ask.trim()) : undefined
        if (!lineId || !ask) return refusal('not_found', `No open question ${input.ask}.`, 'It may be decided already. Leave it.')
        return input.option === AGAIN ? this.again(lineId, ask, input.quote) : this.needless(lineId, ask, input.quote)
    }

    private needless(lineId: string, ask: Ask, quoted: string): Refusal {
        const { db } = this.kernel, quote = flat(quoted).replace(/…$/, '')
        const round = db.query("SELECT id FROM line_rounds WHERE destination_line_id = ? AND status IN ('claimed','sent','running')").get(lineId) as { id: string } | null
        const by = round ? [...this.decidedIn(round.id).filter((d) => this.beside({ id: d.askId, lineId: d.lineId, reportId: d.reportId }).some((a) => a.id === ask.id)), ...this.spokenIn(round.id, lineId, ask, quoted)].filter((d) => quote.length >= 2 && flat(d.text).includes(quote)).at(-1) : undefined
        if (!by) return refusal('invalid_input', 'The quote is not in what the user just decided in this item.', 'Copy the words of their answer as they stand. If no answer of this turn makes the question needless, do not mark it.')
        // The option when the quote is of it; else the whole sentence of theirs that holds the quote.
        const label = by.label && flat(by.label).includes(quote) ? by.label : null, words = label ?? (by.text.includes(quoted.trim()) ? sentenceOf(by.text, quoted.trim()).sentence : by.text)
        const at = voids(ask, { question: by.question, label, words })
        if (!at.ok) return refusal('conflict', at.why !== 'own-word' ? 'Their words ask, set a condition, or do not say no to it; they do not settle this question.' : 'This question needs the user\'s own word: money, deleting, sending, pushing, access or production data. Their answer does not say no to this very step, and does not take it over.', 'The question stays on the card. Go on without it.')
        return this.gone(ask, { why: `因为你${by.question ? '选了' : '说了'}「${cut(label ? bare(label) : words, 60)}」，这题不用答了`, ref: by.ref, key: 'moot', probability: null })
    }

    /** Words of the user in the dialogue count too, once they decide something. Only in an item: elsewhere they may be about anything. */
    private spokenIn(roundId: string, lineId: string, ask: Ask, quoted: string): Decided[] {
        if (ask.lineId !== lineId || !this.desk.itemOf(lineId).length) return []
        return this.desk.said(roundId).map((m) => ({ ...m, text: withoutFiles(ownWords(m.text)) })).filter((m) => hasWords(m.text) && !passedOn(m.text) && m.text.length <= 300 && m.text.includes(quoted.trim())).map((m) => ({ ref: `message:${m.id}`, askId: null, question: null, label: null, text: m.text }))
    }

    private again(lineId: string, ask: Ask, quoted: string): Refusal {
        const quote = flat(quoted).replace(/…$/, ''), now = (ask.lineId === lineId ? this.beside({ id: ask.id, lineId, reportId: ask.reportId }) : this.below(lineId).some((a) => a.id === ask.id) ? this.beside({ id: null, lineId }) : []).filter((a) => a.createdAt >= ask.createdAt && quote.length >= 4 && flat(a.question).includes(quote)).sort((a, b) => b.createdAt - a.createdAt)[0]
        if (!now) return refusal('invalid_input', 'No newer open question of yours in this item holds that quote.', 'Copy the first sentence of the question you just asked.')
        if (!sameThing(ask, now)) return refusal('conflict', 'The two do not ask for the same step on the same thing: another amount, thing or reach makes two questions.', 'Both stay on the card.')
        return this.gone(ask, { why: `后来又问了一次，在那题里定：「${cut(now.question, 60)}」`, ref: `again:${now.id}`, key: 'again', probability: null }, lineId)
    }

    private gone(ask: Ask, gone: Gone, by = ask.lineId!): Refusal {
        // Asked by a helper that still works: it hears of it with its next turn (noteFor of asks.ts). Nobody is woken for it.
        if (!this.desk.close(ask, gone, by !== ask.lineId && this.desk.receiver(ask.lineId) !== by)) return refusal('conflict', 'The user opened this question again, or it is settled. It stays as it is.', 'Leave it.')
        const none = '这题没有得到批准，不要按任何选项做。'
        return refusal('conflict', `已经从用户的卡上拿掉：「${cut(ask.question, 80)}」。`, gone.key === 'again' ? `${none}等他答新的那一题${by === ask.lineId ? '' : '；分身还在等的话，答案来了由你转给他'}。` : `${none}还需要他定，就按现在的情况重新问。`)
    }
}
