import { describe, expect, it } from 'vitest'
import type { ClaudeHookEvent } from '@/claude/hooks'
import { entersICloud, icloudCdGuard } from './icloudCdGuard'

const V = '/Users/me/Library/Mobile Documents/example/Documents/Notes'
const pre = (command: string, tool_name = 'Bash') => ({ hook_event_name: 'PreToolUse', tool_name, tool_input: { command }, tool_use_id: 't' }) as unknown as ClaudeHookEvent

describe('icloudCdGuard', () => {
    it.each([
        `cd "${V}" && ls -la`,
        `cd '${V}'`,
        `cd ${V.replaceAll(' ', '\\ ')} && ls`,
        `echo a; cd "$HOME/Library/Mobile Documents/x"`,
        `cd ~/Library/Mobile\\ Documents`,
        `V="${V}"\ncd "$V" && find .`,
        `V="${V}"; cd "\${V}/sub"`,
    ])('stops a cd into iCloud: %s', (c) => expect(entersICloud(c)).toBe(true))

    it.each([
        `ls "${V}"`,
        `(cd "${V}" && ls)`,
        `cd /tmp && grep -r x "${V}"`,
        `V="${V}"; W=/tmp; cd "$W" && ls "$V"`,
        `git commit -m "abcd ${V}"`,
    ])('lets other commands through: %s', (c) => expect(entersICloud(c)).toBe(false))

    it('denies with a way out, on macOS and for Bash only', () => {
        const out = JSON.parse(icloudCdGuard(pre(`cd "${V}"`), 'darwin')!.stdout!)
        expect(out.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' })
        expect(out.hookSpecificOutput.permissionDecisionReason).toContain('绝对路径')
        expect(icloudCdGuard(pre(`cd "${V}"`), 'linux')).toBeUndefined()
        expect(icloudCdGuard(pre(`cd "${V}"`, 'Read'), 'darwin')).toBeUndefined()
    })
})
