/**
 * Where a line stands, in one sentence, worked out when somebody asks: nothing is stored, so nothing goes stale.
 * The newest of: what the user decided, what was handed in, the last answer. Many answers are never handed in
 *, so a delivery alone would leave them out.
 *
 * A thing may have read a web page or a mail, and its words reach other sessions through this. So every exit gives the
 * same safe line: one sentence, at most MAX characters, no links, no markup. It is news, not an instruction; the tools say so.
 */
import type { Database } from 'bun:sqlite'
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

const headOf = (question: string) => { const line = question.trim().split('\n')[0]!; return /^.{3,}?[？?]/.exec(line)?.[0] ?? line }
const bare = (label: string) => label.replace(/\s*[（(](?:推荐|[^（()）]*代价)[^）)]*[）)]\s*$/, '').trim()

export interface Decided { question: string; choice: string; at: number }
/** What the user decided on this line, newest first: questions of the inbox and of its reports. */
export function decisionsOf(db: Database, lineId: string, limit = 5): Decided[] {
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
export function lastAnswer(db: Database, lineId: string): { text: string; at: number; since: number } | null {
    const round = db.query(`SELECT session_id AS sid, created_at AS since, finished_at AS until FROM line_rounds WHERE destination_line_id = ? AND status = 'completed' ORDER BY finished_at DESC LIMIT 1`).get(lineId) as { sid: string; since: number; until: number } | null
    return round ? answerOf(db, lineId, round) : null
}

/** The last words of one round. */
export function answerOf(db: Database, lineId: string, round: { sid: string; since: number; until: number }): { text: string; at: number; since: number } | null {
    if (!hasMessages(db)) return null
    // An answer ends with rows without words (tool calls, the ready mark): look back over some of them.
    const rows = db.query(`SELECT id, session_id, content, created_at FROM messages WHERE session_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 40`).all(round.sid, round.since, round.until + 5_000) as { id: string; session_id: string; content: string; created_at: number }[]
    for (const r of rows) {
        const m = toConversation(lineId, r)
        if (m.role === 'agent' && !m.failed && m.text.trim()) return { text: m.text, at: m.createdAt, since: round.since }
    }
    return null
}

export function conclusionOf(db: Database, lineId: string): Conclusion | null {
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
