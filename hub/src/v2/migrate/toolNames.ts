/**
 * Old (v1) MCP tool names → v2 tool names, and the text rewrite used on employee identity
 * files and schedule prompts.
 *
 * v2 tools: whoami, line_open, line_update, line_deliver, send, ask_user, memory_search, memory_write,
 * schedule_create, schedule_update, report_share_revoke, report_asset_delete
 * (shared/src/v2/mcp.ts MCP_V2_TOOLS). This file is the only place in v2 code that may name
 * the removed v1 tools; the grep check in verify.ts excludes the migrate directory.
 */

export type ToolMapping = { old: string; to: string | null; note: string }

/** `to: null` = removed with no direct successor; the rewrite replaces it with the hint in `note`. */
export const TOOL_MAP: readonly ToolMapping[] = [
    // ARCHITECTURE §12. log keeps its kinds, so issue_open / issue_close stay as they are.
    { old: 'spawn', to: 'line_open', note: 'kind=clone' },
    { old: 'task_escalate', to: 'line_open', note: 'kind=task' },
    { old: 'task_draft_submit', to: 'line_deliver', note: 'kind=draft' },
    { old: 'task_plan_submit', to: 'line_deliver', note: 'kind=plan' },
    { old: 'subtask_done', to: 'line_deliver', note: 'kind=result' },
    { old: 'task_integrated', to: 'line_deliver', note: 'kind=integrated' },
    { old: 'task_review_submit', to: 'line_deliver', note: 'kind=review' },
    { old: 'review_loop_worker_submit', to: 'line_deliver', note: 'kind=result' },
    { old: 'review_loop_reviewer_submit', to: 'line_deliver', note: 'kind=review' },
    { old: 'scheduled_run_done', to: 'line_deliver', note: 'kind=result' },
    { old: 'clone_end', to: 'line_update', note: 'op=close' },
    { old: 'task_decision_answer', to: 'send', note: 'kind=result' },
    { old: 'employee_log', to: 'log', note: '' },
    { old: 'memory_propose', to: 'memory_write', note: '' },
    { old: 'memory_add', to: 'memory_write', note: '' },
    { old: 'memory_drop', to: null, note: '用户在记忆页归档' },
    { old: 'inbox_done', to: null, note: '员工收件箱已退役' },
    // schedule_create and schedule_update are v2 tools again: same names, nothing to rewrite.
    { old: 'change_title', to: null, note: '标题来自线的 title' },
]

/** Names that are common words; rewrite them only in the mcp__matemind__ form, never bare. */
const BARE_UNSAFE = new Set(['spawn'])

const byOld = new Map(TOOL_MAP.map((m) => [m.old, m]))

export const REMOVED_TOOL_NAMES: readonly string[] = TOOL_MAP.map((m) => m.old)

function replacement(m: ToolMapping, prefixed: boolean): string {
    if (m.to) return prefixed ? `mcp__matemind__${m.to}` : m.to
    return `（${m.note}）`
}

export type RewriteResult = { text: string; changes: { old: string; to: string; count: number }[] }

/**
 * Rewrite old tool names in free text. Word boundaries are ASCII identifier boundaries, so
 * "memory_add" inside "memory_added" is left alone. The bare form of BARE_UNSAFE names is kept.
 */
export function rewriteToolNames(text: string): RewriteResult {
    const tally = new Map<string, { to: string; count: number }>()
    const bump = (old: string, to: string) => {
        const t = tally.get(old) ?? { to, count: 0 }
        t.count++
        tally.set(old, t)
    }
    const names = [...byOld.keys()].sort((a, b) => b.length - a.length).join('|')
    // mcp__matemind__<old>
    let out = text.replace(new RegExp(`mcp__(?:matemind|haqi|hapi)__(${names})(?![A-Za-z0-9_])`, 'g') /* haqi, hapi: before the Matemind rename */, (_all, old: string) => {
        const m = byOld.get(old)!
        const to = replacement(m, true)
        bump(old, to)
        return to
    })
    // bare <old>
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_])(${names})(?![A-Za-z0-9_])`, 'g'), (all, old: string) => {
        if (BARE_UNSAFE.has(old)) return all
        const m = byOld.get(old)!
        const to = replacement(m, false)
        bump(old, to)
        return to
    })
    return { text: out, changes: [...tally.entries()].map(([old, v]) => ({ old, to: v.to, count: v.count })) }
}

/** Old names still present after rewrite (should be none except BARE_UNSAFE bare words). */
export function findOldToolNames(text: string): string[] {
    const found = new Set<string>()
    for (const m of TOOL_MAP) {
        const re = BARE_UNSAFE.has(m.old) ? new RegExp(`mcp__(?:matemind|haqi|hapi)__${m.old}(?![A-Za-z0-9_])` /* before the Matemind rename */) : new RegExp(`(?<![A-Za-z0-9_])${m.old}(?![A-Za-z0-9_])`)
        if (re.test(text)) found.add(m.old)
    }
    return [...found]
}
