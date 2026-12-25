import type { ClaudeHookEvent, HookResponse } from '@/claude/hooks'

/** iCloud Drive on macOS; the Obsidian vault lives there. */
const ICLOUD = '/Library/Mobile Documents'

const REASON = [
    '没有执行：不要 cd 进 iCloud 目录（~/Library/Mobile Documents）。',
    'Claude 换到这个目录后会等 macOS 授权，可能整个会话卡死。',
    '请留在当前目录，用绝对路径读写；一定要换目录就放进子 shell：(cd "<目录>" && <命令>)。'
].join('')

/** The word after a top-level `cd`. A cd inside ( ... ) leaves the shell of Claude where it is, so it is not matched. */
const CD = /(?:^|[;&|\n])\s*(?:cd|pushd)\s+(?:--\s+)?("[^"\n]*"|'[^'\n]*'|(?:\\.|[^\s;&|\\])+)/g

/** True when the command moves the shell itself into iCloud Drive, by path or by a variable set in the same command. */
export function entersICloud(command: string): boolean {
    for (const [, word] of command.matchAll(CD)) {
        const target = word!.replace(/^["']|["']$/g, '').replace(/\\(.)/g, '$1')
        if (target.includes(ICLOUD)) return true
        const name = /^\$\{?(\w+)\}?/.exec(target)?.[1]
        if (name && new RegExp(`(?:^|[\\s;&])${name}=(?:"[^"\\n]*|'[^'\\n]*|\\S*)Library/Mobile\\\\? Documents`).test(command)) return true
    }
    return false
}

/**
 * After a Bash `cd` Claude Code itself opens files of the new folder on its main thread. In iCloud Drive that open can
 * wait for a macOS approval that never comes, and the whole process stops answering (12-25: two of two sessions).
 */
export function icloudCdGuard(event: ClaudeHookEvent, platform: string = process.platform): HookResponse | undefined {
    if (platform !== 'darwin' || event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'Bash') return undefined
    const command = (event.tool_input as { command?: unknown } | null)?.command
    if (typeof command !== 'string' || !entersICloud(command)) return undefined
    return { exit_code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: REASON } }) }
}
