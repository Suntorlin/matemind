/**
 * Notes that agents and the old message reader put into the first-version table (`memories`) while v2 was live: the tools
 * memory_propose and memory_search still used it until 12-25, so nobody saw them. Each boot brings what is not here yet.
 *
 * Who said it is looked up, not believed: the old reader took what one employee wrote to another for the words of the
 * user. A row counts as the user's only when the message it came from was typed by the user (line_commands.actor_id).
 * Idempotent: legacy_ref = "v1:<id>". The old table is only read. No paid calls.
 */
import { importLegacy, type LegacyMemoryRow } from './legacy'
import type { MemoryService } from './service'

const PASSED_ON = /^\[(?:message|ask|tell|result|deliver|trigger|notice)\] (?:from |line\/)/

/** Did the user type the message that this memory was read from? Only their own part of a round counts. */
export function typedByUser(service: MemoryService, content: string, quote: string): boolean {
    let message: { content?: { text?: unknown }; meta?: { round?: { items?: { queueId?: string; text?: string }[] } } }
    try { message = JSON.parse(content) } catch { return false }
    const words = (text: string) => text.replace(/\s+/g, ''), wanted = words(quote).replace(/…$/, '')
    const items = message.meta?.round?.items
    if (Array.isArray(items) && items.length) {
        const by = service.store.db.query("SELECT c.actor_id AS actor FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.id = ? AND q.kind <> 'notice'")
        return items.some((item) => (by.get(item.queueId ?? '') as { actor: string } | null)?.actor === 'user' && words(item.text ?? '').includes(wanted))
    }
    const text = typeof message.content?.text === 'string' ? message.content.text : ''
    return !!text && !PASSED_ON.test(text) && words(text).includes(wanted)
}

/** Not known to be the user's: a note of an agent, that waits. */
const AGENTS = { source: 'propose', said: 0, status: 'candidate' } as const

export function carryOver(service: MemoryService): Record<string, number> {
    const { db, namespace } = service.store
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memories'").get()) return {}
    const rows = db.query(`SELECT id, text, level, scope, status, source, said, support, employee_id, pinned, created_at, source_label FROM memories m
        WHERE namespace = ? AND status != 'archived' AND source != 'decision' AND NOT EXISTS (SELECT 1 FROM memory_entries e WHERE e.legacy_ref = 'v1:' || m.id)
        ORDER BY created_at`).all(namespace) as (LegacyMemoryRow & { source_label: string | null })[]
    if (!rows.length) return {}
    const origin = db.query("SELECT m.content FROM memory_events e JOIN messages m ON m.id = e.source_ref WHERE e.memory_id = ? AND e.source_ref IS NOT NULL ORDER BY e.created_at LIMIT 1")
    const checked = rows.map((row): LegacyMemoryRow => {
        // 「The user said it」 of an agent has no message to check it against here: it is the agent's note.
        if (row.source !== 'user_message') return row.said ? { ...row, ...AGENTS, level: row.level === 'principle' ? 'experience' : row.level } : row
        const from = origin.get(row.id) as { content: string } | null, quote = /「([\s\S]*)」/.exec(row.source_label ?? '')?.[1] ?? row.text
        return from && typedByUser(service, from.content, quote) ? row : { ...row, ...AGENTS, level: row.level === 'principle' ? 'experience' : row.level }
    })
    return importLegacy(service, checked, 'system:carry')
}
