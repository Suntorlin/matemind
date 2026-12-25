/**
 * What an employee does while it works, step by step, read from the stored messages of a round (「居然没有思考过程的
 * 反馈吗」). The thinking itself comes empty from the model, so a step says that it thinks, not what. Housekeeping is left out.
 */
import type { Database } from 'bun:sqlite'
import type { WorkStep } from '@matemind/protocol/v2'
import { partsOf } from './agentMessage'

const HIDDEN = /^(?:ToolSearch|TodoWrite|mcp__matemind__(?:change_title|whoami|line_deliver|log))$/
const ABOUT = ['query', 'url', 'description', 'file_path', 'path', 'pattern', 'title', 'question', 'to', 'ref', 'text', 'command'] as const
const MAX_STEPS = 60, ABOUT_MAX = 90

/** Anything that reads like a secret goes, wherever it stands: a step is shown to the user and kept in the page. */
const SECRET = [
    /\b(?:authorization|proxy-authorization|x-api-key|api[-_]?key|cookie)\s*[:=]\s*(?:(?:bearer|basic|token)\s+)?[^\s"',;，。；、）]+/gi,
    /\bbearer\s+[^\s"',;，。；、）]+/gi,
    /\b[\w.-]*(?:token|secret|passw(?:or)?d|pwd|key|credential|auth)[\w.-]*\s*[:=]\s*["']?[^\s"',;，。；、）&]+/gi,
    /\b(?:sk|pk|rk)-[\w-]{8,}/g, /\b(?:ghp|gho|ghs|ghu|github_pat|glpat|xox[abprs]|lin_api|AKIA|ASIA)[\w-]{6,}/g,
    /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]+)?/g, /\b[A-Za-z0-9+/_-]{32,}={0,2}/g,
    /[a-z][\w+.-]*:\/\/[^\s"']+/gi, // a link in words: only its host would be safe, so it goes as a whole
]
export function scrub(v: string): string {
    let out = v
    for (const re of SECRET) out = out.replace(re, (m) => /^[a-z][\w+.-]*:\/\//i.test(m) ? hostOf(m) ?? '…' : '…')
    return out
}
function hostOf(v: string): string | null { try { return new URL(v).hostname.replace(/^www\./, '') || null } catch { return null } }
/** The program a command runs: past `sudo`, `env` and VAR=value, without its path. Nothing else of it. */
function programOf(cmd: string): string | null {
    const words = cmd.trim().split(/\s+/)
    let i = 0
    while (i < words.length && (/^[A-Za-z_][\w]*=/.test(words[i]!) || /^(?:sudo|env|nohup|time|exec|command|-\S*)$/.test(words[i]!.split('/').at(-1)!))) i++
    const w = words[i]?.split('/').at(-1)?.replace(/[^\w.+-]/g, '')
    return w ? w.slice(0, 30) : null
}

function about(tool: string, input: unknown): string | null {
    if (!input || typeof input !== 'object') return null
    const i = input as Record<string, unknown>
    for (const k of ABOUT) {
        const v = i[k]
        if (typeof v !== 'string' || !v.trim()) continue
        // A shell command can carry a secret; its description says what it is for. Without one, only the name of the program.
        if (k === 'command') return programOf(v)
        if (k === 'url') return hostOf(v)
        if (k === 'file_path' || k === 'path') return scrub(v.split('/').at(-1)!).slice(0, ABOUT_MAX) || null
        const line = scrub(v.replace(/\s+/g, ' ').trim())
        return line.length > ABOUT_MAX ? `${line.slice(0, ABOUT_MAX - 1)}…` : line
    }
    return null
}

export function stepsOf(rows: readonly { content: string; created_at: number }[]): WorkStep[] {
    const out: (WorkStep & { id?: string })[] = [], done = new Set<string>()
    for (const r of rows) {
        let row: ReturnType<typeof partsOf>
        try { const c = JSON.parse(r.content) as { role?: string; content?: never }; row = partsOf(c.content) } catch { continue }
        for (const p of row.parts) {
            if (p.type === 'tool_result' && p.tool_use_id) done.add(p.tool_use_id)
            else if (row.by !== 'agent') continue
            else if (p.type === 'thinking') { if (out.at(-1)?.tool !== 'think') out.push({ at: r.created_at, tool: 'think', about: null, done: true }) }
            else if (p.type === 'text' && p.text?.trim()) out.push({ at: r.created_at, tool: 'say', about: scrub(p.text.replace(/\s+/g, ' ').trim()).slice(0, 200), done: true })
            // Codex and Gemini write a call again when its state changes: one step.
            else if (p.type === 'tool_use' && p.name && !HIDDEN.test(p.name) && !(p.id && out.some((s) => s.id === p.id))) out.push({ at: r.created_at, tool: p.name, about: about(p.name, p.input), done: false, id: p.id })
        }
    }
    return out.slice(-MAX_STEPS).map(({ id, ...s }) => ({ ...s, done: s.done || (!!id && done.has(id)) }))
}

/** Rounds that are over never change. */
const kept = new WeakMap<Database, Map<string, { steps: WorkStep[]; model?: string }>>()

export interface RoundWork { roundId: string; since: number; until: number | null; steps: WorkStep[]; /** What really answered. */ model?: string }

const CLAUDE = /"model":"(claude-[\w.[\]-]+)"/
/** Claude Code writes its model on every message. Codex and Gemini do not: what their session was started with. A session has one model. */
export function modelOf(db: Database, sid: string, rows: readonly { content: string }[]): string | undefined {
    for (let i = rows.length - 1; i >= 0; i--) { const id = CLAUDE.exec(rows[i]!.content)?.[1]; if (id) return id }
    try {
        const m = db.query(`SELECT json_extract(metadata, '$.flavor') AS flavor, json_extract(metadata, '$.model') AS model FROM sessions WHERE id = ?`).get(sid) as { flavor: string | null; model: string | null } | null
        return m && m.flavor !== 'claude' && typeof m.model === 'string' && m.model ? m.model : undefined
    } catch { return undefined /* no sessions table: tests, drills */ }
}
/** The rounds of a line between two moments (the newest ones), with their steps. */
export function workOf(db: Database, lineId: string, from: number, to = Number.MAX_SAFE_INTEGER, limit = 12): RoundWork[] {
    const cache = kept.get(db) ?? new Map<string, { steps: WorkStep[]; model?: string }>()
    kept.set(db, cache)
    const rounds = db.query(`SELECT id, session_id AS sid, status, created_at AS since, finished_at AS until FROM line_rounds WHERE destination_line_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT ?`).all(lineId, from, to, limit) as { id: string; sid: string; status: string; since: number; until: number | null }[]
    return rounds.reverse().map((r) => {
        const over = r.until !== null && !['claimed', 'sent', 'running'].includes(r.status), was = over ? cache.get(r.id) : undefined
        const rows = was ? [] : db.query(`SELECT content, created_at FROM messages WHERE session_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 2000`).all(r.sid, r.since, (over ? r.until! : Number.MAX_SAFE_INTEGER - 5000) + 2000).reverse() as { content: string; created_at: number }[]
        const model = was ? was.model : modelOf(db, r.sid, rows), steps = was?.steps ?? stepsOf(rows)
        // The last rows of a round can come in just after it.
        if (over && !was && Date.now() - r.until! > 60_000) { if (cache.size > 500) cache.clear(); cache.set(r.id, { steps, ...(model ? { model } : {}) }) }
        return { roundId: r.id, since: r.since, until: over ? r.until : null, steps, ...(model ? { model } : {}) }
    })
}
