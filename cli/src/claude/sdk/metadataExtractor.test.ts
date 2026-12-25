import { describe, expect, it } from 'vitest'
import { metadataEnvironment } from './metadataExtractor'

const profile = (id: string, enabled = true) => ({ id, email: `${id}@example.com`, configDir: `/tmp/accounts/${id}`, enabled, trustGroup: 'a' }) as never

describe('metadata query runs on the session account, never the default login', () => {
    it('a plain session keeps its own environment', async () => {
        expect(await metadataEnvironment({})).toBeUndefined()
    })

    it('an account-pool session runs it with that account config dir', async () => {
        const env = await metadataEnvironment({ MATEMIND_CLAUDE_ACCOUNT_HANDOFF: '1', MATEMIND_CLAUDE_ACCOUNT: 'acct-b' }, async () => ({ initialAccount: 'acct-a', autoSwitch: true, profiles: [profile('acct-a'), profile('acct-b')] }) as never)
        expect(env).not.toBe('skip')
        expect((env as NodeJS.ProcessEnv).CLAUDE_CONFIG_DIR).toBe('/tmp/accounts/acct-b')
    })

    it('no usable account: skipped, no fallback to ~/.claude', async () => {
        expect(await metadataEnvironment({ MATEMIND_CLAUDE_ACCOUNT_HANDOFF: '1', MATEMIND_CLAUDE_ACCOUNT: 'gone' }, async () => ({ initialAccount: 'acct-a', autoSwitch: true, profiles: [profile('acct-a', false)] }) as never)).toBe('skip')
        expect(await metadataEnvironment({ MATEMIND_CLAUDE_ACCOUNT_HANDOFF: '1' }, async () => { throw new Error('no accounts file') })).toBe('skip')
    })
})
