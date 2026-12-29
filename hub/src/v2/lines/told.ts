/** What a session was told at its start, read from its messages: the hub that told it may be gone. */
import type { Database } from 'bun:sqlite'

/** Over what changed in the rules and could not wait (startUpdates.ts). It is how such a note is found again: do not change the words. */
export const NEWS_HEAD = '规矩有更新。从现在起照这几条做，和开头说的不一致时，以这里为准：'
export const GONE_HEAD = '开头的这几条不再算数：'

export interface Told {
    /** The key of its plugins then. A session told of others gets its start anew. */
    key: string
    /** Its identity and rules, as they were sent, and when. */
    text: string
    at: number
    /** What came since, with the round that brought it. */
    sent: { roundId: string | null; text: string }[]
}

/** What runs in the session, as it said itself: claude, codex, gemini. The line may say claude when the employee has another one by default. null: nobody can tell. */
export function flavorOf(db: Database, sessionId: string): string | null {
    try { return db.query<{ flavor: string | null }, [string]>("SELECT json_extract(metadata, '$.flavor') AS flavor FROM sessions WHERE id = ?").get(sessionId)?.flavor ?? null } catch { return null }
}

/**
 * null: it never was, or nobody can tell; then its start goes out with the next round. Each start of a process is a session of its
 * own, but an account switch moves the older messages in: only what came since this session was made counts.
 */
export function readTold(db: Database, sessionId: string): Told | null {
    try {
        const since = db.query<{ at: number }, [string]>('SELECT created_at AS at FROM sessions WHERE id = ?').get(sessionId)?.at
        if (since === undefined) return null
        // By role: a session may quote the words in what it says.
        const last = db.query<{ text: string; at: number }, [string, number]>(`SELECT json_extract(content, '$.meta.appendSystemPrompt') AS text, created_at AS at FROM messages WHERE session_id = ? AND created_at >= ? AND content LIKE '%"appendSystemPrompt":%' AND json_extract(content, '$.role') = 'user' AND json_extract(content, '$.meta.appendSystemPrompt') <> '' ORDER BY seq DESC LIMIT 1`).get(sessionId, since)
        if (!last) return null
        const plugins = db.query<{ key: string | null }, [string, number]>(`SELECT json_extract(content, '$.meta.linePlugins.key') AS key FROM messages WHERE session_id = ? AND created_at >= ? AND content LIKE '%"linePlugins":%' AND json_extract(content, '$.role') = 'user' ORDER BY seq DESC LIMIT 1`).get(sessionId, since)
        const news = db.query<{ text: string; round: string | null }, [string, number, string]>(`SELECT json_extract(content, '$.content.text') AS text, json_extract(content, '$.meta.round.roundId') AS round FROM messages WHERE session_id = ? AND created_at >= ? AND instr(content, ?) > 0 AND json_extract(content, '$.role') = 'user' ORDER BY seq`).all(sessionId, last.at, NEWS_HEAD)
        return {
            // A scheduled round has a key of its own (plugins/module.ts); the session was told of the one of the line.
            key: (plugins?.key ?? '').replace(/\|schedule$/, ''), text: last.text, at: last.at,
            sent: news.map((row) => ({ roundId: row.round, text: row.text.slice(row.text.indexOf(NEWS_HEAD)) })),
        }
    } catch {
        return null // no session layer here (drills, unit tests)
    }
}
