import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EnhancedMode } from './loop'
import { claudeRemote } from './claudeRemote'
import { hasPromptSnapshot } from './sdk/utils'

const previous = process.env.MATEMIND_CLAUDE_PATH
const dirs: string[] = []
afterEach(() => {
    if (previous === undefined) delete process.env.MATEMIND_CLAUDE_PATH
    else process.env.MATEMIND_CLAUDE_PATH = previous
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** What Claude Code is started with, for a first message in this mode. */
async function argsOf(version: string, mode: EnhancedMode): Promise<string[]> {
    const dir = mkdtempSync(join(tmpdir(), 'matemind-snapshot-'))
    dirs.push(dir)
    const path = join(dir, 'claude.mjs'), out = join(dir, 'args.json')
    writeFileSync(path, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
if (process.argv[2] === '--version') { console.log(${JSON.stringify(version)}); process.exit(0) }
writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)))
process.stdin.once('data', () => { process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }) + '\\n'); process.exit(0) })
`)
    chmodSync(path, 0o755)
    process.env.MATEMIND_CLAUDE_PATH = path
    let first = true
    await claudeRemote({
        sessionId: null, path: dir, allowedTools: [], hookSettingsPath: join(dir, 'hooks.json'),
        canCallTool: async () => ({ behavior: 'deny', message: 'no' }) as never,
        nextMessage: async () => { if (!first) return null; first = false; return { message: 'hi', mode } },
        onReady: () => {}, isAborted: () => false, onSessionFound: () => {}, onMessage: () => {},
    })
    return JSON.parse(readFileSync(out, 'utf8')) as string[]
}
const flag = (args: string[]) => { const at = args.indexOf('--system-prompt-snapshot'); return at < 0 ? null : args[at + 1] }

describe('the system prompt of this launch counts, not the one the conversation began with', () => {
    it('off with an identity from the hub; left alone without one, and on a Claude Code that does not know the option', async () => {
        const identity: EnhancedMode = { permissionMode: 'default', appendSystemPrompt: '你是测试员' }
        const args = await argsOf('2.1.321 (Claude Code)', identity)
        expect(flag(args)).toBe('off')
        expect(args[args.indexOf('--append-system-prompt') + 1]).toMatch(/^你是测试员/)
        expect(flag(await argsOf('2.1.321 (Claude Code)', { permissionMode: 'default' }))).toBeNull()
        expect(flag(await argsOf('2.1.266 (Claude Code)', identity))).toBeNull()
    })

    it('reads the version', () => {
        expect(['2.1.267', '2.1.321 (Claude Code)', '2.2.0', '3.0.1'].map(hasPromptSnapshot)).toEqual([true, true, true, true])
        expect(['2.1.266', '2.0.999', '1.9.9', '', 'claude'].map(hasPromptSnapshot)).toEqual([false, false, false, false, false])
    })
})
