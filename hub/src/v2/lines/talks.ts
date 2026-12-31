/**
 * What is an item, in one place. Work is one: a root the user
 * sees, or work right under an employee's main line. So is the dialogue of an employee once the user wrote in it: at most one row an
 * employee, named after their last words there.
 *
 * Only what the user typed counts. Answers to questions, words of colleagues and schedules run in the same dialogue and neither bring
 * the row up nor change it: where it stands (standing.ts) is read from the rounds that carry the user's words, and from what the
 * employee sent out for them (helpers.ts).
 */
import type { Database } from 'bun:sqlite'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { withoutFiles } from '../desk/words'
import { ownWords } from '../kernel/ownWords'
import { safeLine } from './conclusion'

const OWN = `CASE WHEN instr(q.text, '${BACKGROUND_MARK}') > 0 THEN substr(q.text, 1, instr(q.text, '${BACKGROUND_MARK}') - 1) ELSE q.text END`
/** A row of line_queue (q) with its command (c) that the user typed: not an answer the desk sends for them, nor one they gave on a page (我定了：), nor what they took back. */
export const TYPED = `q.kind = 'message' AND q.sender_line_id IS NULL AND q.status NOT IN ('canceled','returned') AND c.actor_id = 'user' AND c.request_id NOT LIKE 'ask:%' AND c.request_id NOT GLOB 'ob_*'
    AND instr(${OWN}, '我定了：') = 0 AND q.text NOT LIKE '[decision]%' AND q.text NOT LIKE '[user] [decision]%'`

/** l: work_lines, p: the line above it (LEFT JOIN). */
export const WORK_SQL = (l: string, p: string) => `((${l}.parent_id IS NULL AND ${l}.kind IN ('session','task','clone','run')) OR (${p}.kind = 'main' AND ${l}.kind IN ('task','clone','run')))`
/** Work, and the dialogues of employees the user wrote in: what 事项, 收件箱 and 任务总览 list and count. */
export const ITEM_SQL = (l: string, p: string) => `(${WORK_SQL(l, p)} OR (${l}.kind = 'main' AND EXISTS (SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id = ${l}.id AND ${TYPED})))`

export interface Talk {
    /** The user's last words there, and when. */
    text: string
    at: number
    /** The rounds that carry words of the user, oldest first. */
    rounds: Set<string>
    /** Queue rows with their words. */
    words: Set<string>
}

/** Of these main lines, those the user wrote in. ids: a json list. */
export function readTalks(db: Database, ids: string): Map<string, Talk> {
    const out = new Map<string, Talk>(), last = new Map<string, string>()
    for (const r of db.query(`SELECT q.id, q.destination_line_id AS line, q.round_id AS round, q.created_at AS at FROM line_queue q JOIN line_commands c ON c.id = q.command_id
        WHERE q.destination_line_id IN (SELECT value FROM json_each(?)) AND ${TYPED} ORDER BY q.created_at, q.rowid`).all(ids) as { id: string; line: string; round: string | null; at: number }[]) {
        const t = out.get(r.line) ?? { text: '', at: 0, rounds: new Set(), words: new Set() }
        t.at = r.at; t.words.add(r.id); if (r.round) t.rounds.add(r.round)
        out.set(r.line, t); last.set(r.line, r.id)
    }
    for (const [line, id] of last) out.get(line)!.text = (db.query('SELECT text FROM line_queue WHERE id = ?').get(id) as { text: string }).text
    return out
}

const WORDS_MAX = 30
/** 「先试一天（和橱窗编辑的对话）」: the words first, a narrow list shows only those. */
export function talkTitle(db: Database, employeeId: string | null, text: string): string {
    let name: string | null = null
    try { name = (db.query('SELECT name FROM employees WHERE id = ?').get(employeeId) as { name: string } | null)?.name ?? null } catch { /* a bare v2 database has no employees */ }
    const who = name ?? '员工', chat = `和${/^\w/.test(who) ? ' ' : ''}${who}${/\w$/.test(who) ? ' ' : ''}的对话`
    // The page puts what the words are about in front of them: a report, or a question in it.
    const own = withoutFiles(ownWords(text)), said = safeLine(own.replace(/^\s*(?:关于报告「[^\n]*?」|《[^\n]*?》(?:「[^\n]*?」)?)[：:]\s*/, ''), WORDS_MAX) || safeLine(own, WORDS_MAX)
    return said ? `${said}（${chat}）` : chat
}

/** A dialogue nobody goes on with is put away like a clone that handed in: the same time, from the same rule. null: the rule is off. */
export function putAwayAfterMs(db: Database): number | null {
    const row = db.query("SELECT enabled, json_extract(params, '$.idleMs') AS ms FROM monitor_rules WHERE key = 'patrol.archive_idle_clone'").get() as { enabled: number; ms: number | null } | null
    return row?.enabled === 0 ? null : row?.ms || 24 * 3_600_000
}
