/** Which models there are to pick: the lists, and what else the sessions said they ran on. */
import type { Database } from 'bun:sqlite'
import { AGENTS, CLAUDE_MODELS, DEFAULT_MODEL, familyOf, MODELS_OF, type AgentName } from '@matemind/protocol/v2'
import type { LineScheduler } from './scheduler'

const KEEP_MS = 5 * 60_000, DAYS = 14
const MODEL = /"model":"(claude-[\w.[\]-]+)"/
const kept = new WeakMap<Database, { at: number; fresh: string[] }>()

/** Claude models that sessions ran on and that are not in the list. The other agents do not write their model down. */
function freshOf(db: Database, now: number): string[] {
    const was = kept.get(db)
    if (was && now - was.at < KEEP_MS) return was.fresh
    const seen = new Set<string>()
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get()) {
        // One look at the last words of each session is enough: a session has one model. By seq, for which there is an index: by
        // rowid all messages of the session were read and sorted first (0.3 s for all, 1.6 s from the disk, every five minutes).
        const last = db.query(`SELECT content FROM messages WHERE session_id = ? AND content LIKE '%"model":"claude-%' ORDER BY seq DESC LIMIT 1`)
        for (const b of db.query('SELECT session_id FROM line_bindings WHERE bound_at > ? ORDER BY bound_at DESC LIMIT 200').all(now - DAYS * 86_400_000) as { session_id: string }[]) {
            const id = MODEL.exec((last.get(b.session_id) as { content: string } | null)?.content ?? '')?.[1]
            if (id) seen.add(id)
        }
    }
    const known = new Set(CLAUDE_MODELS.map((m) => m.id)), fresh = [...seen].filter((id) => !known.has(id) && familyOf(id))
    kept.set(db, { at: now, fresh })
    return fresh
}

/** An agent that no machine has is not offered; which machines have it goes with it. A runner that does not say counts as Claude only. */
export function modelList(s: LineScheduler, now = Date.now()) {
    const machines = s.machineAgentsProbe?.() ?? []
    const at = (a: AgentName) => machines.filter((m) => m.agents?.includes(a)).map((m) => m.name)
    const there = AGENTS.filter((a) => a === 'claude' || at(a).length > 0)
    return {
        items: [...freshOf(s.store.db, now).map((id) => ({ id })), ...there.flatMap((a) => MODELS_OF[a].map((m) => ({ id: m.id, ...(m.old ? { old: true } : {}) })))],
        default: DEFAULT_MODEL,
        machines: Object.fromEntries(there.filter((a) => a !== 'claude').map((a) => [a, at(a)])) as Record<string, string[]>,
    }
}
