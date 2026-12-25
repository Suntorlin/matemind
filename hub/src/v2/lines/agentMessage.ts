/**
 * What an agent wrote, read the same way for all of them. Claude Code writes parts (output); Codex and Gemini write one thing a
 * row (type codex: message, reasoning, tool-call …), and say a turn that failed as an error or an event.
 */
type Part = { type?: string; id?: string; name?: string; input?: unknown; text?: string; tool_use_id?: string }
interface Data { type?: string; message?: unknown; name?: string; callId?: string; input?: unknown; status?: string }
type Body = { type?: string; text?: string; data?: Data } | string | null | undefined

/** An event that stands in the place of an answer. The other events (account checked, switched) are no words of the agent. */
const NO_TURN = /^(?:Process exited unexpectedly|(?:Codex|Gemini) (?:failed|prompt failed|response timed out)|Local \w+ process failed|Failed to spawn)/i

/** The words of one stored message. failed: they stand where an answer should be. */
export function wordsOf(body: Body): { text: string; failed: boolean } {
    if (typeof body === 'string') return { text: body, failed: false }
    if (body?.type === 'text') return { text: body.text ?? '', failed: false }
    const d = body?.data
    if (typeof d?.message === 'string') {
        if (body!.type === 'codex' && d.type === 'message') return { text: d.message === '[Context compacted]' ? '' : d.message, failed: false }
        if ((body!.type === 'codex' && d.type === 'error') || (body!.type === 'event' && d.type === 'message' && NO_TURN.test(d.message))) return { text: d.message, failed: true }
        return { text: '', failed: false }
    }
    const m = d?.message as { model?: string; content?: Part[] | string } | undefined
    if (!m?.content) return { text: '', failed: false }
    const text = typeof m.content === 'string' ? m.content : m.content.filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n')
    // Claude Code writes these itself when the model did not answer. One of them only says that nothing was to be said.
    return { text, failed: m.model === '<synthetic>' && !!text && !/^No response requested/i.test(text) }
}

const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined)
/** `/usr/bin/zsh -lc "rg foo"` → `rg foo`: the shell around a command is not what runs. */
const inner = (cmd: string) => cmd.replace(/^\S*(?:ba|z|da)?sh\s+-l?c\s+["']?/, '')

/** The tools of Codex and Gemini under the names Claude has for the same thing, so a page needs one list of words. null = housekeeping. */
export function toolOf(name: string, input: unknown): { tool: string; input: unknown } | null {
    const i = rec(input), command = str(i.command) ?? str(i.CommandLine), path = str(i.path) ?? str(i.Path)
    if (/^(?:CodexTurnChanges|CodexDiff|CodexPermission|ContextCompaction|wait|Run (?:update_steps|manage_task))$/.test(name)) return null
    if (name === 'CodexBash' || (command && !name.startsWith('mcp__'))) return { tool: 'Bash', input: { command: inner(command ?? '') } }
    if (name === 'CodexPatch') return { tool: 'Edit', input: { path: Object.keys(rec(i.changes))[0] } }
    if (name === 'ImageView') return { tool: 'Read', input: { path } }
    if (name === 'WebSearch') return { tool: 'WebSearch', input: { query: str(i.query) ?? str(rec(i.action).query) } }
    // Gemini names a tool by what it does with it (「File ../a.ts」, 「Run mcp_matemind_send」): the words can carry anything, so only what is known is kept.
    const mcp = /^Run mcp_matemind_(\w+)$/.exec(name)?.[1]
    if (mcp) return { tool: `mcp__matemind__${mcp}`, input: i }
    // The other way agy writes it: 「MCP Tool line_deliver」 with ServerName, ToolName and Arguments. It reads the description of a tool from a file first.
    if (/^\w+$/.test(str(i.ToolName) ?? '') && /^[\w-]+$/.test(str(i.ServerName) ?? '')) return { tool: `mcp__${i.ServerName}__${i.ToolName}`, input: rec(i.Arguments) }
    if (path && /\/antigravity-cli\/mcp\/[\w-]+\/\w+\.json$/.test(path)) return null
    if (path) return { tool: 'Replacement' in i || 'Content' in i ? 'Edit' : 'Read', input: { path } }
    if (/^mcp__[\w-]+$/.test(name)) return { tool: name, input: rec(i.arguments) }
    return { tool: /^[A-Za-z]\w{0,40}$/.test(name) ? name : 'tool', input: {} }
}

/** One stored message as the parts of a turn. Claude's are taken as they are. */
export function partsOf(body: Body): { by: 'agent' | 'other'; parts: Part[] } {
    const d = typeof body === 'object' ? body?.data : undefined
    if (typeof body === 'object' && body?.type === 'codex' && d) {
        if (d.type === 'message') return { by: 'agent', parts: [{ type: 'text', text: wordsOf(body).text }] }
        if (d.type === 'reasoning') return { by: 'agent', parts: [{ type: 'thinking' }] }
        if (d.type === 'tool-call-result') return { by: 'other', parts: [{ type: 'tool_result', tool_use_id: d.callId }] }
        const t = d.type === 'tool-call' && d.name ? toolOf(d.name, d.input) : null
        return { by: 'agent', parts: t ? [{ type: 'tool_use', id: d.callId, name: t.tool, input: t.input }] : [] }
    }
    const content = rec(d?.message).content
    return { by: d?.type === 'assistant' ? 'agent' : 'other', parts: Array.isArray(content) ? (content as Part[]) : [] }
}
