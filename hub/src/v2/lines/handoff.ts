/**
 * Handoff context for a line that gets a new session (revive, retry after session_gone, a spawn after an
 * earlier binding). The new session starts empty; this text goes with its first injection (after the
 * memory status pack) so it knows what the line was doing.
 *
 * Sections: the brief; the latest delivery; the last rounds of the previous session (at most
 * HANDOFF_MAX_TURNS messages and HANDOFF_MAX_CHARS characters, newest kept, with a pointer to the
 * original session for the rest); open asks this line sent; open decisions waiting for the user.
 * Reads line tables, and read-only the v1 messages table and the inbox (same as the conversation route).
 */
import { wordsOf } from './agentMessage'
import { decisionsOf } from './conclusion'
import { saidSince } from './decided'
import { assignedTo } from '../plan/assigned'
import type { PlanEmployee } from '../plan/route'
import type { Database } from 'bun:sqlite'

/** The head of the words a new owner gets first (scheduler.tellNewOwnerInTx). */
export const HANDED_MARK = '[Matemind 换人]'
/** When this item last moved from one employee to another after it was begun; with `from`: when that one last gave it away. Null: never. */
export const handedAt = (db: Database, lineId: string, from = '') =>
    db.query<{ at: number | null }, [string, string]>(`SELECT MAX(created_at) AS at FROM line_queue WHERE destination_line_id = ? AND kind = 'notice' AND text LIKE ? || '%'`).get(lineId, `${HANDED_MARK} employee/${from ? `${from} -> ` : ''}`)!.at
/** After the last move the user named this employee, on a card or in plain words in the dialogue (plan/assigned.ts): then it may move once more. */
export function userNamed(db: Database, lineId: string, employeeId: string): boolean {
    const at = handedAt(db, lineId) ?? 0, people = db.query<{ id: string; name: string; position: PlanEmployee['position'] | null }, [string]>("SELECT e.id, e.name, r.position FROM employees e LEFT JOIN employee_roles r ON r.employee_id = e.id WHERE e.status = 'active' OR e.id = ?").all(employeeId)
    const name = people.find((e) => e.id === employeeId)?.name
    if (name && decisionsOf(db, lineId, 10).some((d) => d.at > at && d.choice.includes(name))) return true
    const staff = people.map((e): PlanEmployee => ({ id: e.id, name: e.name, position: e.position ?? 'staff', role: null, domains: [], recent: [] }))
    // The newest message that says whose it is counts: 「给 A 做」, then 「算了，不用换」.
    for (const text of saidSince(db, lineId, at)) { const to = assignedTo(text, staff); if (to) return to === employeeId }
    return false
}
/** The new owner was not there, so it gets more than a session that only starts anew. */
export const HANDED_LIMITS = { maxTurns: 40, maxChars: 12_000, look: 500 }

export const HANDOFF_MAX_TURNS = 10
export const HANDOFF_MAX_CHARS = 4000

export interface Handoff {
    text: string
    previousSessionId: string
    turns: number
    truncated: boolean
}

interface MessageRow {
    content: string
}

function messageText(content: string): { role: string; text: string } | null {
    try {
        const c = JSON.parse(content) as { role?: string; content?: unknown; meta?: { source?: string } }
        if (c.meta?.source === 'status-pack') return null // what the session before was given at its start, not said by anybody
        const text = wordsOf(c.content as never).text.trim()
        if (!text || (c.role !== 'user' && c.role !== 'agent')) return null
        return { role: c.role === 'user' ? '收到' : '回复', text }
    } catch {
        return null
    }
}

function tableExists(db: Database, name: string): boolean {
    return db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name)!.n > 0
}

/** Null when the line never had a session before (its first spawn needs no handoff). */
export function buildHandoff(db: Database, lineId: string, opts: { maxTurns?: number; maxChars?: number; /** Rows to look through: most hold tool calls and no words. */ look?: number } = {}): Handoff | null {
    const maxTurns = opts.maxTurns ?? HANDOFF_MAX_TURNS
    const maxChars = opts.maxChars ?? HANDOFF_MAX_CHARS
    const prev = db
        .query<{ session_id: string }, [string]>('SELECT session_id FROM line_bindings WHERE line_id = ? ORDER BY version DESC LIMIT 1')
        .get(lineId)?.session_id
    if (!prev) return null
    const spec = db.query<{ brief: string | null; title: string | null; goal: string | null }, [string]>('SELECT brief, title, goal FROM line_specs WHERE line_id = ?').get(lineId)
    const parts: string[] = [`[Matemind 交接] 这条线换了新会话，接着做。原始会话：${prev}`]

    const brief = spec?.brief ?? spec?.goal ?? spec?.title
    if (brief) parts.push(`## 任务\n${brief.slice(0, 1500)}`)

    const delivery = db
        .query<{ kind: string; text: string; created_at: number }, [string]>('SELECT kind, text, created_at FROM deliveries WHERE line_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(lineId)
    if (delivery) parts.push(`## 最近一次交付（${delivery.kind}）\n${delivery.text.slice(0, 1500)}`)

    let turns = 0
    let truncated = false
    if (tableExists(db, 'messages')) {
        // One conversation may run through several sessions (it was asleep in between): look at the last few of them.
        const rows = db.query<MessageRow, [string, number]>('SELECT content FROM messages WHERE session_id IN (SELECT session_id FROM line_bindings WHERE line_id = ? ORDER BY version DESC LIMIT 5) ORDER BY created_at DESC LIMIT ?').all(lineId, opts.look ?? maxTurns * 4)
        const picked: string[] = []
        let used = 0
        for (const r of rows) {
            const m = messageText(r.content)
            if (!m) continue
            if (picked.length >= maxTurns) {
                truncated = true
                break
            }
            let line = `- ${m.role}：${m.text.replace(/\s+/g, ' ')}`
            if (used + line.length > maxChars) {
                const room = maxChars - used
                if (room > 80) picked.push(`${line.slice(0, room - 1)}…`)
                truncated = true
                break
            }
            picked.push(line)
            used += line.length
        }
        turns = picked.length
        if (picked.length) {
            const more = truncated || rows.length > picked.length ? `\n（更早的内容见原始会话 ${prev}）` : ''
            parts.push(`## 上一个会话最近 ${picked.length} 条（旧的在前）\n${picked.reverse().join('\n')}${more}`)
        }
    }

    const asks = db
        .query<{ id: string; title: string | null; brief: string | null }, [string]>(
            `SELECT w.id, s.title, s.brief FROM work_lines w JOIN line_specs s ON s.line_id = w.id
             WHERE w.parent_id = ? AND w.kind = 'ask' AND w.status IN ('opening','running','blocked')`,
        )
        .all(lineId)
    if (asks.length) parts.push(`## 还没收到答复的 ask\n${asks.map((a) => `- ${a.id}：${(a.title ?? a.brief ?? '').slice(0, 200)}`).join('\n')}`)

    if (tableExists(db, 'inbox_items')) {
        const decisions = db
            .query<{ id: string; title: string }, [string]>(`SELECT id, title FROM inbox_items WHERE line_id = ? AND status IN ('open','seen') AND kind = 'decision' ORDER BY created_at`)
            .all(lineId)
        const decided = decisionsOf(db, lineId, 10)
        if (decided.length) parts.push(`## 用户定过的\n${[...decided].reverse().map((d) => `- ${d.question.slice(0, 200)} → ${d.choice.slice(0, 200)}`).join('\n')}`)
        if (decisions.length) parts.push(`## 等用户拍板的决定\n${decisions.map((d) => `- ${d.id}：${d.title.slice(0, 200)}`).join('\n')}`)
    }

    return { text: parts.join('\n\n'), previousSessionId: prev, turns, truncated }
}
