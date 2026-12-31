/**
 * The user answered in the dialogue, and the card is still open. The employee who gets the words says which question and option
 * they mean (ask_answered). Matemind checks that against the message itself, and looks at the words on its own (settles.ts). Both agree: the card
 * is answered with that option as if the user had pressed it. In doubt it stays, with their words on it
 * and the option picked beforehand; they are not asked to press. No judge is called.
 *
 * What their words did not settle is said while they are there: the employee ends its reply with one line that names the question and the words
 * that would settle it. Often the user is talking in the item while a question hangs.
 *
 * The other order: they had said it in this item before the question came. The card is made as always; its employee gets their
 * words back with it and marks the one that answers it (asked, earlier). No judge is called. A mark on words from before never closes anything.
 */
import { actorKey, type Actor, type Ask, type Refusal } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { payloadHash } from '../kernel/ids'
import { ownWords } from '../kernel/ownWords'
import { decisionPayload } from '../inbox/store'
import { beganWith } from '../lines/decided'
import { TAKEN_BACK } from '../lines/scheduler'
import { parseAskId } from './asks'
import { rewordedOnly } from './older'
import { needsOwnWord, settles, type Settles } from './settles'
import { refusal } from './util'
import { GO_AHEAD, changesMind, hasWords, passedOn, pickedOnPage, sentenceOf, sharedTerms, unsure, withoutFiles } from './words'

/** At most this many questions go with the words, and each is cut: the note goes with every message of the user while they are open. */
const NOTE = { asks: 4, question: 60, option: 24 } as const
/** An option longer than this is not something to say back: then the card is the way. */
const SAY_BACK = 30
/** Why words did not settle it, for the employee. */
const NOT_SETTLED: Record<string, string> = { unsure: '他在问、带了条件，或者说得不肯定', changed: '他后来又说了别的', other: '他的话没有点名这个选项', which: '还有别的题也对得上这句话' }
/** The user's words from before a question, as its employee gets them back. */
const EARLIER = { words: 6, chars: 300, option: 40 } as const
/** ask_guesses.why of a mark on words from before the question. */
const BEFORE = 'before'
/** Marks whose words do not say it for certain: they count for nothing, also not when the thing is handed in as done. */
const DOUBT = new Set<string | null>([BEFORE, 'unsure', 'changed'])
/** The user's own words. Not what the desk sends for them: an answer (ask:<id>) and a take-back (an outbox row). */
const WROTE = `q.sender_line_id IS NULL AND c.actor_id = 'user' AND c.request_id NOT LIKE 'ask:%' AND c.request_id NOT GLOB 'ob_*' AND q.error IS NOT '${TAKEN_BACK}'`
const OWN = `q.kind = 'message' AND ${WROTE}`
/** With the words the user began the item with. */
const OWN_FROM_START = `(q.kind = 'message' OR (q.kind = 'trigger' AND c.request_id LIKE 'open:%')) AND ${WROTE}`

type Guess = { ask_id: string; queue_id: string; question: string; option_id: string; option_label: string; quote: string; said_at: number; would: 'close' | 'keep'; why: string | null }
export type Shadow = { askId: string; question: string; quote: string; option: string; at: number; would: 'close' | 'keep'; why: string | null; /** What the user did with the card. null = still open. */ chose: string | null; /** null: still open, or closed without an answer. */ right: boolean | null }

const cut = (text: string, max: number) => { const t = text.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t }
/** This option of the question, in the words of now, is the one of the guess. */
const same = (question: string, label: string, g: Guess) => rewordedOnly({ question, options: [label] }, { question: g.question, choice: g.option_label, closed: false })
/** No step in it that needs the user's own word (settles.ts). */
const lockFree = (a: Ask) => !a.lock && !needsOwnWord(a)
/** Short, and the same for as long as the question stands: its employee copies it. */
export const askCode = (askId: string) => payloadHash(askId).slice(0, 6)

export class Guesses {
    /** open: the questions on the list. A memory card is no question of an item. */
    /** there: the question still stands in these words. Its id is a hash of them, so a remark in brackets makes another one (older.ts rewordedOnly). */
    /** answer: writes the option down as the answer of the user, given in this message. True: its employee is the one who has the words already. */
    constructor(private readonly kernel: V2Kernel, private readonly open: () => Ask[], private readonly there: (askId: string) => boolean, private readonly answer: (ask: Ask, optionId: string, from: { queueId: string; sentence: string; lineId: string }) => 'here' | 'sent' | null = () => null) {}

    /** The line itself and what is above it, up to its item. An employee's own dialogue is no item: there the user talks about everything. */
    itemOf(lineId: string): string[] {
        const out: string[] = [], up = this.kernel.db.query('SELECT kind, parent_id AS up FROM work_lines WHERE id = ?')
        for (let id: string | null = lineId; id && !out.includes(id); ) {
            const l = up.get(id) as { kind: string; up: string | null } | null
            if (!l || l.kind === 'main' || l.kind === 'key') break
            out.push(id)
            id = l.up
        }
        return out
    }

    /** They wrote in this item, or in this dialogue of an employee, since then. */
    spokeSince(lineId: string, since: number): boolean {
        return this.kernel.db.query(`SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id IN (SELECT value FROM json_each(?)) AND q.created_at >= ? AND ${OWN_FROM_START} LIMIT 1`).get(JSON.stringify([...new Set([lineId, ...this.itemOf(lineId)])]), since) !== null
    }

    /** What the user can answer in this line: questions of it and of those under it that were there before the words. */
    private answerable(lineId: string, saidAt: number): Ask[] {
        return this.open().filter((a) => a.lineId && a.options.length > 0 && a.createdAt <= saidAt && this.itemOf(a.lineId).includes(lineId))
    }

    /** Not words from a session that was let go (released.ts): they came now, but were said before, maybe before the question was there. They answer no card. */
    said(roundId: string): { id: string; text: string; at: number }[] {
        return (this.kernel.db.query(`SELECT q.id, q.text, q.created_at AS at FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.round_id = ? AND ${OWN} AND c.request_id NOT LIKE 'released:%' ORDER BY q.created_at, q.rowid`).all(roundId) as { id: string; text: string; at: number }[]).map((m) => ({ ...m, text: ownWords(m.text) }))
    }

    /** Goes along with a round that carries words of the user, while questions are open. Empty else. */
    noteFor(lineId: string, roundId: string): string {
        const last = this.said(roundId).at(-1), asks = last ? this.answerable(lineId, last.at) : []
        if (!asks.length) return ''
        return [
            '用户还有题没定。他的话明确答了哪一题，就用 ask_answered 标出来，quote 照抄他那句。话说得明确，系统就按他说的定，他不用再点；你照着接着做。没答、带条件、只是在问，或分不清是哪题，就不标。没有这个工具就跳过。',
            '他明确说不做了、或者他自己做，让哪一题没有必要再答，就标那一题，option 填 99：题会收起来，不等于他同意了什么。',
            '他这句没有把题定下来，就在这次回复的最后单独写一行：「还等你定：题目。回「选项」就行」。只带一道，挑和他这句最相关的；写着「在卡上点」的，请他在卡上点。上次回复带过同一道、他没理，就不再带。',
            ...this.nearest(asks, last!.text).map((a) => `- ${askCode(a.id)} ${cut(a.question, NOTE.question)} ${a.options.map((o, i) => `${i + 1}=${cut(o.label, NOTE.option)}`).join('；')}${a.options.some((_, i) => this.sayBack(a, i)) ? '' : '（在卡上点）'}`),
        ].join('\n')
    }

    /** With more open than fit: those the words are about, then the newest. Else the one they came closest to can be cut off. */
    private nearest(asks: Ask[], words: string): Ask[] {
        const near = new Map(asks.map((a) => [a, sharedTerms(withoutFiles(words), [a.question, ...a.options.map((o) => o.label)].join('\n'))]))
        return asks.length <= NOTE.asks ? asks : [...asks].sort((a, b) => near.get(b)! - near.get(a)! || b.createdAt - a.createdAt).slice(0, NOTE.asks)
    }

    /** The words that would settle this question when the user says them back: the option as it stands. Null: only a press does. */
    private sayBack(ask: Ask, option: number): string | null {
        const label = ask.options[option]!.label.replace(/\s*[(（][\s\S]*$/, '').trim()
        return label && label.length <= SAY_BACK && settles(ask, option, { sentence: label, rest: '', later: [] }, this.beside(ask, ask.createdAt)).ok ? label : null
    }

    /** The other open questions of the item that stood there at that time. */
    private beside(ask: Ask, at: number): Ask[] {
        const item = this.itemOf(ask.lineId!)
        return this.open().filter((a) => a.id !== ask.id && a.createdAt <= at && a.lineId && this.itemOf(a.lineId).some((id) => item.includes(id)))
    }

    /**
     * What the user wrote in the item of this question, newest first: before it was asked, or since. A bare link says nothing, and what
     * somebody passed on is not theirs. The words an item began with are mostly the task: only when they let something
     * go ahead and share something with the question.
     */
    private spoken(a: Pick<Ask, 'lineId' | 'createdAt' | 'question' | 'options'>, when: 'before' | 'since', max = 50): { id: string; text: string; at: number }[] {
        const item = a.lineId ? this.itemOf(a.lineId) : [], early = when === 'before'
        if (!item.length) return []
        const rows = this.kernel.db.query(`SELECT q.id, q.text, q.created_at AS at, q.kind, q.destination_line_id AS line FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id IN (SELECT value FROM json_each(?)) AND q.created_at ${early ? '<=' : '>'} ? AND ${early ? `q.status NOT IN ('canceled','returned','failed') AND ${OWN_FROM_START}` : OWN} ORDER BY q.created_at DESC, q.rowid DESC LIMIT ?`)
            .all(JSON.stringify(item), a.createdAt, max < 50 ? 20 : 50) as { id: string; text: string; at: number; kind: string; line: string }[]
        const about = [a.question, ...a.options.map((o) => o.label)].join('\n')
        return rows.map((m) => ({ ...m, text: ownWords(m.text) })).map((m) => (m.kind === 'trigger' ? { ...m, text: beganWith(this.kernel.db, m.line, m.text) } : m)).filter((m) => !passedOn(m.text) && hasWords(m.text) && (m.kind !== 'trigger' || (GO_AHEAD.test(m.text) && sharedTerms(m.text, about) > 0))).slice(0, max).map(({ id, text, at }) => ({ id, text, at }))
    }

    /** They settled something in this item after that: a card, a question of a report, or a take-back. Then their words are not the last thing they said. */
    private settledSince(a: Ask, at: number): boolean {
        return this.kernel.db.query(`SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id IN (SELECT value FROM json_each(?)) AND q.created_at > ? AND q.kind = 'message' AND q.sender_line_id IS NULL
            AND ((c.actor_id = 'user' AND (c.request_id LIKE 'ask:%' OR c.request_id GLOB 'ob_*')) OR (c.actor_id = 'system:lines' AND c.request_id LIKE 'answered:%')) LIMIT 1`).get(JSON.stringify(this.itemOf(a.lineId!)), at) !== null
    }

    /** The answer to ask_user when the user had said something in this item before. The card stands already. Null: they had not. */
    asked(caller: Actor, inboxItemId: string): Refusal | null {
        const id = `inbox:${inboxItemId}`, a = this.open().find((x) => x.id === id), said = a?.options.length ? this.spoken(a, 'before', EARLIER.words).reverse() : []
        if (!a || !said.length || caller.kind !== 'line' || String(caller.lineId) !== a.lineId) return null
        return refusal('conflict', ['题已经发给用户了，在等他定，不要再问一遍。他在这件事里说过（旧的在前）：', ...said.map((m) => `- 「${cut(withoutFiles(m.text), EARLIER.chars)}」`)].join('\n'), [
            `他的话如果已经明确答了这一题，就用 ask_answered 标出来：ask=${askCode(id)}，quote 照抄他的一句原话，option 是 ${a.options.map((o, i) => `${i + 1}=${cut(o.label, EARLIER.option)}`).join('；')}。卡上会带着这句话并预选，他点一下才算定。`,
            '说的是更早的一步或别的东西，带条件，只是在问，对不上某一个选项，题里写了他说话时还不知道的新情况（代价、风险、变化），或者拿不准，就不标：标错比不标更糟。几句不一致，只看最近的一句。没有这个工具就跳过。',
            '然后接着做不用等这题的部分；没有就结束这一轮。',
        ].join('\n'))
    }

    /** ask_answered on a question of ask_user with words from before it. Null: it is not about that. */
    private earlier(caller: Actor, lineId: string, input: { ask: string; option: number; quote: string }): ReturnType<Guesses['mark']> | null {
        const a = this.open().find((x) => x.lineId === lineId && x.id.startsWith('inbox:') && askCode(x.id) === input.ask.trim()), quote = input.quote.trim()
        const from = a && quote.length >= 2 ? this.spoken(a, 'before').find((m) => m.text.includes(quote)) : undefined
        // They wrote more since: only that can answer it now.
        if (!a || !from || this.spoken(a, 'since', 1).length) return null
        const option = a.options[input.option - 1]
        if (!option) return refusal('invalid_input', `Question ${input.ask} has ${a.options.length} options.`, 'Use the number of one of them.')
        // The whole sentence is what counts and what the card shows: 「上线」 may be cut out of 「先不要上线」.
        const { sentence, rest } = sentenceOf(from.text, quote), before = this.spoken(a, 'before'), later = before.slice(0, before.findIndex((m) => m.id === from.id))
        if (sentence.length > 200 || unsure(sentence) || changesMind(rest) || later.some((m) => changesMind(m.text)) || this.settledSince(a, from.at))
            return refusal('conflict', 'These words do not settle the question for certain: they ask, set a condition, or the user said or decided something after them.', 'Leave it unmarked. The card is with the user.')
        this.keep(a, from, option, sentence, 'keep', BEFORE, caller, lineId)
        return { ok: true, question: a.question, option: option.label }
    }

    private keep(ask: Ask, from: { id: string; at: number }, option: Ask['options'][number], quote: string, would: 'close' | 'keep', why: string | null, caller: Actor, lineId: string): void {
        const { db, namespace, clock } = this.kernel
        db.query(`INSERT INTO ask_guesses (namespace, ask_id, queue_id, line_id, question, option_id, option_label, quote, said_at, made_at, would, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (namespace, ask_id, queue_id) DO UPDATE SET option_id = excluded.option_id, option_label = excluded.option_label, quote = excluded.quote, made_at = excluded.made_at, would = excluded.would, why = excluded.why`)
            .run(namespace, ask.id, from.id, lineId, ask.question.slice(0, 500), option.id, option.label, quote, from.at, clock.now(), would, why)
        this.kernel.events.append({ type: 'ask_marked', lineId: null, data: { askId: ask.id }, actor: actorKey(caller) })
    }

    /** ask_answered. What the employee says is checked against the message, the options and the list; only then it is kept. */
    mark(caller: Actor, input: { ask: string; option: number; quote: string }): { ok: true; question: string; option: string } | Refusal {
        const { db } = this.kernel, lineId = caller.kind === 'line' ? String(caller.lineId) : null
        const before = lineId ? this.earlier(caller, lineId, input) : null
        if (before) return before
        const round = lineId && (db.query("SELECT id FROM line_rounds WHERE destination_line_id = ? AND status IN ('claimed','sent','running')").get(lineId) as { id: string } | null)
        const said = round ? this.said(round.id) : []
        if (!lineId || !said.length) return refusal('invalid_transition', 'This turn carries no words of the user.', 'Mark an answer only in the turn that brought it.')
        const quote = input.quote.trim(), from = quote.length >= 2 ? [...said].reverse().find((m) => m.text.includes(quote)) : undefined
        if (!from) return refusal('invalid_input', 'The quote is not in what the user just wrote.', 'Copy at least two characters of their message as they are. If no words of it answer the question, do not mark it.')
        const ask = this.answerable(lineId, from.at).find((a) => askCode(a.id) === input.ask.trim())
        if (!ask) return refusal('not_found', `No open question ${input.ask} for these words.`, 'It may be decided already. Leave it.')
        const option = ask.options[input.option - 1]
        if (!option) return refusal('invalid_input', `Question ${input.ask} has ${ask.options.length} options.`, 'Use the number of one of them.')
        const page = lockFree(ask) ? pickedOnPage(from.text, ask.question, ask.options.map((o) => o.label)) : null
        const { sentence, rest } = page ? { sentence: page.line, rest: '' } : sentenceOf(from.text, quote), at = page && page.option !== input.option - 1 ? { ok: false as const, why: 'other' as const } : this.settles(ask, input.option - 1, from, sentence, rest, quote, !!page)
        this.keep(ask, from, option, at.ok ? sentence : quote, at.ok ? 'close' : 'keep', at.ok ? null : at.why, caller, lineId)
        const went = at.ok ? this.answer(ask, option.id, { queueId: from.id, sentence, lineId }) : null
        // Neither is the plain answer: the CLI of today writes 「the question stays open until the user presses it」 under that one, and nothing of what to say.
        if (!went) return this.stays(ask, input.option - 1, at.ok ? null : at.why)
        return refusal('conflict', `已经定了，不用再标：「${cut(ask.question, 80)}」按用户的话「${cut(sentence, 80)}」选了「${cut(option.label, 80)}」，和他点了卡一样。`,
            `在这次回复里写一句：「按你这句定了：${cut(option.label, 40)}，可撤回」。${went === 'here' ? '不会再发一条决定给你。照这个接着做；做过的不用重做。' : '系统已经把这个决定发给提问的那边，由它接着做。'}`)
    }

    /** Their words are on the card and the option is picked beforehand; it is theirs to decide still. why null: they took an answer back before, or it was settled meanwhile. */
    private stays(ask: Ask, option: number, why: string | null): Refusal {
        const label = cut(ask.options[option]!.label, 80), say = why ? this.sayBack(ask, option) : null
        const reason = why?.startsWith('lock:') ? '花钱、删除、对外、推送、权限和生产数据，要他点名做什么' : NOT_SETTLED[why ?? ''] ?? '这题他撤回过，只能由他点'
        return refusal('conflict', `记下了，不用再标。「${cut(ask.question, 80)}」还没定，卡上替他预选了「${label}」：${reason}。`,
            `不要当成他同意了。在这次回复的最后单独写一行：「还等你定：${cut(ask.question, 60)} ${say ? `回「${say}」就行，或者在卡上点` : '请在卡上点'}」。`)
    }

    /** What the words say on their own, with all the user wrote in the item since and the other questions they could mean. */
    private settles(ask: Ask, option: number, from: { id: string; text: string; at: number }, sentence: string, rest: string, quote: string, onPage: boolean): Settles {
        // Also words that still wait for the next turn: the last thing they said counts.
        const later = this.spoken({ ...ask, createdAt: from.at - 1 }, 'since').filter((m) => m.id !== from.id && m.at >= from.at).map((m) => withoutFiles(m.text))
        // Not their own words, or maybe not: passed on, quoted from a report, or a long text that may be pasted.
        const text = withoutFiles(from.text)
        if (passedOn(text) || /引用|^\s*>/.test(sentence) || (text.length > 300 && needsOwnWord(ask))) return { ok: false, why: 'unsure' }
        if (this.settledSince(ask, from.at)) return { ok: false, why: 'changed' }
        // They pressed this option for this question. Only what they wrote since could change it.
        if (onPage) return later.some(changesMind) ? { ok: false, why: 'changed' } : { ok: true }
        return settles(ask, option, { sentence, rest: withoutFiles(rest), later, quote }, this.beside(ask, from.at))
    }

    /** Adds to each question whether the user spoke in its item since, and what was read in it. */
    decorate(asks: Ask[]): Ask[] {
        const { db, namespace } = this.kernel
        const guessed = db.query('SELECT * FROM ask_guesses WHERE namespace = ? AND ask_id = ? ORDER BY said_at DESC, made_at DESC LIMIT 1')
        return asks.map((a) => {
            const last = this.spoken(a, 'since', 1)[0], marked = guessed.get(namespace, a.id) as Guess | null, early = marked?.why === BEFORE
            // Said before the question: on the card from the start. Once they write more, that may be another answer, and nothing is picked.
            if (!last) {
                const o = early && this.spoken(a, 'before').some((m) => m.id === marked!.queue_id) ? a.options.find((x) => x.id === marked!.option_id) : undefined
                return o ? { ...a, guess: { optionId: o.id, quote: marked!.quote, at: marked!.said_at } } : a
            }
            // Its employee may have changed the options since: then there is nothing to pick beforehand.
            const own = early ? null : marked, g = own ?? this.before(a), option = own ? a.options.find((o) => o.id === own.option_id) : g && a.options.find((o) => same(a.question, o.label, g))
            // words: what they wrote last, for 可能已处理. Not in the contract; an older page does not read it.
            return { ...a, replied: { at: last.at, words: cut(withoutFiles(last.text), 80) } as { at: number }, ...(g && option ? { guess: { optionId: option.id, quote: g.quote, at: g.said_at } } : {}) }
        })
    }

    /** What was read for this question while its report had other words for it. */
    private before(a: Ask): Guess | null {
        const ref = parseAskId(a.id)
        if (ref?.from !== 'report') return null
        const rows = this.kernel.db.query('SELECT * FROM ask_guesses WHERE namespace = ? AND substr(ask_id, 1, ?) = ? ORDER BY said_at DESC, made_at DESC').all(this.kernel.namespace, `report:${ref.reportId}:`.length, `report:${ref.reportId}:`) as Guess[]
        return rows.find((g) => rewordedOnly({ question: a.question, options: [] }, { question: g.question, choice: null, closed: true }) && !this.there(g.ask_id)) ?? null
    }

    /** Open questions of the item of this line. */
    inItem(lineId: string): Ask[] {
        const item = this.itemOf(lineId)
        return this.open().filter((a) => a.lineId && this.itemOf(a.lineId).some((id) => item.includes(id)))
    }

    /**
     * Open questions of the item of this line that the user answered in the dialogue: the newest mark of each, checked against the message
     * when it was made. Not when the user wrote in the item once more after that: it may have changed.
     */
    saidIn(lineId: string): { ask: Ask; queueId: string; quote: string; option: string }[] {
        const { db, namespace } = this.kernel
        const guessed = db.query('SELECT * FROM ask_guesses WHERE namespace = ? AND ask_id = ? ORDER BY said_at DESC, made_at DESC LIMIT 1')
        const later = db.query(`SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id IN (SELECT value FROM json_each(?)) AND q.created_at > ? AND q.id <> ? AND ${OWN} LIMIT 1`)
        return this.inItem(lineId).flatMap((ask) => {
            const g = (guessed.get(namespace, ask.id) as Guess | null) ?? this.before(ask), option = g && (ask.options.find((o) => o.id === g.option_id) ?? ask.options.find((o) => same(ask.question, o.label, g)))
            // Words from before the question put nothing away, and no words in doubt.
            return g && option && !DOUBT.has(g.why) && !later.get(JSON.stringify(this.itemOf(ask.lineId!)), g.said_at, g.queue_id) ? [{ ask, queueId: g.queue_id, quote: g.quote, option: option.label }] : []
        })
    }

    /** Every guess with what the user chose in the end, newest first. Read from where answers stand, so a take-back counts as open again. */
    shadow(): Shadow[] {
        const { db, namespace } = this.kernel
        return (db.query('SELECT * FROM ask_guesses WHERE namespace = ? ORDER BY said_at DESC').all(namespace) as Guess[]).map((g): Shadow => {
            const { chose, right } = this.chosen(g)
            return { askId: g.ask_id, question: g.question, quote: g.quote, option: g.option_label, at: g.said_at, would: g.would, why: g.why, chose, right }
        })
    }

    private chosen(g: Guess): { chose: string | null; right: boolean | null } {
        const { db, namespace } = this.kernel, ref = parseAskId(g.ask_id)
        const isClosed = (id: string) => db.query('SELECT 1 FROM ask_marks WHERE namespace = ? AND ask_id = ? AND closed_at IS NOT NULL').get(namespace, id) !== null
        if (isClosed(g.ask_id)) return { chose: '不用定了', right: null }
        if (ref?.from === 'report') {
            const a = db.query('SELECT choice, note FROM report_ask_answers WHERE namespace = ? AND report_id = ? AND question_key = ? AND withdrawn_at IS NULL').get(namespace, ref.reportId, ref.key) as { choice: string | null; note: string | null } | null
            if (a) return { chose: a.choice ?? a.note, right: a.choice === g.option_label }
            if (this.there(g.ask_id)) return { chose: null, right: null }
            // The report has other words for it since: the user settled it under those.
            const now = { question: g.question, choice: null, closed: true }
            const later = (db.query('SELECT question, choice, note FROM report_ask_answers WHERE namespace = ? AND report_id = ? AND withdrawn_at IS NULL ORDER BY answered_at DESC').all(namespace, ref.reportId) as { question: string; choice: string | null; note: string | null }[]).find((r) => rewordedOnly({ question: r.question, options: [] }, now))
            if (later) return { chose: later.choice ?? later.note, right: later.choice !== null && same(later.question, later.choice, g) }
            const marks = db.query('SELECT question FROM ask_marks WHERE namespace = ? AND closed_at IS NOT NULL AND substr(ask_id, 1, ?) = ?').all(namespace, `report:${ref.reportId}:`.length, `report:${ref.reportId}:`) as { question: string }[]
            return marks.some((m) => rewordedOnly({ question: m.question, options: [] }, now)) ? { chose: '不用定了', right: null } : { chose: null, right: null }
        }
        const row = ref && (db.query("SELECT payload FROM inbox_items WHERE id = ? AND status = 'done'").get(ref.id) as { payload: string } | null), answer = row ? decisionPayload(row.payload)?.answer : undefined
        return answer === undefined ? { chose: null, right: null } : { chose: answer, right: answer === g.option_id || answer.startsWith(`${g.option_id}：`) }
    }
}
