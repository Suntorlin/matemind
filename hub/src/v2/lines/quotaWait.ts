/**
 * Words whose round the quota broke off with no account left to take over. They were not done: they go back to
 * the queue and wait there until the quota is back, then they are sent once more. Until when stands in line_queue.error,
 * so a restart of the hub keeps it. The words of the user end the wait: perhaps they added an account.
 */
import type { Database } from 'bun:sqlite'
import { claudeQuotaRefusal } from '@matemind/protocol'
import { hasMessages } from './conclusion'

const MARK = 'quota:'
/** Nobody said when the quota is back: try again after this long. */
const RETRY_MS = 60 * 60_000
/** The quota comes back a little after the full hour rather than before it. And never at once: a refusal every tick helps nobody. */
const SLACK_MS = 60_000

/** 0 = it may go now. */
export const quotaMark = (until: number) => `${MARK}${until}`

/** Until when the words wait for quota (ms). Null: they do not. */
export const quotaWaitOf = (error: string | null): number | null => (error?.startsWith(MARK) ? Number(error.slice(MARK.length)) || 0 : null)

export const quotaWaitUntil = (resetsAt: number | null, now: number): number => Math.max(resetsAt ?? now + RETRY_MS, now) + SLACK_MS

/** For SQL: this row waits for quota. */
export const QUOTA_WAITS = (q: string, now: string) => `COALESCE(${q}.error LIKE '${MARK}%' AND CAST(substr(${q}.error, ${MARK.length + 1}) AS INTEGER) > ${now}, 0)`

/** Under the words when they are sent again: the conversation may hold a part of the work. */
export const AGAIN_NOTE = '上面的话之前送来过，那次账号额度用完了，没有做完。已经做过的不要重做，从断的地方接着做。'

/** 12-31 11:00, on the clock of this machine. */
export function clockOf(at: number): string {
    const d = new Date(at), two = (n: number) => String(n).padStart(2, '0')
    return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/**
 * An older CLI ends the round when the quota refuses it, and then does the work on another account outside of any round.
 * Its first words there are no hand-in. The time of its last message, when the round of this window was refused; else null.
 */
export function lastAfterRefusal(db: Database, r: { sid: string; since: number; until: number }): number | null {
    if (!hasMessages(db)) return null
    const rows = db.query<{ content: string }, [string, number, number]>(`SELECT content FROM messages WHERE session_id = ? AND created_at >= ? AND created_at <= ? AND content LIKE '%<synthetic>%'`).all(r.sid, r.since, r.until + 5_000)
    const refused = rows.some(({ content }) => {
        try { return claudeQuotaRefusal((JSON.parse(content) as { content?: { data?: { message?: unknown } } }).content?.data?.message) !== null } catch { return false }
    })
    return refused ? db.query<{ at: number }, [string]>('SELECT MAX(created_at) AS at FROM messages WHERE session_id = ?').get(r.sid)!.at : null
}
