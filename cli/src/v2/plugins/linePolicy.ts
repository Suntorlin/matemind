/**
 * What the plugins of the work line ask of this session (hub/src/v2/plugins). They come with every round as
 * meta.linePlugins; this keeps the last ones and answers for each tool call. It knows no plugin by name.
 *
 * Claude Code asks before every tool call (PreToolUse hook), so a tool can be refused by time, with words that say what to
 * do in its place, and a change needs no new process. Codex and Gemini cannot: they go to read-only (`readOnly`).
 */
import type { LinePluginsMeta } from '@matemind/protocol/v2'
import type { ClaudeHookEvent, HookResponse } from '@/claude/hooks'
import type { MessageMeta } from '@/api/types'

/**
 * A look whether a share link opens changes nothing and is asked for with every report, so it is never refused. One plain
 * curl of one share page: nothing chained, nothing written but to /dev/null.
 */
const LINK_CHECK = /^\s*curl(?:\s+(?:-[sSILfk]+|--max-time\s+\d{1,2}|-o\s*\/dev\/null|-w\s*(?:'[^']*'|"[^"$`\\]*(?:\\n)?")))*\s+(['"]?)https:\/\/[\w.-]+\/share\/r\/[\w-]+\1\s*$/
export const isLinkCheck = (command: unknown): boolean => typeof command === 'string' && LINK_CHECK.test(command)

export class LinePolicy {
    private meta: LinePluginsMeta | null = null
    private startedAt: number | null = null
    private remindedFor = ''

    constructor(private readonly now: () => number = Date.now) {}

    /** Every message goes through here before it is queued: the rules it brings, and the reminder in front of its words. */
    take(text: string, meta: MessageMeta | undefined): string {
        if (!meta?.linePlugins) return text
        this.meta = meta.linePlugins
        const { key, remind } = meta.linePlugins
        if (key === this.remindedFor) return text
        this.remindedFor = key
        return remind.length ? `${remind.join('\n')}\n\n${text}` : text
    }

    get readOnly(): boolean { return this.meta?.readOnly === true }

    /** For the PreToolUse hook; it also reads from the other events when a round begins and ends. */
    guard(event: ClaudeHookEvent): HookResponse | undefined {
        if (event.hook_event_name === 'UserPromptSubmit') this.startedAt = this.now()
        if (event.hook_event_name === 'Stop' || event.hook_event_name === 'StopFailure' || event.hook_event_name === 'SessionEnd') this.startedAt = null
        if (event.hook_event_name !== 'PreToolUse') return undefined
        const spent = this.now() - (this.startedAt ??= this.now())
        const input = event.tool_input as { command?: unknown; timeout?: unknown; run_in_background?: unknown } | null
        if (event.tool_name === 'Bash' && isLinkCheck(input?.command)) return undefined
        for (const limit of this.meta?.limits ?? []) {
            if (limit.deny.includes(event.tool_name)) return deny(limit.denyReason)
            const { after } = limit
            if (!after?.deny.includes(event.tool_name)) continue
            const long = event.tool_name === 'Bash' && input?.run_in_background !== true && typeof input?.timeout === 'number' && input.timeout > after.maxCommandMs
            if (spent >= after.ms || long) return deny(after.reason)
        }
        return undefined
    }
}

const deny = (reason: string): HookResponse => ({ exit_code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }) })

/** One process has one session, so there is one of these. */
export const linePolicy = new LinePolicy()
