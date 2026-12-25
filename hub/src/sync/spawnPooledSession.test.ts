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

    test('an account whose check did not finish on the runner does not stop the next account from being tried', async () => {
        const tried: string[] = []
        const engine = {
            accountPoolOrder: async () => ({ ids: ['a1', 'a2'], autoSwitch: false }),
            claudeAccounts: async () => ({ ok: true }),
            spawnSessionInner: async (...args: unknown[]) => {
                const { accountId } = args[11] as { accountId: string }
                tried.push(accountId)
                return accountId === 'a1'
                    ? { type: 'error' as const, message: '账号检查没跑完：15 秒内没有结果，机器可能太忙。这不代表登录失效，先不用重新登录' }
                    : { type: 'success' as const, sessionId: 's' }
            },
        }
        expect((await SyncEngine.prototype.spawnPooledSession.call(engine as never, 'm1', '/tmp/w', 'claude')).type).toBe('success')
        expect(tried).toEqual(['a1', 'a2'])
    })
})

describe('a v2 line takes its own conversation up again', () => {
    const meta = (extra: object = {}) => ({ claudeSessionId: 'c-1', flavor: 'claude', machineId: 'm1', path: '/w', claudeAccount: { id: 'a2', email: 'x', automatic: true }, ...extra })
    function engine(o: { sessions?: Record<string, object | undefined>; listed?: string[] | null; fail?: Record<string, string>; bad?: string[]; pool?: string[] } = {}) {
        const spawns: unknown[][] = [], written: unknown[] = []
        const sessions = o.sessions ?? { s1: meta() }
        const e = {
            getSession: (id: string) => (id in sessions ? { id, active: false, metadata: sessions[id] } : undefined),
            cannotResume: (id: string, m: string, d: string) => (SyncEngine.prototype as unknown as { cannotResume: (s: string, m: string, d: string) => string | null }).cannotResume.call(e, id, m, d),
            v2RunnerSessions: async () => (o.listed === undefined ? [] : o.listed),
            sessionIsGone: (id: string, m: string) => (SyncEngine.prototype as unknown as { sessionIsGone: (s: string, m: string, w: number) => Promise<boolean> }).sessionIsGone.call(e, id, m, 0),
            writeSessionMetadata: async (id: string, fields: object) => { written.push([id, fields]) },
            accountPoolOrder: async (_m: string, first: string) => ({ ids: o.pool ?? [first, 'a1'], autoSwitch: true }),
            claudeAccounts: async (_m: string, _op: string, p: { id: string }) => (o.bad?.includes(p.id) ? { error: '账号检查没跑完' } : { ok: true }),
            spawnSessionInner: async (...a: unknown[]) => {
                spawns.push(a)
                const why = o.fail?.[(a[11] as { accountId: string }).accountId]
                return why ? { type: 'error' as const, message: why } : { type: 'success' as const, sessionId: 'new' }
            },
        }
        return { spawns, written, go: (from = ['s1'], machine = 'm1', dir = '/w') => SyncEngine.prototype.resumePooledSession.call(e as never, from, machine, dir, 'opus', 'high') }
    }

    test('same Claude session id, own account first, and Claude waits for the first message', async () => {
        const f = engine()
        expect(await f.go()).toEqual({ type: 'success', sessionId: 'new' })
        // Known from the start: it may end again before Claude says a word.
        expect(f.written).toEqual([['new', { claudeSessionId: 'c-1' }]])
        const a = f.spawns[0]!
        expect([a[0], a[1], a[2], a[3], a[4], a[9], a[11], a[12], a[14]]).toEqual(['m1', '/w', 'claude', 'opus', 'high', 'c-1', { accountId: 'a2', automatic: true }, 'a2', 'message'])
    })
    test('its account does not answer: the next one of the pool takes a copy of the transcript', async () => {
        const f = engine({ bad: ['a2'] })
        expect((await f.go()).type).toBe('success')
        expect([f.spawns[0]![11], f.spawns[0]![12]]).toEqual([{ accountId: 'a1', automatic: true }, 'a2'])
    })
    test('a session that died at its start has no conversation: the one before it counts', async () => {
        const f = engine({ sessions: { dead: meta({ claudeSessionId: undefined }), s1: meta() } })
        expect((await f.go(['dead', 's1'])).type).toBe('success')
    })
    test('a session that ended right after it woke knows the conversation but not the account: the one before it says where it is', async () => {
        const f = engine({ sessions: { woken: meta({ claudeAccount: undefined }), s1: meta() } })
        expect((await f.go(['woken', 's1'])).type).toBe('success')
        expect([f.spawns[0]![9], f.spawns[0]![12]]).toEqual(['c-1', 'a2'])
    })
    test('it says why it cannot, and starts nothing', async () => {
        const why = async (f: ReturnType<typeof engine>, ...a: Parameters<ReturnType<typeof engine>['go']>) => { const r = await f.go(...a); expect(f.spawns).toHaveLength(0); return r.type === 'error' ? r.message : 'started' }
        expect(await why(engine(), ['s1'], 'm2')).toBe('换了机器')
        expect(await why(engine(), ['s1'], 'm1', '/other')).toBe('换了目录')
        expect(await why(engine({ sessions: {} }))).toBe('原会话没有可以接上的对话')
        expect(await why(engine({ listed: ['s1'] }))).toBe('原会话的进程还没退出')
        expect(await why(engine({ listed: null }))).toBe('原会话的进程还没退出') // the runner cannot say: not safe
        expect(await why(engine({ sessions: { s1: meta({ flavor: 'codex' }) } }))).toBe('原会话不是 Claude')
    })
    test('no transcript there: it does not go through the other accounts', async () => {
        const f = engine({ fail: { a2: 'Failed to spawn session: 原对话的记录不在这台机器上' } })
        expect((await f.go()).type).toBe('error')
        expect(f.spawns).toHaveLength(1)
    })
})
