/**
 * Where a line stands, in one sentence, worked out when somebody asks: nothing is stored, so nothing goes stale.
 * The newest of: what the user decided, what was handed in, the last answer. Many answers are never handed in
 *, so a delivery alone would leave them out.
 *
 * A thing may have read a web page or a mail, and its words reach other sessions through this. So every exit gives the
 * same safe line: one sentence, at most MAX characters, no links, no markup. It is news, not an instruction; the tools say so.
 */
import type { Database } from 'bun:sqlite'
import { changesOf } from '../kernel/changes'
import { toConversation } from './conversation'

export const CONCLUSION_MAX = 80
/** Before a note to 小哈 (send to=xiaoha). It is a word to a colleague, not where the line stands. */
export const XIAOHA_NOTE = '[xiaoha]'
export interface Conclusion { text: string; at: number; from: 'decision' | 'delivery' | 'answer' }

export function safeLine(text: string, max = CONCLUSION_MAX): string {
    const plain = text
        .replace(/```[\s\S]*?(?:```|$)/g, ' ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\b(?:https?:\/\/|www\.)\S+/gi, '')
        .replace(/<[^>\n]{1,200}>/g, ' ')
    const lines = plain.split('\n').map((l) => l.replace(/^\s*(?:#{1,6}|[-*+>]|\d+[.)、])\s*/, '').replace(/[*_`~|]/g, '').replace(/\s+/g, ' ').trim()).filter((l) => /[\p{L}\p{N}]/u.test(l))
    // 「三种常见的树：」 alone says nothing: the first lines under it belong to it.
    const line = /[：:]$/.test(lines[0] ?? '') ? `${lines[0]}${lines.slice(1, 5).map((l) => l.replace(/[。；;，,\s]+$/, '')).join('、')}` : lines[0] ?? ''
    const first = /^.{6,}?[。！？!?；;](?=.|$)/u.exec(line)?.[0] ?? line
    const said = first.replace(/[：:，,；;。\s]+$/, '')
    return said.length > max ? `${said.slice(0, max - 1)}…` : said
}

export const headOf = (question: string) => { const line = question.trim().split('\n')[0]!; return /^.{3,}?[？?]/.exec(line)?.[0] ?? line }
export const bareLabel = (label: string) => label.replace(/\s*[（(](?:推荐|[^（()）]*代价)[^）)]*[）)]\s*$/, '').trim()

export interface Decided { question: string; choice: string; at: number }
const inboxDecided = (rows: ConclusionSource['decided']) => rows.flatMap((r): Decided[] => {
    const p = JSON.parse(r.payload) as { question: string; options?: { id: string; label: string }[]; answer?: string }
    if (!p.answer) return []
    const option = p.options?.find((o) => p.answer === o.id || p.answer!.startsWith(`${o.id}：`))
    return [{ question: headOf(p.question), choice: option ? bareLabel(option.label) + p.answer.slice(option.id.length) : p.answer, at: r.at }]
})
const reportDecided = (rows: ConclusionSource['answers']) => rows.map((r): Decided => ({ question: headOf(r.question), choice: [r.choice && bareLabel(r.choice), r.note].filter(Boolean).join('。'), at: r.at }))
const newest = (all: Decided[], limit: number) => all.sort((a, b) => b.at - a.at).slice(0, limit)
const decisionRows = (db: Database, lineId: string, limit: number): Pick<ConclusionSource, 'decided' | 'answers'> => ({
    decided: db.query(`SELECT payload, updated_at AS at FROM inbox_items WHERE line_id = ? AND kind = 'decision' AND status = 'done' ORDER BY updated_at DESC, rowid LIMIT ?`).all(lineId, limit) as ConclusionSource['decided'],
    answers: db.query(`SELECT question, choice, note, answered_at AS at FROM report_ask_answers WHERE line_id = ? AND withdrawn_at IS NULL ORDER BY answered_at DESC, rowid LIMIT ?`).all(lineId, limit) as ConclusionSource['answers'],
})

/** What the user decided on this line, newest first: questions of the inbox and of its reports. */
export function decisionsOf(db: Database, lineId: string, limit = 5): Decided[] {
    const rows = decisionRows(db, lineId, limit)
    return newest([...inboxDecided(rows.decided), ...reportDecided(rows.answers)], limit)
}

/** A bare v2 database in tests has no messages. */
export const hasMessages = (db: Database) => !!db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'`).get()

/** The last words of one round. */
export function answerOf(db: Database, lineId: string, round: { sid: string; since: number; until: number }): { text: string; at: number; since: number } | null {
    if (!hasMessages(db)) return null
    // The last rows of a round can come in just after its end. Up to the start of the next one: that spoke 4 s after the end of
    // this one, and its words were taken for the answer to an ask.
    const next = db.query<{ at: number }, [string, string, number, number]>(`SELECT COALESCE(acked_at, sent_at, created_at) AS at FROM line_rounds WHERE destination_line_id = ? AND session_id = ? AND created_at >= ? AND created_at > ? ORDER BY created_at LIMIT 1`).get(lineId, round.sid, round.until, round.since)
    const until = Math.min(round.until + 5_000, next ? Math.max(next.at - 1, round.until) : Infinity)
    // An answer ends with rows without words (tool calls, the ready mark): look back over some of them.
    const rows = db.query(`SELECT id, session_id, content, created_at FROM messages WHERE session_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 40`).all(round.sid, round.since, until) as { id: string; session_id: string; content: string; created_at: number }[]
    for (const r of rows) {
        const m = toConversation(lineId, r)
        if (m.role === 'agent' && !m.failed && m.text.trim()) return { text: m.text, at: m.createdAt, since: round.since }
    }
    return null
}

/** What a conclusion is made from: the newest rows of a line. round: the last one that ended with an answer. */
export interface ConclusionSource {
    decided: { payload: string; at: number }[]
    answers: { question: string; choice: string | null; note: string | null; at: number }[]
    given: { text: string; at: number } | null
    round: { id: string; sid: string; since: number; until: number } | null
}

const SETTLED_MS = 60_000

/** The answer of a round as one line. Kept for the ones that ended a while ago: the last rows of a round can come in just after it. */
function answerLine(db: Database, lineId: string, round: NonNullable<ConclusionSource['round']>, now: number): { text: string; at: number } | null {
    const kept = changesOf(db).memory<{ text: string; at: number } | null>('answers', 'messages', 5000), had = kept.get(round.id)
    if (had !== undefined) return had
    const said = answerOf(db, lineId, round), line = said && { text: safeLine(said.text), at: said.at }
    if (now - round.until > SETTLED_MS) kept.set(round.id, line)
    return line
}

export function conclusionFrom(db: Database, lineId: string, src: ConclusionSource, now: number): Conclusion | null {
    const decided = newest([...inboxDecided(src.decided.slice(0, 1)), ...reportDecided(src.answers.slice(0, 1))], 1)[0], { given, round } = src
    // Handed in during that answer: the words after it are only 「交好了」.
    const said = round && !(given && given.at >= round.since) ? answerLine(db, lineId, round, now) : null
    const all: Conclusion[] = [
        ...(decided ? [{ text: safeLine(`用户选了「${decided.choice.replace(/[。\s]+$/, '')}」，问的是${decided.question.replace(/[？?\s]+$/, '')}`), at: decided.at, from: 'decision' as const }] : []),
        ...(given ? [{ text: safeLine(given.text), at: given.at, from: 'delivery' as const }] : []),
        ...(said ? [{ text: said.text, at: said.at, from: 'answer' as const }] : []),
    ]
    // 「好」 is no news while there is something else to say.
    const told = all.filter((c) => c.text).sort((a, b) => b.at - a.at)
    return told.find((c) => c.from !== 'answer' || c.text.length >= 4) ?? told[0] ?? null
}

/** Of one line. A list reads the rows for all its items at once (facts.ts). */
export function conclusionOf(db: Database, lineId: string, now = Date.now()): Conclusion | null {
    const given = db.query('SELECT text, created_at AS at FROM deliveries WHERE line_id = ? AND substr(text, 1, ?) <> ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(lineId, XIAOHA_NOTE.length, XIAOHA_NOTE) as ConclusionSource['given']
    const round = db.query(`SELECT id, session_id AS sid, created_at AS since, finished_at AS until FROM line_rounds WHERE destination_line_id = ? AND status = 'completed' ORDER BY finished_at DESC, rowid DESC LIMIT 1`).get(lineId) as ConclusionSource['round']
    return conclusionFrom(db, lineId, { ...decisionRows(db, lineId, 1), given, round }, now)
}
