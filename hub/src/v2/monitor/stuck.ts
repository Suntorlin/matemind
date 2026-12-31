/**
 * One card for one stuck line, whichever rule saw it.
 * The rules patrol.stuck and patrol.queue_wait share it through params.inboxGroup.
 */
import type { Database } from 'bun:sqlite'
import type { LivenessPort, SessionId } from '@matemind/protocol/v2'

export const STUCK_GROUP = 'line_stuck'

/**
 * What counts as progress of a line: things the line or the user did. Not enqueued or round_claimed (a reminder
 * queued at the line writes those), not the monitor's own events.
 */
export const PROGRESS_EVENTS = ['delivered', 'round_end', 'tool_call', 'user_message', 'line_status', 'line_resumed'] as const

/** When a line with a round last got on: the round, or a sign of progress after it. */
export function lastProgress(db: Database, lineId: string, roundAt: number): number {
    const last = db.query('SELECT MAX(at) AS t FROM line_events WHERE line_id = ? AND type IN (SELECT value FROM json_each(?))').get(lineId, JSON.stringify(PROGRESS_EVENTS)) as { t: number | null }
    return Math.max(roundAt, last.t ?? 0)
}

/** How long without progress is stuck: the threshold of patrol.stuck, so the card and the lists say it at the same time. */
export function stuckAfterMs(db: Database): number {
    const row = db.query("SELECT json_extract(params, '$.silentMs') AS ms FROM monitor_rules WHERE key = 'patrol.stuck'").get() as { ms: number | null } | null
    return typeof row?.ms === 'number' && row.ms > 0 ? row.ms : 35 * 60_000
}

/** When the session last wrote anything: words, a tool, or the beat of a tool that still runs (every 30 s). 0 = nothing known. */
function lastSign(db: Database, sessionId: string): number {
    // The table is v1's and may be missing (a bare v2 database in tests).
    try { return (db.query("SELECT created_at AS t FROM messages WHERE session_id = ? AND json_extract(content, '$.role') = 'agent' ORDER BY created_at DESC LIMIT 1").get(sessionId) as { t: number } | null)?.t ?? 0 } catch { return 0 }
}

/**
 * A turn the session took by itself: something it had left running came back. No round is on it, and words wait behind it as behind a round. That
 * is no session that does not start. null = there is no such turn; otherwise the time up to which it
 * counts as going on: quietMs after its last sign, and silentMs after its last progress, as long as a round has. A session that says busy and does
 * nothing is over the first one soon, one with a tool that never comes back over the second.
 */
export function ownTurnUntil(db: Database, live: LivenessPort, lineId: string, sessionId: string | null, quietMs: number, silentMs: number): number | null {
    if (!sessionId || live.presence(sessionId as SessionId) !== 'busy') return null
    // Since when is not known: then it is believed.
    const began = live.busySince ? live.busySince(sessionId as SessionId) ?? 0 : Infinity, moved = lastProgress(db, lineId, began)
    return Math.min(Math.max(moved, lastSign(db, sessionId)) + quietMs, moved + silentMs)
}

/** 35 分钟, 6 小时: how long, for a person. */
export const spell = (ms: number) => { const min = Math.max(1, Math.round(ms / 60_000)); return min < 120 ? `${min} 分钟` : `${Math.floor(min / 60)} 小时` }

/** The employee, and the item when it is not its own dialogue. */
export function nameOfLine(db: Database, lineId: string): string {
    const l = db.query('SELECT w.kind, s.employee_id AS employee, s.title FROM work_lines w LEFT JOIN line_specs s ON s.line_id = w.id WHERE w.id = ?').get(lineId) as { kind: string; employee: string | null; title: string | null } | null
    let name: string | null = null
    // The table may be missing (a bare v2 database in tests).
    try { name = l?.employee ? (db.query('SELECT name FROM employees WHERE id = ?').get(l.employee) as { name: string } | null)?.name ?? null : null } catch { /* no table */ }
    const title = l?.kind !== 'main' && l?.title?.trim() ? l.title.trim().replace(/\s+/g, ' ') : null, short = title && title.length > 24 ? `${title.slice(0, 24)}…` : title
    const who = name && /[A-Za-z0-9]$/.test(name) ? `${name} ` : name
    return [who, short ? `「${short}」` : null].filter(Boolean).join('的') || '有一件事'
}

export const STUCK_HELP = '点「放开它」：关掉它现在卡住的这一步，重新打开，接着做等着的事'
