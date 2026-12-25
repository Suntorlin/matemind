import type { Database } from 'bun:sqlite'

/**
 * 小哈的运行记录（心情、通话、重连、出错、应声延迟、大脑问答、提醒、摄像头），给仪表盘画图用。
 * 每个账号（namespace）一份，只存在本机 SQLite，保留 14 天。
 */
export const COMPANION_JOURNAL_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS companion_journal (
        namespace TEXT NOT NULL,
        id TEXT NOT NULL,
        t INTEGER NOT NULL,
        kind TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (namespace, id)
    );
    CREATE INDEX IF NOT EXISTS idx_companion_journal_namespace_t ON companion_journal(namespace, t);
    CREATE INDEX IF NOT EXISTS idx_companion_journal_t ON companion_journal(t);
`

export const COMPANION_JOURNAL_KEEP_MS = 14 * 86_400_000
/** A point stamped more than this far in the future is refused (clock skew allowance). */
export const COMPANION_JOURNAL_FUTURE_MS = 86_400_000

/** One stored point: `data` is the whole entry as the client sent it, including `t`, `k` and `id`. */
export type CompanionJournalEntry = { id: string; t: number; k: string } & Record<string, unknown>

type Row = { data: string }

export class CompanionJournalStore {
    constructor(private readonly db: Database) {}

    /** Points in [from, to), oldest first. */
    list(namespace: string, from: number, to: number): CompanionJournalEntry[] {
        const rows = this.db.prepare(
            'SELECT data FROM companion_journal WHERE namespace = ? AND t >= ? AND t < ? ORDER BY t ASC, id ASC'
        ).all(namespace, from, to) as Row[]
        const out: CompanionJournalEntry[] = []
        for (const row of rows) {
            try { out.push(JSON.parse(row.data) as CompanionJournalEntry) } catch { /* skip a broken row */ }
        }
        return out
    }

    /**
     * Saves new points; an id already stored for this account is ignored. Points outside the keep window
     * (older than 14 days or more than a day ahead) are dropped. Also deletes every account's expired points.
     * Returns how many rows were inserted.
     */
    add(namespace: string, entries: readonly CompanionJournalEntry[], now: number = Date.now()): number {
        const oldest = now - COMPANION_JOURNAL_KEEP_MS
        const newest = now + COMPANION_JOURNAL_FUTURE_MS
        const insert = this.db.prepare(
            'INSERT OR IGNORE INTO companion_journal (namespace, id, t, kind, data) VALUES (?, ?, ?, ?, ?)'
        )
        let saved = 0
        const run = this.db.transaction(() => {
            this.db.prepare('DELETE FROM companion_journal WHERE t < ?').run(oldest)
            for (const entry of entries) {
                if (entry.t < oldest || entry.t > newest) continue
                saved += insert.run(namespace, entry.id, entry.t, entry.k, JSON.stringify(entry)).changes
            }
        })
        run()
        return saved
    }

    /** Deletes all points of one account. */
    clear(namespace: string): number {
        return this.db.prepare('DELETE FROM companion_journal WHERE namespace = ?').run(namespace).changes
    }
}
