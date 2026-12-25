import { describe, expect, test } from 'bun:test'
import { SyncEngine } from './syncEngine'

/** spawnPooledSession on a stand-in engine: only the pool, the account check and spawnSession matter. */
function fakeEngine(pool: { ids: string[]; autoSwitch: boolean } | null, badAccounts: string[] = []) {
    const spawns: { agent: string; account: unknown }[] = []
    const engine = {
        accountPoolOrder: async () => pool,
        claudeAccounts: async (_m: string, _op: string, p: { id: string }) => (badAccounts.includes(p.id) ? { error: 'login expired' } : { ok: true }),
        // spawnPooledSession calls the unguarded inner spawn (the v1 freeze guard is for the old ways only).
        spawnSessionInner: async (...args: unknown[]) => {
            spawns.push({ agent: args[2] as string, account: args[11] })
            return { type: 'success' as const, sessionId: `s${spawns.length}` }
        },
    }
    const call = (agent: 'claude' | 'codex' = 'claude') => SyncEngine.prototype.spawnPooledSession.call(engine as never, 'm1', '/tmp/w', agent)
    return { spawns, call }
}

describe('v2 line sessions start on the machine account pool only', () => {
    test('no pool: no Claude session (never the machine default login)', async () => {
        const f = fakeEngine(null)
        const res = await f.call()
        expect(res.type).toBe('error')
        expect(f.spawns).toHaveLength(0)
    })

    test('the pool order picks the account; the runner gets it as claudeAccount', async () => {
        const f = fakeEngine({ ids: ['acct-primary', 'account-other'], autoSwitch: true })
        expect((await f.call()).type).toBe('success')
        expect(f.spawns).toEqual([{ agent: 'claude', account: { accountId: 'acct-primary', automatic: true } }])
    })

    test('an account that fails its check is skipped; all bad → no session', async () => {
        const f = fakeEngine({ ids: ['a1', 'a2'], autoSwitch: false }, ['a1'])
        await f.call()
        expect(f.spawns.map((s) => s.account)).toEqual([{ accountId: 'a2', automatic: false }])
        const g = fakeEngine({ ids: ['a1'], autoSwitch: false }, ['a1'])
        expect((await g.call()).type).toBe('error')
        expect(g.spawns).toHaveLength(0)
    })

    test('the account picked for a piece of work goes first, by its mail address; one that is off or unknown = the usual one', async () => {
        const p = (id: string, enabled = true) => ({ id, email: `${id}@Example.com`, trustGroup: 'g', enabled })
        const order = (preferred: string | null) => (SyncEngine.prototype as unknown as { accountPoolOrder: (m: string, p: string | null) => Promise<{ ids: string[] }> }).accountPoolOrder
            .call({ claudeAccounts: async () => ({ pool: { initialAccount: 'a', autoSwitch: true, profiles: [p('a'), p('b'), p('c', false)] } }) } as never, 'm1', preferred).then((r) => r.ids)
        expect([await order('b@example.com'), await order('b'), await order('c@example.com'), await order('gone@example.com'), await order(null)]).toEqual([['b', 'a'], ['b', 'a'], ['a', 'b'], ['a', 'b'], ['a', 'b']])
    })

    test('other agents spawn as before (no Claude account)', async () => {
        const f = fakeEngine(null)
        expect((await f.call('codex')).type).toBe('success')
        expect(f.spawns[0]!.account).toBeUndefined()
    })
})
