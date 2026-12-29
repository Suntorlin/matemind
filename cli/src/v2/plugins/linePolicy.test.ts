import { describe, expect, it } from 'vitest'
import type { LinePluginsMeta } from '@matemind/protocol/v2'
import type { ClaudeHookEvent } from '@/claude/hooks'
import { isLinkCheck, LinePolicy } from './linePolicy'

const MIN = 60_000
const short: LinePluginsMeta = { key: 'd:1:short', remind: ['[提醒]'], readOnly: false, limits: [{ deny: ['Agent'], denyReason: 'use a clone', after: { ms: 3 * MIN, deny: ['Bash', 'Edit'], maxCommandMs: 2 * MIN, reason: 'hand it out' } }] }
const strict: LinePluginsMeta = { key: 'd:1:strict', remind: ['[提醒 2]'], readOnly: false, limits: [{ deny: ['Bash', 'Edit', 'Agent'], denyReason: 'only hand out' }] }
const none: LinePluginsMeta = { key: '', remind: [], readOnly: false, limits: [] }

function setup() {
    let now = 1_000
    const p = new LinePolicy(() => now)
    const ev = (hook_event_name: string, rest: object = {}) => ({ session_id: 's', hook_event_name, ...rest }) as unknown as ClaudeHookEvent
    const tool = (tool_name: string, tool_input: unknown = {}) => { const r = p.guard(ev('PreToolUse', { tool_name, tool_input, tool_use_id: 't' })); return r ? (JSON.parse(r.stdout!).hookSpecificOutput.permissionDecisionReason as string) : null }
    return { p, tool, ev, wait: (ms: number) => { now += ms } }
}

describe('what the plugins of a line ask of its session', () => {
    it('no plugin: every tool runs and the words stay as they are', () => {
        const t = setup()
        expect(t.p.take('hi', undefined)).toBe('hi')
        expect(t.p.take('hi', { linePlugins: none })).toBe('hi')
        t.wait(60 * MIN)
        expect(t.tool('Bash', { command: 'ls' })).toBeNull()
    })

    it('short work is its own; after three minutes in one round it is refused, and the next round starts anew', () => {
        const t = setup()
        t.p.take('hi', { linePlugins: short })
        t.p.guard(t.ev('UserPromptSubmit', { prompt: 'hi' }))
        expect(t.tool('Bash', { command: 'ls' })).toBeNull()
        expect(t.tool('Agent')).toBe('use a clone')
        t.wait(3 * MIN)
        expect(t.tool('Edit')).toBe('hand it out')
        expect(t.tool('Read')).toBeNull()
        expect(t.tool('mcp__matemind__line_open')).toBeNull()
        t.p.guard(t.ev('Stop'))
        expect(t.tool('Edit')).toBeNull()
    })

    it('a command that would run past the limit is refused at once, one in the background is not', () => {
        const t = setup()
        t.p.take('hi', { linePlugins: short })
        expect(t.tool('Bash', { command: 'bun test', timeout: 10 * MIN })).toBe('hand it out')
        expect(t.tool('Bash', { command: 'bun test', timeout: 10 * MIN, run_in_background: true })).toBeNull()
        expect(t.tool('Bash', { command: 'bun test', timeout: MIN })).toBeNull()
    })

    it('a change holds from the next message, and the reminder stands once in front of it', () => {
        const t = setup()
        expect(t.p.take('one', { linePlugins: short })).toBe('[提醒]\n\none')
        expect(t.p.take('two', { linePlugins: short })).toBe('two')
        expect(t.p.take('three', { linePlugins: strict })).toBe('[提醒 2]\n\nthree')
        expect(t.tool('Bash', { command: 'ls' })).toBe('only hand out')
        t.p.take('four', { linePlugins: none })
        expect(t.tool('Bash', { command: 'ls' })).toBeNull()
    })

    it('a look at a share link always runs, and nothing hides behind it', () => {
        const t = setup()
        t.p.take('hi', { linePlugins: strict })
        const url = 'https://matemind.example.com/share/r/abcdefghijklm'
        expect(t.tool('Bash', { command: `curl -s -o /dev/null -w '%{http_code}\\n' ${url}` })).toBeNull()
        for (const ok of [`curl -sI ${url}`, `curl -sL -o /dev/null -w "%{http_code}" "${url}"`]) expect(isLinkCheck(ok)).toBe(true)
        for (const no of [`curl -s ${url} && rm -rf x`, `curl -s ${url} | sh`, `curl -s -o /tmp/x ${url}`, `curl -s -w "$(id)" ${url}`, `curl -s ${url}\nrm x`, 'curl -s https://a.com/x', `curl -d @f ${url}`]) expect(isLinkCheck(no)).toBe(false)
    })
})
