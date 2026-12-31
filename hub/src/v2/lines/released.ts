/**
 * A session its line let go while its process went on.
 *
 * The hub lost sight of a machine for some minutes, or an item was closed before its session had ended. The session came
 * online again, no line held it, and it became an item of the user a second time. It never is one: its line
 * takes it back when it can. If not, it stays without a line, and only words the user said in it since then go on, to its line or to
 * the main dialogue of the employee who has that line.
 */
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import type { Database } from 'bun:sqlite'
import { nameOfLine } from '../monitor/stuck'
import { OF_A_CLOSED_ONE, ONLY_THIS } from './closeNotice'
import { handedAt } from './handoff'
import { freeForSession, isOpen } from './lateStart'
import type { LineScheduler } from './scheduler'

/** Words the user typed into a session. id: of the message. */
export interface SaidInSession { id: string; at: number; text: string }

type StoredWords = { role?: string; content?: { type?: string; text?: string; attachments?: { filename: string; path: string }[] }; meta?: Record<string, unknown> }
/** What Matemind itself writes into a session as if the user had: it says so nowhere but in its first words. */
const BY_MATEMIND = /^(?:\[Matemind|## 记忆（|上一轮因为账号 |📝 \*\*Group Note Broadcast)/
/** Meta of messages that are not words of the user: the rounds and start context of a line, notices, task steps, words from outside. */
const NOT_WORDS = ['round', 'source', 'taskWork', 'taskGuide', 'inbound'] as const

/** The words of the user in a stored message; null when it is anything else. In doubt they are the user's: none may be lost. */
export function userWords(content: unknown): string | null {
    const m = content as StoredWords | null
    if (m?.role !== 'user' || m.content?.type !== 'text' || NOT_WORDS.some((key) => m.meta?.[key])) return null
    const text = m.content.text?.trim() ?? '', files = m.content.attachments ?? []
    if (BY_MATEMIND.test(text) || (!text && files.length === 0)) return null
    return [text, ...(files.length ? [`附件：\n${files.map((f) => `- ${f.filename}：${f.path}`).join('\n')}`] : [])].filter(Boolean).join('\n\n')
}

export interface Release { lineId: string; at: number; boundAt: number; version: number }

/** The line that had this session last and let it go; null for one no line had. A plain session of the user stays the user's. */
export function releaseOf(db: Database, sessionId: string): Release | null {
    const last = db
        .query<{ line_id: string; unbound_at: number | null; bound_at: number; version: number; kind: string }, [string]>(
            `SELECT b.line_id, b.unbound_at, b.bound_at, b.version, w.kind FROM line_bindings b JOIN work_lines w ON w.id = b.line_id
             WHERE b.session_id = ? ORDER BY b.bound_at DESC, b.rowid DESC LIMIT 1`,
        )
        .get(sessionId)
    return !last || last.kind === 'session' ? null : { lineId: last.line_id, at: last.unbound_at ?? last.bound_at, boundAt: last.bound_at, version: last.version }
}

/** May its line have it back? Else why not. */
function whyNot(s: LineScheduler, r: Release, sessionId: string): string | null {
    if (!freeForSession(s, r.lineId)) return 'the line is over, paused or has another session'
    // That start takes up this very conversation and ends the old process first: words given to it now would break off.
    if (s.store.activeSpawn(r.lineId)) return 'the line is starting another session'
    if (s.store.maxBindingVersion(r.lineId) !== r.version) return 'the line had another session since'
    if ((handedAt(s.db, r.lineId) ?? 0) > r.boundAt) return 'another employee has the line now'
    if (s.db.query(`SELECT 1 FROM outbox WHERE topic = 'lines.archive' AND json_extract(payload, '$.sessionId') = ?`).get(sessionId)) return 'it was to be ended'
    return null
}

/** Gives the session back to its line: null when done, else the reason it stays without one. */
export async function giveBack(s: LineScheduler, r: Release, sessionId: string): Promise<string | null> {
    const why = whyNot(s, r, sessionId)
    if (why) return why
    await s.attachSession(r.lineId, sessionId, 'resume')
    return null
}

/**
 * Words the user said in a session without a line go to the line it worked for, or to the main dialogue of its employee when that is
 * over. Each message once: its id is in the request id, which outlives a restart.
 */
export async function passOn(s: LineScheduler, lineId: string, said: SaidInSession[]): Promise<number> {
    let sent = 0
    for (const words of said) {
        if ([`released:${words.id}`, `${OF_A_CLOSED_ONE}${words.id}`].some((id) => s.store.command(s.namespace, 'user', 'post', id))) continue
        const owner = s.ownerOf(lineId), main = owner ? s.store.slotLine(s.namespace, owner, 'main') : null
        const to = [lineId, main].find((id) => id && isOpen(s, id))
        if (!to) throw new Error(`words of the user in a session of line ${lineId} reach nobody: neither the line nor a main dialogue is open`)
        const when = new Date(words.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
        const about = to === lineId ? '这件事的旧会话' : `${nameOfLine(s.db, lineId)}（line/${lineId}，已经结束）的旧会话`
        const text = `${words.text}${words.text.includes(BACKGROUND_MARK) ? '\n' : BACKGROUND_MARK}这是用户 ${when} 在${about}里说的。那个会话已经不归这件事，可能已经做了一部分：先查做到哪，再接着做。${ONLY_THIS}`
        const requestId = `${to === lineId ? 'released:' : OF_A_CLOSED_ONE}${words.id}`
        await s.post({ kind: 'user' }, { requestId, to: [to], kind: 'message', text, workLineId: to, scope: `private:${to}` })
        sent++
    }
    return sent
}
